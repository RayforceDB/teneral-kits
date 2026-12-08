import { createHash, randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import { isDeepStrictEqual } from 'node:util';
import { authenticate } from './setup';
import { createRecords, type PngBlob, type RecordsFetch } from './records';
import { bounded, publish } from './local';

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
function limited(text: string, n: number) {
  if (Buffer.byteLength(text) > 10 * n || [...new Intl.Segmenter().segment(text)].length > n) throw Error('Text is too long');
}
async function image(workspace: string, path: string) {
  try {
    const data = await bounded(workspace, path, 1_000_000);
    if (data.subarray(0, 8).toString('hex') !== '89504e470d0a1a0a') throw Error();
    return data;
  } catch { throw Error('Expected a local workspace PNG of at most 1,000,000 bytes'); }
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
    const did = core.setting('did');
    if (!did || !/^did:plc:[a-z2-7]{24}$/.test(did)) throw Error('Run Bluesky setup first');
    const auth = await authenticate({ did, handle: core.setting('handle') ?? '', app_password: core.setting('app_password') ?? '' }, { fetch: fetcher, signal });
    if (!auth.ok) throw Error(auth.why);
    const request: RecordsFetch = (url, init) => fetcher(url, { ...init, signal: signal && init.signal ? AbortSignal.any([signal, init.signal]) : init.signal });
    return { api: createRecords(auth, did, request), did, token: auth.accessToken, request };
  }
  return { tools: [
    tool('bluesky_profile_view', 'Read the connected account’s own profile record.', {}, [], async (_, s) => (await connect(s)).api.readProfile()),
    tool('bluesky_profile_patch', 'Publish changes to your display name, bio or avatar, preserving other fields.', { displayName: 'Visible profile name, not the handle.', bio: 'Profile description; empty clears it.', avatar: 'Local workspace PNG path.' }, [], async (a, s) => {
      if (a.displayName === undefined && a.bio === undefined && a.avatar === undefined) throw Error('Specify displayName, bio or avatar');
      if (a.displayName !== undefined) limited(a.displayName, 64);
      if (a.bio !== undefined) limited(a.bio, 256);
      const bytes = a.avatar === undefined ? undefined : await image(workspace, a.avatar);
      const { api } = await connect(s);
      try { return await api.updateProfile({ displayName: a.displayName, description: a.bio, avatar: bytes && await api.uploadPng(bytes) }); }
      catch { throw core.maybeSent('Profile change not confirmed. Read the profile before trying another change.'); }
    }),
    tool('bluesky_post_send', 'Publish one post. Identical content checks the original draft; it never reposts.', { text: 'Post text.', image: 'Optional local workspace PNG path.', alt: 'Required description for image.' }, ['text'], async (a, s) => {
      limited(a.text, 300);
      if (a.image === undefined ? a.alt !== undefined || !a.text.trim() : !a.alt?.trim()) throw Error('Specify post text or image with alt');
      if (a.alt !== undefined) limited(a.alt, 2000);
      const bytes = a.image === undefined ? undefined : await image(workspace, a.image);
      const dir = core.profile();
      if (!dir) throw Error('Private kit profile unavailable');
      const { api, did, token, request } = await connect(s);
      const key = 'draft-' + digest([did, a.text, bytes && hash(bytes), a.alt]);
      const draft = stamp();
      let owner: boolean;
      try { await mkdir(dir, { recursive: true, mode: 0o700 }); owner = await publish(dir, key, draft); }
      catch { throw Error('Could not reserve private draft'); }
      const uncertain = () => core.maybeSent('Post not confirmed. Inspect the original draft; do not resend.');
      if (owner) {
        try {
          const image = bytes ? { blob: await api.uploadPng(bytes), alt: a.alt } : undefined;
          if (image && !await publish(dir, key + '.blob', image.blob)) throw Error();
          return await api.createPost({ ...draft, text: a.text, image });
        } catch { throw uncertain(); }
      }
      // A prior caller may still be writing, or may have died before or after
      // the create. Only an exact record at its persisted key resolves this.
      try {
        const { rkey, createdAt } = JSON.parse((await bounded(dir, key, 256)).toString());
        if (!/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(rkey) || new Date(createdAt).toISOString() !== createdAt) throw Error();
        const blob: PngBlob | undefined = bytes && JSON.parse((await bounded(dir, key + '.blob', 512)).toString());
        const expected = { $type: post, text: a.text, createdAt, ...(blob ? { embed: { $type: 'app.bsky.embed.images', images: [{ image: blob, alt: a.alt }] } } : {}) };
        const uri = `at://${did}/${post}/${rkey}`;
        const q = new URLSearchParams({ repo: did, collection: post, rkey });
        const res = await request('https://bsky.social/xrpc/com.atproto.repo.getRecord?' + q, { method: 'GET', headers: { Authorization: 'Bearer ' + token }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
        if (!res.ok || res.redirected) throw Error();
        const found = await res.json();
        if (found.uri !== uri || typeof found.cid !== 'string' || !/^bafyrei[a-h][a-z2-7]{50}[aeimquy4]$/.test(found.cid) || !isDeepStrictEqual(found.value, expected)) throw Error();
        return { uri, cid: found.cid };
      } catch { throw uncertain(); }
    }),
  ] };
}
