import { expect, test } from 'bun:test';
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { deviceSignIn, signInWith } from './setup';

// A stand-in for `gh`: it prints a code as gh does without a terminal, waits a moment, and gives a token when asked.
function fakeGh(dir: string, o: { fail?: boolean; hang?: boolean } = {}): string[] {
  const file = join(dir, 'gh');
  writeFileSync(file, `#!/bin/sh
if [ "$1" = auth ] && [ "$2" = login ]; then
  printf "%s\\n" "$@" > "$0.args"
  echo '! First copy your one-time code: AB12-CD34' >&2
  echo 'Open this URL to continue in your web browser: https://github.com/login/device' >&2
  ${o.hang ? 'exec sleep 30' : o.fail ? 'echo "error: the code expired" >&2; exit 1' : 'sleep 0.05; exit 0'}
fi
if [ "$1" = auth ] && [ "$2" = token ]; then echo gho_secret_token; fi
`);
  chmodSync(file, 0o755);
  return [file];
}
const github = (status: number, body: unknown) => (async () => new Response(JSON.stringify(body), { status })) as unknown as typeof fetch;

test('the sign-in shows the code, waits for it to be typed elsewhere, and says whose account it was without saying the token', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-kit-'));
  try {
    const shown: { lines: string[]; code?: string }[] = [];
    const o = { fetch: github(200, { login: 'morrow', created_at: '2026-01-02T00:00:00Z', public_repos: 1 }), show: (lines: string[], code?: string) => { shown.push({ lines, code }); }, signal: new AbortController().signal };
    const got = await signInWith(() => deviceSignIn(fakeGh(dir)))({}, o);
    expect(shown).toHaveLength(1);
    expect(shown[0]!.code).toBe('AB12-CD34');
    expect(shown[0]!.lines.join(' ')).toContain('https://github.com/login/device');
    expect(got).toMatchObject({ ok: true, values: { token: 'gho_secret_token', login: 'morrow', account: 'morrow (made 2026-01-02, one public repository)' }, said: ['Signed in to GitHub as morrow.'] });
    expect(JSON.stringify([(got as { said: string[] }).said, (got as { left: string[] }).left, shown])).not.toContain('gho_secret_token');
    // A token GitHub does not take, and a code that ran out, are said in words.
    expect(await signInWith(() => deviceSignIn(fakeGh(dir)))({}, { ...o, fetch: github(401, {}) })).toEqual({ ok: false, why: 'GitHub did not accept the token: it has expired or was revoked' });
    expect(await signInWith(() => deviceSignIn(fakeGh(dir, { fail: true })))({}, o)).toEqual({ ok: false, why: 'error: the code expired' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an owner who leaves ends the sign-in that waits for them', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'gh-kit-'));
  try {
    const leaving = new AbortController();
    const waiting = signInWith(() => deviceSignIn(fakeGh(dir, { hang: true })))({}, { fetch: github(200, {}), show: () => { leaving.abort(); }, signal: leaving.signal });
    expect(await waiting).toEqual({ ok: false, why: 'given up' });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('the kit\'s git and gh take the token from the kit\'s own answers, and are the machine\'s own without one', async () => {
  const { mkdtempSync, rmSync, writeFileSync, chmodSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  const dir = mkdtempSync(join(tmpdir(), 'github-kit-bin-'));
  try {
    // A machine whose own gh says what it was started with.
    const machine = join(dir, 'machine');
    await Bun.$`mkdir -p ${machine}`;
    writeFileSync(join(machine, 'gh'), '#!/bin/sh\nprintf "gh %s token=%s" "$*" "${GH_TOKEN:-none}"\n');
    chmodSync(join(machine, 'gh'), 0o755);
    const settings = join(dir, 'settings.json');
    writeFileSync(settings, JSON.stringify({ token: ' ghp_of_the_agent \n', own: 'yes' }));
    const bin = join(import.meta.dir, 'bin');
    const run = async (argv: string[], env: Record<string, string>, stdin = '') => {
      const p = Bun.spawn(argv, { env: { PATH: `${bin}:${machine}:${join(process.execPath, '..')}:/usr/bin:/bin`, HOME: dir, GIT_CONFIG_NOSYSTEM: '1', GIT_TERMINAL_PROMPT: '0', ...env }, stdin: new Blob([stdin]), stdout: 'pipe', stderr: 'pipe' });
      return (await new Response(p.stdout).text()).trim();
    };
    expect(await run(['gh', 'pr', 'list'], { TENERAL_KIT_GITHUB_SETTINGS: settings })).toBe('gh pr list token=ghp_of_the_agent');
    expect(await run(['gh', 'pr', 'list'], {})).toBe('gh pr list token=none');
    expect(await run(['gh', 'pr', 'list'], { TENERAL_KIT_GITHUB_SETTINGS: join(dir, 'absent.json') })).toBe('gh pr list token=none');
    const asked = 'protocol=https\nhost=github.com\n\n';
    expect(await run(['git', 'credential', 'fill'], { TENERAL_KIT_GITHUB_SETTINGS: settings }, asked)).toContain('username=x-access-token\npassword=ghp_of_the_agent');
    // Another host is not answered for.
    expect(await run(['git', 'credential', 'fill'], { TENERAL_KIT_GITHUB_SETTINGS: settings }, 'protocol=https\nhost=example.org\n\n')).not.toContain('ghp_of_the_agent');
    expect(await run(['git', '--version'], {})).toStartWith('git version');
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('owner setup stages a verified upgrade, and the next ordinary sign-in still requests no extra scope', async () => {
  const species = process.env.TENERAL_DIR ?? join(import.meta.dir, '..', '..', 'teneral');
  const { setupKit, plainUi } = await import(join(species, 'keeper/kit-setup.ts'));
  const { kitSettingsFile, readKitSettings, writeKitSettings } = await import(join(species, 'body/kit-settings.ts'));
  const { mkdirSync, readFileSync, copyFileSync } = await import('node:fs');
  const root = mkdtempSync(join(tmpdir(), 'github-setup-'));
  try {
    const auth = join(root, '.teneral/auth');
    const kits = join(root, '.teneral/kits');
    mkdirSync(join(kits, 'github'), { recursive: true });
    copyFileSync(join(import.meta.dir, 'kit.json'), join(kits, 'github/kit.json'));
    writeFileSync(join(kits, '.installed.json'), JSON.stringify({ github: {} }));
    const command = fakeGh(root);
    const signIn = signInWith(workflow => deviceSignIn(command, workflow));
    const original = { token: 'fixture-old', login: 'Morrow', own: 'yes', repositories: 'org/repo', extra: 'keep' };
    writeKitSettings(auth, 'github', original);
    const file = kitSettingsFile(auth, 'github');
    const before = readFileSync(file, 'utf8');
    const run = async (answers: string[], login: string, scopes?: string) => {
      const questions: string[] = [];
      const ui = plainUi({ say() {}, ask: async (q: string) => { questions.push(q); return answers.shift() ?? null; } }, () => { throw Error('unexpected run'); });
      const status = await setupKit({ root, kit: 'github', ui, load: async () => ({ checks: { signIn } }), fetch: async () => Response.json({ login }, { headers: scopes === undefined ? {} : { 'X-OAuth-Scopes': scopes } }) });
      expect(questions[0]).toContain('[y/N]');
      expect(answers).toEqual([]);
      return status;
    };
    const base = ['auth', 'login', '--hostname', 'github.com', '--git-protocol', 'https', '--web'];
    const args = () => readFileSync(join(root, 'gh.args'), 'utf8').trim().split('\n');
    for (const [login, scopes] of [['morrow', undefined], ['morrow', 'repo, workflow_other'], ['other', 'repo, workflow']] as const) {
      expect(await run(['y', 'n'], login, scopes)).toBe(1);
      expect(readFileSync(file, 'utf8')).toBe(before);
    }
    expect(await run(['y', 'n'], 'morrow', 'workflow')).toBe(1); // owner refuses
    expect(readFileSync(file, 'utf8')).toBe(before);
    expect(await run(['y', 'y', ''], 'morrow', 'repo, workflow')).toBe(0);
    expect(args()).toEqual([...base, '--scopes', 'workflow']);
    expect(readKitSettings(auth, 'github')).toMatchObject({ repositories: original.repositories, extra: 'keep', login: 'morrow', token: 'gho_secret_token' });
    expect(readKitSettings(auth, 'github')).not.toHaveProperty('requestWorkflow');
    expect(await run(['', 'y', ''], 'morrow')).toBe(0);
    expect(args()).toEqual(base);
  } finally { rmSync(root, { recursive: true, force: true }); }
});
