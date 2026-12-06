import { createHash } from 'node:crypto';
import { createReadStream, mkdirSync, statSync, writeFileSync } from 'node:fs';
import { basename, dirname, isAbsolute, resolve } from 'node:path';
import { agentServers, docTool, sheetTool } from './google';
import { FOLDER, drive, folderId, tokens } from './setup';

// Google Drive for a teneral agent, as a Google account of its own that its owner signed it in to
// (./one setup gdrive). One tool, `drive`: look into a folder, make folders, upload a file and
// download one. Uploading is safe to repeat: a file already there under that name with the same
// content is not sent again, and what was sent is compared with Drive's own checksum of it.
// When the owner named a folder to work in, nothing outside that folder is touched.

export interface Core { setting: (name: string) => string | undefined; notes?: (kind: string) => { put: (data: unknown) => void; all: () => unknown[] } }
type Row = Record<string, unknown>;
const FIELDS = 'id,name,mimeType,size,md5Checksum,modifiedTime,webViewLink,parents';
const UPLOAD = 'https://www.googleapis.com/upload/drive/v3/files';
const NOT_SET_UP = 'Google Drive is not set up: your owner signs you in to your Google account with ./one setup gdrive';

const md5Of = (path: string): Promise<string> => new Promise((ok, no) => {
  const hash = createHash('md5');
  createReadStream(path).on('data', (chunk) => hash.update(chunk)).on('error', no).on('end', () => ok(hash.digest('hex')));
});
/** A name as Drive's search wants it quoted. */
const quoted = (text: string): string => `'${text.replaceAll('\\', '\\\\').replaceAll("'", "\\'")}'`;
const line = (f: Row): string => `${f.mimeType === FOLDER ? 'folder' : 'file  '} ${String(f.id)}  ${String(f.name)}${f.mimeType === FOLDER ? '/' : `  ${String(f.size ?? '?')} bytes`}  ${String(f.modifiedTime ?? '').slice(0, 16)}`;

/** The account at work: its token kept while it lasts, Drive's API as it, and the folder the owner gave to work in. */
export function account(core: Core, send: typeof fetch = fetch) {
  let held: { access: string; until: number; of: string } | null = null;
  const access = async (): Promise<string> => {
    const id = core.setting('client_id'), secret = core.setting('client_secret'), refresh = core.setting('refresh_token');
    if (!id || !secret || !refresh) throw new Error(NOT_SET_UP);
    if (held !== null && held.of === refresh && Date.now() < held.until) return held.access;
    const got = await tokens({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token' }, send);
    held = { access: got.access, until: Date.now() + (got.seconds - 120) * 1000, of: refresh };
    return got.access;
  };
  const api = async (path: string, init?: RequestInit): Promise<Row> => drive(await access(), path, send, init);
  /** The folder the owner named to work in, or the root of the account's own Drive. */
  const home = (): string => core.setting('folder') ?? 'root';
  /** Whether `id` is the working folder or lies in it. With no working folder, everything does. */
  const inside = async (id: string): Promise<boolean> => {
    const top = core.setting('folder');
    if (top === undefined || id === top) return true;
    let at = id;
    for (let depth = 0; depth < 30; depth++) {
      // A parent this account may not see is above anything shared with it: the walk ended outside.
      let parents: unknown;
      try { parents = (await api(`/files/${at}?fields=parents&supportsAllDrives=true`)).parents; }
      catch (err) { if (depth > 0 && /nothing by that id/.test(String(err))) return false; throw err; }
      if (!Array.isArray(parents) || parents.length === 0) return false;
      if (parents.includes(top)) return true;
      at = String(parents[0]);
    }
    return false;
  };
  const place = async (given: unknown): Promise<string> => {
    if (given === undefined || given === null || given === '') return home();
    const id = folderId(String(given));
    if (id === null) throw new Error('folder must be a folder\'s id or its address in Drive');
    if (!(await inside(id))) throw new Error(`that folder is outside ${core.setting('folder_name') ?? 'the folder'} your owner gave you to work in`);
    return id;
  };
  const children = async (folder: string, more = ''): Promise<Row[]> => {
    const out: Row[] = [];
    let page = '';
    do {
      const d = await api(`/files?q=${encodeURIComponent(`${quoted(folder)} in parents and trashed = false${more}`)}&fields=${encodeURIComponent(`nextPageToken,files(${FIELDS})`)}&pageSize=200&orderBy=folder,name&supportsAllDrives=true&includeItemsFromAllDrives=true${page}`);
      out.push(...(Array.isArray(d.files) ? d.files as Row[] : []));
      page = typeof d.nextPageToken === 'string' ? `&pageToken=${encodeURIComponent(d.nextPageToken)}` : '';
    } while (page !== '' && out.length < 2000);
    return out;
  };
  return { access, api, home, inside, place, children };
}
export type Account = ReturnType<typeof account>;

export function driveTool(core: Core, o: { send?: typeof fetch; workspace?: string } = {}) {
  const send = o.send ?? fetch;
  const { access, api, home, inside, place, children } = account(core, send);
  const local = (path: unknown, workspace: string): string => {
    if (typeof path !== 'string' || path === '') throw new Error('path must name a file');
    return isAbsolute(path) ? path : resolve(workspace, path);
  };

  return {
    spec: {
      name: 'drive',
      description: 'Google Drive under your own Google account. action list: what is in a folder (folder: its id or address; none: the folder you work in). action folder: the folder of that name there, made if it is not there (name, folder). action upload: send a file (path, folder, name if it is to differ); one already there with the same name and content is not sent again, another content under that name is refused unless replace is true; the answer holds its link, after Drive\'s checksum was compared with the file\'s. action download: fetch a file (file: its id, path: where to put it). Safe to repeat.',
      parameters: {
        type: 'object',
        properties: {
          action: { type: 'string', enum: ['list', 'folder', 'upload', 'download'] },
          folder: { type: 'string', description: 'A folder\'s id or address; left out, the folder you work in.' },
          name: { type: 'string' }, path: { type: 'string', description: 'A file here: absolute, or from your workspace.' },
          file: { type: 'string', description: 'A file\'s id in Drive.' }, replace: { type: 'boolean' },
        },
        required: ['action'],
      },
    },
    idempotent: true,
    async run(args: unknown, ctx: unknown, signal?: AbortSignal): Promise<string> {
      const a = (args ?? {}) as Row;
      const workspace = o.workspace ?? String((ctx as { workspace?: unknown } | undefined)?.workspace ?? process.cwd());
      if (a.action === 'list') {
        const folder = await place(a.folder);
        const found = await children(folder);
        const where = folder === home() ? core.setting('folder_name') ?? 'your Drive' : folder;
        return found.length === 0 ? `${where} is empty.` : `${where}: ${found.length} ${found.length === 1 ? 'item' : 'items'}\n${found.map(line).join('\n')}`;
      }
      if (a.action === 'folder') {
        if (typeof a.name !== 'string' || a.name.trim() === '' || a.name.includes('/')) throw new Error('name must be one folder\'s name');
        const parent = await place(a.folder);
        const there = (await children(parent, ` and name = ${quoted(a.name)} and mimeType = ${quoted(FOLDER)}`))[0];
        if (there !== undefined) return `folder ${String(there.id)}  ${a.name}/  was there already  ${String(there.webViewLink ?? '')}`.trim();
        const made = await api(`/files?fields=${encodeURIComponent(FIELDS)}&supportsAllDrives=true`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ name: a.name, mimeType: FOLDER, parents: [parent] }) });
        return `folder ${String(made.id)}  ${a.name}/  made  ${String(made.webViewLink ?? '')}`.trim();
      }
      if (a.action === 'upload') {
        const path = local(a.path, workspace);
        let size: number;
        try { const s = statSync(path); if (!s.isFile()) throw new Error('not a file'); size = s.size; } catch { throw new Error(`${path} is not a file here`); }
        const name = typeof a.name === 'string' && a.name.trim() !== '' ? a.name : basename(path);
        if (name.includes('/')) throw new Error('name must be a file\'s name, with no folder in it');
        const parent = await place(a.folder);
        const md5 = await md5Of(path);
        const same = (await children(parent, ` and name = ${quoted(name)}`)).filter((f) => f.mimeType !== FOLDER);
        const equal = same.find((f) => f.md5Checksum === md5);
        if (equal !== undefined) return `already there with the same content, not sent again: ${name}  ${String(equal.id)}  ${String(equal.webViewLink ?? '')}`.trim();
        if (same.length > 0 && a.replace !== true) throw new Error(`${name} is there already with other content (${String(same[0]!.id)}). Give replace true to put this one in its place, or another name.`);
        const old = same[0];
        const token = await access();
        // Drive hands out an address to send the bytes to; the file exists there only once all of them arrived.
        let begun: Response;
        try {
          begun = await send(`${UPLOAD}${old === undefined ? '' : `/${String(old.id)}`}?uploadType=resumable&supportsAllDrives=true&fields=${encodeURIComponent(FIELDS)}`, {
            method: old === undefined ? 'POST' : 'PATCH', redirect: 'error', signal: signal ?? AbortSignal.timeout(60_000),
            headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json; charset=UTF-8', 'x-upload-content-length': String(size) },
            body: JSON.stringify(old === undefined ? { name, parents: [parent] } : {}),
          });
        } catch (err) { throw new Error(`Google Drive could not be reached: ${(err instanceof Error ? err.message : String(err)).replaceAll(token, '[token]').slice(0, 200)}`); }
        const to = begun.headers.get('location');
        if (!begun.ok || !to) { await drive(token, 'https://invalid.invalid', (async () => begun) as unknown as typeof fetch); throw new Error(`Google Drive did not take the upload (${begun.status})`); }
        const sent = await drive(token, to, send, { method: 'PUT', headers: { 'content-length': String(size) }, body: Bun.file(path), signal: signal ?? AbortSignal.timeout(30 * 60_000) });
        if (sent.md5Checksum !== md5) throw new Error(`${name} arrived in Drive with another checksum than the file has here (${String(sent.id)}): it is not to be relied on; upload it again with replace true`);
        return `uploaded${old === undefined ? '' : ', in place of the one before'}: ${name}  ${String(sent.id)}  ${size} bytes, checksum as here  ${String(sent.webViewLink ?? '')}`.trim();
      }
      if (a.action === 'download') {
        const id = folderId(String(a.file ?? ''));
        if (id === null) throw new Error('file must be a file\'s id in Drive');
        if (!(await inside(id))) throw new Error(`that file is outside ${core.setting('folder_name') ?? 'the folder'} your owner gave you to work in`);
        const f = await api(`/files/${id}?fields=${encodeURIComponent(FIELDS)}&supportsAllDrives=true`);
        if (f.mimeType === FOLDER) throw new Error(`${String(f.name)} is a folder: list it`);
        if (String(f.mimeType).startsWith('application/vnd.google-apps.')) throw new Error(`${String(f.name)} is a Google document, kept in Drive in no file form: it cannot be downloaded as it is`);
        const path = local(a.path === undefined || a.path === '' ? String(f.name) : a.path, workspace);
        const token = await access();
        let r: Response;
        try { r = await send(`https://www.googleapis.com/drive/v3/files/${id}?alt=media&supportsAllDrives=true`, { headers: { authorization: `Bearer ${token}` }, redirect: 'follow', signal: signal ?? AbortSignal.timeout(30 * 60_000) }); }
        catch (err) { throw new Error(`Google Drive could not be reached: ${(err instanceof Error ? err.message : String(err)).replaceAll(token, '[token]').slice(0, 200)}`); }
        if (!r.ok) throw new Error(`Google Drive answered ${r.status} for the file's content`);
        const bytes = Buffer.from(await r.arrayBuffer());
        if (typeof f.md5Checksum === 'string' && createHash('md5').update(bytes).digest('hex') !== f.md5Checksum) throw new Error(`${String(f.name)} came with another checksum than Drive has for it; nothing was written`);
        mkdirSync(dirname(path), { recursive: true });
        writeFileSync(path, bytes);
        return `downloaded ${String(f.name)} to ${path}: ${bytes.length} bytes, checksum as in Drive`;
      }
      throw new Error('action must be list, folder, upload or download');
    },
  };
}

export default (env: { core: Core; workspace: string }) => {
  const who = env.core.setting('account');
  const folder = env.core.setting('folder_name');
  const acc = account(env.core), servers = agentServers(acc, env.core);
  return {
    tools: [driveTool(env.core), docTool(env.core, acc, servers), sheetTool(env.core, acc, servers)],
    prompt: env.core.setting('refresh_token') === undefined || who === undefined
      ? `Google Drive, Docs and Sheets (the \`drive\`, \`doc\` and \`sheet\` tools) are not set up yet: ${NOT_SET_UP.slice(NOT_SET_UP.indexOf('your owner'))}.`
      : `Google Drive, Docs and Sheets: the \`drive\`, \`doc\` and \`sheet\` tools work as your own Google account, ${who}, ${folder === undefined ? 'in the whole of its Drive' : `in the folder ${folder} and nowhere outside it`}. Uploading the same file again sends nothing twice. Before some things in a document or a spreadsheet are done, those of another account above all, Google asks a person to allow them: that question is your owner's, the tool gives it to you to pass on, and you never choose for them.`,
  };
};
