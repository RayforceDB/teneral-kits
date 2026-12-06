import { afterEach, expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import kit, { driveTool } from './index';
import { checks, codeOf, folderId } from './setup';

// Google is answered here by the test itself: a small Drive held in memory. Nothing reaches Google.

const FOLDER = 'application/vnd.google-apps.folder';
type File = { id: string; name: string; mimeType: string; parents: string[]; bytes?: Buffer; canAdd?: boolean };
function google(files: File[], o: { full?: boolean; corrupt?: boolean } = {}) {
  const calls: string[] = [];
  let n = 0;
  const pending = new Map<string, { id?: string; name?: string; parents?: string[] }>();
  const shown = (f: File) => ({ id: f.id, name: f.name, mimeType: f.mimeType, parents: f.parents, webViewLink: `https://drive.example/${f.id}`, modifiedTime: '2026-12-06T10:00:00Z', ...(f.bytes ? { size: String(f.bytes.length), md5Checksum: createHash('md5').update(o.corrupt ? Buffer.from('x') : f.bytes).digest('hex') } : {}), capabilities: { canAddChildren: f.canAdd !== false } });
  const json = (body: unknown, status = 200, headers: Record<string, string> = {}) => new Response(JSON.stringify(body), { status, headers });
  const send = (async (input: string | URL | Request, init: RequestInit = {}) => {
    const url = new URL(String(input)), method = init.method ?? 'GET';
    calls.push(`${method} ${url.pathname}`);
    if (url.host === 'oauth2.googleapis.com') {
      const form = new URLSearchParams(String(init.body));
      if (form.get('client_secret') !== 's3cret-of-the-client') return json({ error: 'invalid_client' }, 401);
      if (form.get('grant_type') === 'authorization_code') return form.get('code') === 'the-one-time-code-0123456789' && form.get('redirect_uri') === 'http://127.0.0.1:47631' ? json({ access_token: 'acc', refresh_token: 'refresh-token-that-lasts', expires_in: 3600 }) : json({ error: 'invalid_grant' }, 400);
      return form.get('refresh_token') === 'refresh-token-that-lasts' ? json({ access_token: 'acc', expires_in: 3600 }) : json({ error: 'invalid_grant' }, 400);
    }
    if ((init.headers as Record<string, string>).authorization !== 'Bearer acc') return json({ error: { message: 'no' } }, 401);
    if (url.pathname === '/drive/v3/about') return json({ user: { emailAddress: 'morrow.agent@gmail.com' } });
    if (url.pathname === '/drive/v3/files' && method === 'GET') {
      const q = url.searchParams.get('q')!;
      const parent = /^'([^']+)' in parents/.exec(q)![1]!, name = / and name = '((?:[^'\\]|\\.)*)'/.exec(q)?.[1]?.replaceAll("\\'", "'"), folders = q.includes(`mimeType = '${FOLDER}'`);
      return json({ files: files.filter((f) => f.parents.includes(parent) && (name === undefined || f.name === name) && (!folders || f.mimeType === FOLDER)).map(shown) });
    }
    if (url.pathname === '/drive/v3/files' && method === 'POST') { const d = JSON.parse(String(init.body)); const f = { id: `made-folder-${++n}`, name: d.name, mimeType: d.mimeType, parents: d.parents }; files.push(f); return json(shown(f)); }
    if (url.pathname.startsWith('/upload/drive/v3/files') && (method === 'POST' || method === 'PATCH')) {
      if (o.full) return json({ error: { message: 'full', errors: [{ reason: 'storageQuotaExceeded' }] } }, 403);
      const key = `session-${++n}`;
      pending.set(key, method === 'PATCH' ? { id: url.pathname.split('/').pop()! } : JSON.parse(String(init.body)));
      return json({}, 200, { location: `https://www.googleapis.com/upload/session/${key}` });
    }
    if (url.pathname.startsWith('/upload/session/') && method === 'PUT') {
      const p = pending.get(url.pathname.split('/').pop()!)!;
      const bytes = Buffer.from(await new Response(init.body as BodyInit).arrayBuffer());
      let f = files.find((x) => x.id === p.id);
      if (f) f.bytes = bytes; else { f = { id: `made-file-${++n}`, name: p.name!, mimeType: 'application/pdf', parents: p.parents!, bytes }; files.push(f); }
      return json(shown(f));
    }
    const id = url.pathname.split('/').pop()!, f = files.find((x) => x.id === id);
    if (!f) return json({ error: { message: 'File not found' } }, 404);
    if (url.searchParams.get('alt') === 'media') return new Response(f.bytes);
    return json(shown(f));
  }) as unknown as typeof fetch;
  return { send, calls, files };
}
const SIGNED = { client_id: 'abc-1.apps.googleusercontent.com', client_secret: 's3cret-of-the-client', refresh_token: 'refresh-token-that-lasts', account: 'morrow.agent@gmail.com' };
const coreOf = (settings: Record<string, string>) => ({ setting: (name: string) => settings[name] });
const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
const scratch = () => { const d = mkdtempSync(join(tmpdir(), 'gdrive-kit-')); dirs.push(d); return d; };
const work = (): File[] => [
  { id: 'work-folder-id-1', name: 'Orders', mimeType: FOLDER, parents: ['shared-root'] },
  { id: 'elsewhere-folder-1', name: 'Private', mimeType: FOLDER, parents: ['root'] },
];

test('what the owner pasted is read for its code, whole address or code alone, and a refusal is said as one', () => {
  expect(codeOf('http://127.0.0.1:47631/?code=4/0Ab-cd_ef&scope=https://www.googleapis.com/auth/drive')).toEqual({ code: '4/0Ab-cd_ef' });
  expect(codeOf(' the-one-time-code-0123456789 ')).toEqual({ code: 'the-one-time-code-0123456789' });
  expect((codeOf('http://127.0.0.1:47631/?error=access_denied') as { why: string }).why).toContain('choose Allow');
  expect((codeOf('http://127.0.0.1:47631/') as { why: string }).why).toContain('holds no code');
  expect((codeOf('hello') as { why: string }).why).toContain('not the address');
  expect(folderId('https://drive.google.com/drive/folders/135SCKtsEI-F_na8npd?usp=sharing')).toBe('135SCKtsEI-F_na8npd');
  expect(folderId('https://drive.google.com/drive/u/1/folders/135SCKtsEI-F_na8npd')).toBe('135SCKtsEI-F_na8npd');
  expect(folderId('not one')).toBeNull();
});

test('the sign-in turns the pasted address into one that lasts, names the account, keeps neither the address nor says a secret', async () => {
  const g = google(work());
  const asked = { client_id: SIGNED.client_id, client_secret: SIGNED.client_secret, returned: 'http://127.0.0.1:47631/?code=the-one-time-code-0123456789&scope=drive' };
  expect(await checks.signIn(asked, { fetch: g.send })).toEqual({ ok: true, values: SIGNED, forget: ['returned'] });
  // Nothing pasted: the sign-in there is kept when Google still takes it, and asked for when there is none.
  expect(await checks.signIn({ ...SIGNED }, { fetch: g.send })).toMatchObject({ ok: true, values: { account: 'morrow.agent@gmail.com' } });
  expect((await checks.signIn({ client_id: SIGNED.client_id, client_secret: SIGNED.client_secret }, { fetch: g.send }) as { why: string }).why).toContain('Paste the address');
  const wrong = await checks.signIn({ ...asked, client_secret: 'another-secret-entirely' }, { fetch: g.send });
  expect(wrong).toMatchObject({ ok: false });
  expect(JSON.stringify(wrong)).toContain('does not know this client ID');
  const stale = await checks.signIn({ ...asked, returned: 'http://127.0.0.1:47631/?code=a-code-that-was-used-already-00' }, { fetch: g.send });
  expect((stale as { why: string }).why).toContain('serves once');
  const down = await checks.signIn(asked, { fetch: (async () => { throw new Error(`no route for ${SIGNED.client_secret} the-one-time-code-0123456789`); }) as unknown as typeof fetch });
  expect(JSON.stringify(down)).not.toContain('s3cret-of-the-client');
  expect(JSON.stringify(down)).not.toContain('the-one-time-code');
});

test('the folder is one the account may add to, by its address; none is the whole of its Drive', async () => {
  const files = work();
  files.push({ id: 'look-only-folder-1', name: 'Archive', mimeType: FOLDER, parents: ['x'], canAdd: false }, { id: 'a-file-not-folder-1', name: 'a.pdf', mimeType: 'application/pdf', parents: ['x'], bytes: Buffer.from('a') });
  const g = google(files);
  expect(await checks.folder({ ...SIGNED, folder: 'https://drive.google.com/drive/folders/work-folder-id-1' }, { fetch: g.send })).toEqual({ ok: true, values: { folder: 'work-folder-id-1', folder_name: 'Orders' }, said: ['Signed in to Google Drive as morrow.agent@gmail.com. It works in the folder Orders, and may add to it.'] });
  expect(await checks.folder({ ...SIGNED }, { fetch: g.send })).toMatchObject({ ok: true, forget: ['folder', 'folder_name'] });
  expect(await checks.folder({ ...SIGNED, folder: 'All' }, { fetch: g.send })).toMatchObject({ ok: true, forget: ['folder', 'folder_name'] });
  expect((await checks.folder({ ...SIGNED, folder: 'https://drive.google.com/drive/folders/nobody-shared-this-1' }, { fetch: g.send }) as { why: string }).why).toContain('Share it with morrow.agent@gmail.com as Editor');
  expect((await checks.folder({ ...SIGNED, folder: 'look-only-folder-1' }, { fetch: g.send }) as { why: string }).why).toContain('may only look into Archive');
  expect((await checks.folder({ ...SIGNED, folder: 'a-file-not-folder-1' }, { fetch: g.send }) as { why: string }).why).toContain('is a file');
  expect((await checks.folder({ ...SIGNED, folder: 'drive' }, { fetch: g.send }) as { why: string }).why).toContain('/folders/');
});

test('folders are made once, a file is uploaded once with its checksum compared, and downloaded as it is', async () => {
  const g = google(work());
  const dir = scratch();
  writeFileSync(join(dir, 'order.pdf'), 'the first content');
  const tool = driveTool(coreOf({ ...SIGNED, folder: 'work-folder-id-1', folder_name: 'Orders' }), { send: g.send, workspace: dir });
  const run = (args: unknown) => tool.run(args, {});
  expect(await run({ action: 'list' })).toBe('Orders is empty.');
  const made = await run({ action: 'folder', name: "January's" });
  expect(made).toContain('made');
  const sub = /folder (\S+)/.exec(made)![1]!;
  expect(await run({ action: 'folder', name: "January's" })).toContain(`folder ${sub}  January's/  was there already`);
  const up = await run({ action: 'upload', path: 'order.pdf', folder: sub });
  expect(up).toContain('uploaded: order.pdf');
  expect(up).toContain('checksum as here');
  const uploads = () => g.calls.filter((c) => c.startsWith('PUT ')).length;
  expect(uploads()).toBe(1);
  // The same file again: nothing is sent.
  expect(await run({ action: 'upload', path: join(dir, 'order.pdf'), folder: sub })).toContain('already there with the same content, not sent again');
  expect(uploads()).toBe(1);
  // Another content under that name is refused, unless it is to take its place.
  writeFileSync(join(dir, 'order.pdf'), 'the second content');
  expect(run({ action: 'upload', path: 'order.pdf', folder: sub })).rejects.toThrow('is there already with other content');
  expect(await run({ action: 'upload', path: 'order.pdf', folder: sub, replace: true })).toContain('in place of the one before');
  expect(g.files.filter((f) => f.name === 'order.pdf')).toHaveLength(1);
  expect(await run({ action: 'list', folder: sub })).toContain('order.pdf  18 bytes');
  const id = g.files.find((f) => f.name === 'order.pdf')!.id;
  expect(await run({ action: 'download', file: id, path: 'back/got.pdf' })).toContain('checksum as in Drive');
  expect(readFileSync(join(dir, 'back', 'got.pdf'), 'utf8')).toBe('the second content');
  // Tokens are asked for once, not at every call.
  expect(g.calls.filter((c) => c === 'POST /token')).toHaveLength(1);
});

test('nothing outside the folder the owner named is touched; without one, the whole Drive is the place', async () => {
  const g = google(work());
  const dir = scratch();
  writeFileSync(join(dir, 'a.txt'), 'a');
  const bound = driveTool(coreOf({ ...SIGNED, folder: 'work-folder-id-1', folder_name: 'Orders' }), { send: g.send, workspace: dir });
  expect(bound.run({ action: 'list', folder: 'elsewhere-folder-1' }, {})).rejects.toThrow('outside Orders your owner gave you');
  expect(bound.run({ action: 'upload', path: 'a.txt', folder: 'elsewhere-folder-1' }, {})).rejects.toThrow('outside Orders');
  const free = driveTool(coreOf(SIGNED), { send: g.send, workspace: dir });
  expect(await free.run({ action: 'list' }, {})).toContain('Private/');
});

test('a full Drive, a corrupted arrival and a kit not set up are said in words', async () => {
  const dir = scratch();
  writeFileSync(join(dir, 'a.txt'), 'a');
  const settings = { ...SIGNED, folder: 'work-folder-id-1', folder_name: 'Orders' };
  expect(driveTool(coreOf(settings), { send: google(work(), { full: true }).send, workspace: dir }).run({ action: 'upload', path: 'a.txt' }, {})).rejects.toThrow('Drive is full');
  expect(driveTool(coreOf(settings), { send: google(work(), { corrupt: true }).send, workspace: dir }).run({ action: 'upload', path: 'a.txt' }, {})).rejects.toThrow('another checksum');
  expect(driveTool(coreOf({}), { send: google([]).send, workspace: dir }).run({ action: 'list' }, {})).rejects.toThrow('./one setup gdrive');
  expect(driveTool(coreOf({ ...settings, refresh_token: 'withdrawn-by-the-owner-000' }), { send: google(work()).send, workspace: dir }).run({ action: 'list' }, {})).rejects.toThrow('signs in again');
  expect(kit({ core: coreOf({}), workspace: dir }).prompt).toContain('not set up yet');
  expect(kit({ core: coreOf(settings), workspace: dir }).prompt).toContain('morrow.agent@gmail.com, in the folder Orders and nowhere outside it');
});
