import { assertPng } from "./png";
import { linkFacets } from './records';
import { createHash, randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { lstat, mkdir, open } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { authenticateRuntime } from './session';
import { createRecords, type PngBlob, type RecordsFetch } from './records';
import { bounded, isLocalFilename, publish } from './local';

type Env = { workspace: string; core: { setting(name: string): string | undefined; profile(): string | null; maybeSent(message: string): Error } };
const post = 'app.bsky.feed.post';
const hash = (x: string | Buffer) => createHash('sha256').update(x).digest('hex');
const digest = (x: unknown) => hash(JSON.stringify(x));
function stamp() {
  const now = Date.now();
  // 53-bit microsecond clock plus 10-bit clock identifier, sortable base32.
  let bits = BigInt(now * 1000 + randomBytes(2).readUInt16BE() % 1000) << 10n | BigInt(randomBytes(2).readUInt16BE() % 1024);
  let rkey = '';
  for (let i = 0; i < 13; i++, bits >>= 5n) rkey = '234567abcdefghijklmnopqrstuvwxyz'[Number(bits & 31n)] + rkey;
  return { rkey, createdAt: new Date(now).toISOString() };
}
async function exists(path: string) {
  try { await lstat(path); return true; }
  catch (e) { if ((e as NodeJS.ErrnoException).code === 'ENOENT') return false; throw e; }
}
function limited(text: string, n: number) {
  if (!text.isWellFormed()) throw Error("Invalid Unicode text");
  if (Buffer.byteLength(text) > 10 * n || [...new Intl.Segmenter().segment(text)].length > n) throw Error('Text is too long');
}
async function image(workspace: string, path: string, field?: 'avatar') {
  if (field === 'avatar' && !isLocalFilename(path)) {
    throw Error('Use a PNG filename such as avatar.png. Place the file directly under the workspace root.');
  }
  try {
    const data = await bounded(workspace, path, 1_000_000);
    assertPng(data);
    return data;
  } catch (e) {
    if (field === 'avatar' && (e as NodeJS.ErrnoException).code === 'ENOENT') {
      throw Error('Avatar file not found. Place the PNG directly under the workspace root and pass its filename.');
    }
    throw Error('Expected a local workspace PNG of at most 1,000,000 bytes');
  }
}
/** Width and height from the PNG header, so clients reserve the picture's real shape. */
function aspect(bytes: Uint8Array) {
  const v = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return { width: v.getUint32(16), height: v.getUint32(20) };
}
function tool(name: string, description: string, fields: Record<string, string>, required: string[],
  action: (args: Record<string, string>, signal?: AbortSignal) => Promise<unknown>) {
  return { spec: { name, description, parameters: { type: 'object', additionalProperties: false, required,
    properties: Object.fromEntries(Object.entries(fields).map(([k, description]) => [k, { type: 'string', description }])) } },
    async run(args: unknown, _ctx?: unknown, signal?: AbortSignal) {
      if (!args || typeof args !== 'object' || Array.isArray(args) || required.some(k => !Object.hasOwn(args, k)) ||
          Object.entries(args).some(([k,v]) => !Object.hasOwn(fields,k) || typeof v !== 'string')) throw Error('Invalid arguments');
      return JSON.stringify(await action(Object.assign(Object.create(null), args), signal));
    } };
}
export default function bluesky({ workspace, core }: Env, fetcher: RecordsFetch = (url, init) => fetch(url, init)) {
  async function connect(signal?: AbortSignal) {
    const did = core.setting('did') ?? '';
    const auth = await authenticateRuntime(did, core.setting('app_password'), { fetch: fetcher, signal });
    if (!auth.ok) throw Error(auth.why);
    const request: RecordsFetch = (url, init) => fetcher(url, { ...init, signal: signal && init.signal ? AbortSignal.any([signal, init.signal]) : init.signal });
    return { api: createRecords(auth, did, request), did, token: auth.accessToken, request };
  }
  async function patchProfile({ displayName, bio, avatar }: { displayName?: string; bio?: string; avatar?: string }, s?: AbortSignal) {
    if (displayName === undefined && bio === undefined && avatar === undefined) throw Error('Specify displayName, bio or avatar');
    if (displayName !== undefined) limited(displayName, 64);
    if (bio !== undefined) limited(bio, 256);
    const bytes = avatar === undefined ? undefined : await image(workspace, avatar, 'avatar');
    const { api } = await connect(s);
    try { return await api.updateProfile({ displayName, description: bio, avatar: bytes && await api.uploadPng(bytes) }); }
    catch { throw core.maybeSent('Profile change not confirmed. Read the profile before trying another change.'); }
  }
  async function sendPost(text: string, s?: AbortSignal, imagePath?: string, alt?: string) {
    limited(text, 300);
    if (imagePath === undefined ? alt !== undefined || !text.trim() : !alt?.trim()) throw Error('Specify post text or image with alt');
    if (alt !== undefined) limited(alt, 2000);
    const bytes = imagePath === undefined ? undefined : await image(workspace, imagePath);
    const dir = core.profile();
    if (!dir) throw Error('Private kit profile unavailable');
    try {
      const info = await lstat(dir).catch((e: NodeJS.ErrnoException) => {
        if (e.code !== 'ENOENT') throw e;
      });
      if (info && !info.isDirectory()) throw Error();
    } catch { throw Error('Could not prepare private profile'); }
    const { api, did, token, request } = await connect(s);
    // The setup directory containing the profile already exists. Sync its
    // profile entry even if a concurrent submit just created it.
    try {
      try { await mkdir(dir, { mode: 0o700 }); }
      catch (e) { if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e; }
      if (!(await lstat(dir)).isDirectory()) throw Error();
      const parent = await open(dirname(dir), 'r');
      try { await parent.sync(); } finally { await parent.close(); }
    } catch { throw Error('Could not prepare private profile'); }
    // Both posting tools intentionally use the existing draft key for plain text.
    const key = 'draft-' + digest([did, text, bytes && hash(bytes), alt]);
    let originalUri = '';
    const uncertain = () => core.maybeSent('Post not confirmed. Inspect ' + (originalUri || 'the saved draft') + '; do not resend.');
    let draft = { version: 2, ...stamp() };
    if (!await publish(dir, key, draft)) {
      try {
        draft = JSON.parse((await bounded(dir, key, 256)).toString());
        if (!/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(draft.rkey) || new Date(draft.createdAt).toISOString() !== draft.createdAt) throw Error();
      } catch { throw uncertain(); }
    }
    const { rkey, createdAt } = draft;
    originalUri = `at://${did}/${post}/${rkey}`;
    const marker = key + '.attempt';
    let blob: PngBlob | undefined;
    if (draft.version === 2 && !await exists(join(dir, marker))) {
      // Upload can be retried. The immutable marker, not the reservation,
      // grants exactly one caller permission to send createRecord.
      blob = bytes ? await api.uploadPng(bytes) : undefined;
      s?.throwIfAborted();
      if (await publish(dir, marker, { blob })) {
        try { return await api.createPost({ rkey, createdAt, text, image: blob ? { blob, alt: alt!, aspectRatio: aspect(bytes!) } : undefined }); }
        catch { throw uncertain(); }
      }
    }
    try {
      // Old unversioned reservations could already have sent: lookup only.
      if (bytes) {
        blob = draft.version === 2 ? JSON.parse((await bounded(dir, marker, 512)).toString()).blob
          : JSON.parse((await bounded(dir, key + '.blob', 512)).toString());
        if (!blob) throw Error();
      }
      const expected = { $type: post, text, createdAt, ...(linkFacets(text).length ? { facets: linkFacets(text) } : {}), ...(blob ? { embed: { $type: 'app.bsky.embed.images', images: [{ image: blob, alt, aspectRatio: aspect(bytes!) }] } } : {}) };
      const uri = `at://${did}/${post}/${rkey}`;
      const q = new URLSearchParams({ repo: did, collection: post, rkey });
      const res = await request('https://bsky.social/xrpc/com.atproto.repo.getRecord?' + q, { method: 'GET', headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
      if (!res.ok || res.redirected) throw Error();
      const found = await res.json();
      if (found.uri !== uri || typeof found.cid !== 'string' || !/^bafyrei[a-h][a-z2-7]{50}[aeimquy4]$/.test(found.cid) || !isDeepStrictEqual(found.value, expected)) throw Error();
      return { uri, cid: found.cid };
    } catch { throw uncertain(); }
  }
  return { tools: [
    tool('bluesky_profile_view', 'Read the connected account’s own profile record.', {}, [], async (_, s) => (await connect(s)).api.readProfile()),
    tool('bluesky_profile_patch', 'Publish changes to your display name, bio or avatar, preserving other fields.', { displayName: 'Visible profile name, not the handle.', bio: 'Profile description; empty clears it.', avatar: 'PNG filename directly under the workspace root.' }, [], patchProfile),
    tool('bluesky_profile_set_bio', 'Set your profile bio, preserving all other profile fields.', { bio: 'Profile description. Use an empty string to clear it.' }, ['bio'], patchProfile),
    tool('bluesky_profile_set_banner', 'Set your profile banner, preserving other profile fields.', { banner: 'PNG filename directly under the workspace root.' }, ['banner'], async (a, s) => {
      const bytes = await image(workspace, a.banner);
      const { api } = await connect(s);
      try { return await api.updateProfile({ banner: await api.uploadPng(bytes) }); }
      catch { throw core.maybeSent('Profile change not confirmed. Read the profile before trying another change.'); }
    }),
    tool('bluesky_post_send', 'Publish one post. Identical content checks the original draft; it never reposts.', { text: 'Post text.', image: 'Optional local workspace PNG path.', alt: 'Required description for image.' }, ['text'], (a, s) => sendPost(a.text, s, a.image, a.alt)),
    tool('bluesky_post_delete', 'Delete one post of the connected account, given its at:// URI. Reads it first and confirms it is gone.', { uri: 'at:// URI of one of this account’s own posts: at://<account DID>/app.bsky.feed.post/<rkey>.' }, ['uri'], async (a, s) => {
      const { api, did } = await connect(s);
      const prefix = 'at://' + did + '/' + post + '/';
      if (!a.uri.startsWith(prefix)) throw Error('Not a post of the connected account');
      try { return await api.deletePost(a.uri.slice(prefix.length)); }
      catch { throw core.maybeSent('Delete not confirmed. Read the post before trying again.'); }
    }),
    tool('bluesky_post_text', 'Publish a text-only post. Identical content checks the original draft; it never reposts.', { text: 'Nonblank post text.' }, ['text'], (a, s) => sendPost(a.text, s)),
  ] };
}
