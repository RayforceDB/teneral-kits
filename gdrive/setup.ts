// What `./one setup gdrive` does with what the owner answers: turns the address Google sent the
// browser to into a sign-in that lasts, says whose it is, and looks at the folder the agent is to
// work in. The client secret, the code in that address and the tokens go to Google and nowhere
// else, and nothing here says them back.

type Checked = { ok: true; values?: Record<string, string>; forget?: string[]; said?: string[]; left?: string[] } | { ok: false; why: string; stop?: boolean };
interface Context { fetch: typeof fetch }

/** Where Google sends the browser after the sign-in: nothing listens there, the owner copies the address. */
export const REDIRECT = 'http://127.0.0.1:47631';
const TOKEN_URL = 'https://oauth2.googleapis.com/token';
export const API = 'https://www.googleapis.com/drive/v3';

/** The one-time code in what the owner pasted: the whole address, or the code alone. null when Google refused, with why. */
export function codeOf(pasted: string): { code: string } | { why: string } {
  const text = pasted.trim();
  if (!/[?&]/.test(text) && !text.includes('://')) return text.length >= 20 ? { code: text } : { why: 'That is not the address the browser ended on: it begins with http://127.0.0.1:47631/?' };
  let query: URLSearchParams;
  try { query = new URL(text).searchParams; } catch { query = new URLSearchParams(text.slice(text.indexOf('?') + 1)); }
  const refused = query.get('error');
  if (refused === 'access_denied') return { why: 'Google says the sign-in was refused there. Open the address again and choose Allow.' };
  if (refused) return { why: `Google answered the sign-in with ${refused.slice(0, 80)}` };
  const code = query.get('code');
  if (!code) return { why: 'That address holds no code. Copy it whole from the address bar after Allow: it begins with http://127.0.0.1:47631/?' };
  if (!(query.get('scope') ?? 'drive').includes('drive')) return { why: 'The sign-in did not allow Google Drive. Open the address again and leave the box for Drive ticked.' };
  return { code };
}

/** What Google answers a request for tokens. Throws, in words for the owner, when it refuses. */
export async function tokens(form: Record<string, string>, send: typeof fetch): Promise<{ access: string; refresh?: string; seconds: number }> {
  const hide = (text: string): string => Object.values(form).reduce((t, v) => (v.length >= 8 ? t.replaceAll(v, '[hidden]') : t), text);
  let r: Response;
  try { r = await send(TOKEN_URL, { method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: new URLSearchParams(form).toString(), signal: AbortSignal.timeout(20_000), redirect: 'error' }); }
  catch (err) { throw new Error(`Google could not be reached: ${hide(err instanceof Error ? err.message : String(err)).slice(0, 200)}`); }
  let d: Record<string, unknown> = {};
  try { d = await r.json() as Record<string, unknown>; } catch { /* said below */ }
  if (r.status !== 200) {
    const error = typeof d.error === 'string' ? d.error : '';
    if (error === 'invalid_client') throw new Error('Google does not know this client ID with this client secret. Copy both again: console.cloud.google.com, Google Auth Platform > Clients, as the account of the agent.');
    if (error === 'invalid_grant') throw new Error(form.grant_type === 'refresh_token'
      ? 'Google no longer accepts the sign-in: it was withdrawn or has run out. The owner signs in again: ./one setup gdrive'
      : 'Google no longer accepts that address: it serves once, for a few minutes. Open the sign-in address again and paste the new one.');
    if (error === 'redirect_uri_mismatch') throw new Error('The client is not of the type Desktop app. The address in the first step of ./one setup gdrive makes one of that type.');
    throw new Error(`Google answered ${r.status}${error ? ` (${error.slice(0, 80)})` : ''}`);
  }
  if (typeof d.access_token !== 'string') throw new Error('Google gave no token');
  return { access: d.access_token, ...(typeof d.refresh_token === 'string' ? { refresh: d.refresh_token } : {}), seconds: typeof d.expires_in === 'number' ? d.expires_in : 3000 };
}

/** One request of Drive's API as the account. Throws in words for whoever reads it; never says the token. */
export async function drive(access: string, path: string, send: typeof fetch, init: RequestInit = {}): Promise<Record<string, unknown>> {
  let r: Response;
  try { r = await send(path.startsWith('https://') ? path : `${API}${path}`, { ...init, headers: { authorization: `Bearer ${access}`, ...(init.headers as Record<string, string> | undefined) }, signal: init.signal ?? AbortSignal.timeout(60_000), redirect: 'error' }); }
  catch (err) { throw new Error(`Google Drive could not be reached: ${(err instanceof Error ? err.message : String(err)).replaceAll(access, '[token]').slice(0, 200)}`); }
  let d: Record<string, unknown> = {};
  try { d = await r.json() as Record<string, unknown>; } catch { /* a body that is no JSON says nothing */ }
  if (r.ok) return d;
  const error = (d.error ?? {}) as { message?: unknown; errors?: { reason?: unknown }[] };
  const reason = String(error.errors?.[0]?.reason ?? '');
  if (r.status === 404) throw new Error('Google Drive has nothing by that id that this account may see');
  if (reason === 'accessNotConfigured') throw new Error('Google Drive API is not enabled in the project of the client. The owner enables it: console.cloud.google.com, APIs & Services > Library > Google Drive API > Enable.');
  if (reason === 'storageQuotaExceeded') throw new Error('The account\'s Google Drive is full: Google refused for lack of storage. What was uploaded before stays; uploading the same files again later skips them.');
  if (reason === 'insufficientFilePermissions' || reason === 'insufficientPermissions') throw new Error('This account may not do that there: the folder has to be shared with it as Editor');
  if (r.status === 429 || reason === 'userRateLimitExceeded' || reason === 'rateLimitExceeded') throw new Error('Google Drive says too many requests were made; try again in a minute');
  throw new Error(`Google Drive answered ${r.status}${typeof error.message === 'string' ? `: ${error.message.slice(0, 200)}` : ''}`);
}

/** A folder's id out of its address in Drive, or the id itself. */
export function folderId(given: string): string | null {
  const text = given.trim();
  const found = /\/folders\/([A-Za-z0-9_-]{10,})/.exec(text) ?? /[?&]id=([A-Za-z0-9_-]{10,})/.exec(text) ?? /^([A-Za-z0-9_-]{10,})$/.exec(text);
  return found ? found[1]! : null;
}

export const FOLDER = 'application/vnd.google-apps.folder';

export const checks = {
  async signIn(values: Record<string, string>, o: Context): Promise<Checked> {
    const id = (values.client_id ?? '').trim(), secret = (values.client_secret ?? '').trim(), pasted = (values.returned ?? '').trim();
    let access: string, refresh: string;
    try {
      if (pasted === '') {
        // Nothing pasted: the sign-in made before is kept, when Google still takes it.
        if (!values.refresh_token) return { ok: false, why: 'Paste the address the browser ended on after Allow: it begins with http://127.0.0.1:47631/?' };
        refresh = values.refresh_token;
        access = (await tokens({ client_id: id, client_secret: secret, refresh_token: refresh, grant_type: 'refresh_token' }, o.fetch)).access;
      } else {
        const got = codeOf(pasted);
        if ('why' in got) return { ok: false, why: got.why };
        const given = await tokens({ client_id: id, client_secret: secret, code: got.code, redirect_uri: REDIRECT, grant_type: 'authorization_code' }, o.fetch);
        if (given.refresh === undefined) return { ok: false, why: 'Google gave a sign-in that does not last. Open the sign-in address again exactly as shown and paste the new address.' };
        access = given.access; refresh = given.refresh;
      }
      const about = await drive(access, '/about?fields=user(emailAddress,displayName)', o.fetch);
      const account = String((about.user as { emailAddress?: unknown } | undefined)?.emailAddress ?? '');
      if (account === '') return { ok: false, why: 'Google did not say whose account it is' };
      return { ok: true, values: { client_id: id, client_secret: secret, refresh_token: refresh, account }, forget: ['returned'] };
    } catch (err) { return { ok: false, why: err instanceof Error ? err.message : String(err) }; }
  },

  async folder(values: Record<string, string>, o: Context): Promise<Checked> {
    const given = (values.folder ?? '').trim();
    if (given === '' || given.toLowerCase() === 'all') return { ok: true, forget: ['folder', 'folder_name'], said: [`Signed in to Google Drive as ${values.account}. It works in the whole of that account's Drive.`] };
    const id = folderId(given);
    if (id === null) return { ok: false, why: 'That is not a folder\'s address. Open the folder in Google Drive and copy the address: it has /folders/ in it.' };
    try {
      const access = (await tokens({ client_id: values.client_id ?? '', client_secret: values.client_secret ?? '', refresh_token: values.refresh_token ?? '', grant_type: 'refresh_token' }, o.fetch)).access;
      let f: Record<string, unknown>;
      try { f = await drive(access, `/files/${id}?fields=id,name,mimeType,capabilities(canAddChildren)&supportsAllDrives=true`, o.fetch); }
      catch (err) { return { ok: false, why: /nothing by that id/.test(String(err)) ? `${values.account} cannot see that folder. Share it with ${values.account} as Editor, then try again.` : (err instanceof Error ? err.message : String(err)) }; }
      if (f.mimeType !== FOLDER) return { ok: false, why: `${String(f.name)} is a file, not a folder` };
      if ((f.capabilities as { canAddChildren?: unknown } | undefined)?.canAddChildren !== true) return { ok: false, why: `${values.account} may only look into ${String(f.name)}. Share it with ${values.account} as Editor, then try again.` };
      return { ok: true, values: { folder: id, folder_name: String(f.name) }, said: [`Signed in to Google Drive as ${values.account}. It works in the folder ${String(f.name)}, and may add to it.`] };
    } catch (err) { return { ok: false, why: err instanceof Error ? err.message : String(err) }; }
  },
};
