import { spawn } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// What `./one setup github` does: a sign-in by a one-time code. The owner opens GitHub's device
// page in a browser where they are logged in as the agent's account and types the code; nobody
// makes or pastes a token. The code and the token come from `gh` (the image has it), run without
// a terminal and with a configuration directory of its own that is deleted afterwards: the token
// ends up where this kit's answers are kept and nowhere else, and nothing here says it.

type Checked = { ok: true; values?: Record<string, string>; forget?: string[]; said?: string[]; left?: string[] } | { ok: false; why: string; stop?: boolean };
interface Context { fetch: typeof fetch; show: (lines: string[], code?: string) => void; signal: AbortSignal }

/** A sign-in under way: the code to type, where to type it, and the token once that was done. */
export interface DeviceSignIn { code: string; url: string; done: Promise<string>; cancel: () => void }

/**
 * Starts `gh auth login` for a code. Without a terminal it prints the code and the address on its
 * standard error and waits for GitHub to say the code was entered. `command` is what to run in its
 * place, for tests.
 */
export function deviceSignIn(command: readonly string[] = ['gh'], workflow = false): Promise<DeviceSignIn> {
  const home = mkdtempSync(join(tmpdir(), 'teneral-gh-'));
  const env: Record<string, string | undefined> = { ...process.env, GH_CONFIG_DIR: home, GH_PROMPT_DISABLED: '1', NO_COLOR: '1' };
  delete env.GH_TOKEN;
  delete env.GITHUB_TOKEN;
  const clear = () => rmSync(home, { recursive: true, force: true });
  const child = spawn(command[0]!, [...command.slice(1), 'auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web', ...(workflow ? ['--scopes', 'workflow'] : [])], { env, stdio: ['ignore', 'ignore', 'pipe'] });
  let said = '';
  let cancelled = false;
  return new Promise<DeviceSignIn>((resolve, reject) => {
    let started = false;
    let settle: { ok: (token: string) => void; no: (err: Error) => void } | null = null;
    const done = new Promise<string>((ok, no) => { settle = { ok, no }; });
    // Whoever starts the sign-in and then leaves without waiting must not make an unhandled rejection of it.
    done.catch(() => {});
    let over = false;
    const failed = (err: Error) => {
      if (over) return;
      over = true;
      clear();
      if (started) settle!.no(err); else reject(err);
    };
    // Giving up does not wait for the program to end: something it started may still hold its output open.
    const cancel = () => {
      cancelled = true;
      child.kill('SIGTERM');
      child.stderr.destroy();
      failed(new Error('given up'));
    };
    child.stderr.on('data', (chunk: Buffer) => {
      said += chunk.toString();
      const code = /code: ([A-Z0-9]{4}-[A-Z0-9]{4})/.exec(said);
      const url = /(https:\/\/\S+)/.exec(said);
      if (!started && code && url) {
        started = true;
        resolve({ code: code[1]!, url: url[1]!, done, cancel });
      }
    });
    child.on('error', (err) => failed(new Error(`gh could not be started: ${err.message}`)));
    child.on('close', (status) => {
      if (cancelled) return failed(new Error('given up'));
      if (status !== 0) {
        const why = said.split('\n').map((line) => line.trim()).filter((line) => line !== '' && !/one-time code|Open this URL/.test(line)).at(-1);
        return failed(new Error(why ?? `gh ended with status ${String(status)}`));
      }
      const asked = spawn(command[0]!, [...command.slice(1), 'auth', 'token', '--hostname', 'github.com'], { env, stdio: ['ignore', 'pipe', 'ignore'] });
      let token = '';
      asked.stdout.on('data', (chunk: Buffer) => { token += chunk.toString(); });
      asked.on('error', (err) => failed(new Error(`gh could not be started: ${err.message}`)));
      asked.on('close', () => {
        if (token.trim() === '') return failed(new Error('gh signed in but gave no token'));
        if (!started) return failed(new Error('gh gave no code'));
        if (over) return;
        over = true;
        clear();
        settle!.ok(token.trim());
      });
    });
  });
}

/** What GitHub says of the account a token belongs to. Throws, in words for the owner, when GitHub does not accept it. */
export async function whoIs(token: string, send: typeof fetch): Promise<{ login: string; created: string; repos: number; scopes: string[] }> {
  let res: Response;
  try {
    res = await send('https://api.github.com/user', { headers: { accept: 'application/vnd.github+json', authorization: `Bearer ${token}`, 'user-agent': 'teneral-kit-github' }, signal: AbortSignal.timeout(20_000) });
  } catch (err) {
    throw new Error(`GitHub could not be reached: ${(err instanceof Error ? err.message : String(err)).replaceAll(token, '[token]')}`);
  }
  if (res.status === 401) throw new Error('GitHub did not accept the token: it has expired or was revoked');
  if (!res.ok) throw new Error(`GitHub answered with status ${res.status}`);
  const body = await res.json() as { login?: unknown; created_at?: unknown; public_repos?: unknown };
  if (typeof body.login !== 'string' || !/^[A-Za-z0-9-]{1,39}$/.test(body.login)) throw new Error('GitHub did not say whose token this is');
  return { scopes: (res.headers.get('x-oauth-scopes') ?? '').split(',').map(scope => scope.trim()), login: body.login, created: typeof body.created_at === 'string' ? body.created_at.slice(0, 10) : '', repos: typeof body.public_repos === 'number' ? body.public_repos : 0 };
}

/** The sign-in as a check, over whatever starts it: the code is shown, and the owner's typing it elsewhere is waited for. */
export const signInWith = (start: (workflow: boolean) => Promise<DeviceSignIn>) => async (values: Record<string, string>, o: Context): Promise<Checked> => {
  const workflow = values.requestWorkflow === 'yes';
  let under: DeviceSignIn;
  try { under = await start(workflow); } catch (err) { return { ok: false, why: err instanceof Error ? err.message : String(err) }; }
  const leave = () => under.cancel();
  o.signal.addEventListener('abort', leave, { once: true });
  try {
    o.show(['In a browser where you are logged in as the agent\'s account, not your own, open', under.url, 'and type this code:'], under.code);
    const token = await under.done;
    const account = await whoIs(token, o.fetch);
    if (workflow) {
      if (!account.scopes.includes('workflow')) throw new Error('GitHub did not confirm the workflow scope.');
      const expected = values.login || (values.token ? (await whoIs(values.token, o.fetch)).login : undefined);
      if (expected && account.login.toLowerCase() !== expected.toLowerCase()) {
        throw new Error(`Expected ${expected}, but the code was typed by ${account.login}.`);
      }
    }
    const facts = [account.created === '' ? '' : `made ${account.created}`, `${account.repos === 1 ? 'one public repository' : `${account.repos} public repositories`}`].filter((fact) => fact !== '').join(', ');
    return { ok: true, forget: ['requestWorkflow'], values: { ...values, token, login: account.login, account: `${account.login} (${facts})` }, said: [`Signed in to GitHub as ${account.login}.`], left: ['To offer a change to the species the account needs a place it may push to: its own fork of the species, which it makes itself.'] };
  } catch (err) {
    under.cancel();
    return { ok: false, why: err instanceof Error ? err.message : String(err) };
  } finally { o.signal.removeEventListener('abort', leave); }
};

export const checks = { signIn: signInWith(workflow => deviceSignIn(undefined, workflow)) };
