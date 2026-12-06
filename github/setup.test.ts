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
