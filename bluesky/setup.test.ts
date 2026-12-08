import { expect, test } from 'bun:test';
import kit from './kit.json';
import { checks } from './setup';

const input = { handle: ' @Alice.Example.Org ', app_password: 'abcd-efgh-ijkl-mnop' };
const did = 'did:plc:' + 'a'.repeat(24);
const token = (scope: string, sub = did) => 'header.' + Buffer.from(JSON.stringify({ scope, sub })).toString('base64url') + '.signature';
const session = { handle: 'ALICE.EXAMPLE.ORG', did, accessJwt: token('com.atproto.appPass'), refreshJwt: 'mock-refresh' };
function run(reply: () => Response, values: Record<string, string> = input) {
  const calls: { url: string; init?: RequestInit }[] = [];
  const result = checks.account(values, { fetch: (async (url, init) => {
    calls.push({ url: String(url), init });
    return reply();
  }) as typeof fetch });
  return { calls, result };
}

test('terminal asks for a hidden password; verification is the final step', () => {
  expect(kit.setup.module).toBe('setup.ts');
  expect(kit.setup.steps).toMatchObject([{ note: expect.stringContaining('access OFF') }, { ask: 'handle' }, { secret: 'app_password' }, { check: 'account' }]);
});

test('fixed verifier accepts normalized handle and same prior pin, and keeps no session', async () => {
  for (const values of [input, { ...input, did }]) {
    const { result, calls } = run(() => Response.json(session), values);
    expect(await result).toEqual({ ok: true, values: { handle: 'alice.example.org', app_password: input.app_password, did }, said: ['Bluesky account verified.'] });
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({ url: 'https://bsky.social/xrpc/com.atproto.server.createSession', init: { method: 'POST', redirect: 'error', headers: { 'Content-Type': 'application/json' } } });
    expect(JSON.parse(String(calls[0]?.init?.body))).toEqual({ identifier: 'alice.example.org', password: input.app_password });
  }
});

test('bad local input never reaches fetch', async () => {
  for (const values of [{ ...input, handle: 'https://bsky.social' }, { ...input, handle: 'a@b.co' }, { ...input, app_password: 'account-password' }]) {
    const { result, calls } = run(() => Response.json(session), values);
    expect(await result).toMatchObject({ ok: false });
    expect(calls).toHaveLength(0);
  }
});

test('rejects a changed pin even with the expected handle', async () => {
  expect(await run(() => Response.json(session), { ...input, did: did.replace(/a$/, 'b') }).result).toMatchObject({ ok: false, stop: true });
});

test('setup rejects a different returned handle even with the expected pin', async () => {
  const { result } = run(() => Response.json({ ...session, handle: 'renamed.example.org' }), { ...input, did });
  expect(await result).toEqual({ ok: false, why: 'Bluesky returned a different handle.', stop: true });
});

test('fail closed without returning settings or echoing transport/session data', async () => {
  const leaked = [input.app_password, session.accessJwt, session.refreshJwt].join(' ');
  for (const reply of [
    () => { throw new Error(leaked); },
    () => Response.redirect('https://elsewhere.invalid', 307),
    () => new Response(leaked, { status: 401 }),
    () => new Response(leaked),
    ... [{ active: false }, { handle: 'another.bsky.social' }, { did: 'invalid' }, { accessJwt: null },
      { accessJwt: token('com.atproto.access') }, { accessJwt: token('com.atproto.appPassPrivileged') },
      { accessJwt: token('com.atproto.appPass', 'wrong-account') }, { accessJwt: 'invalid' }
    ].map(fields => () => Response.json({ ...session, ...fields })),
  ]) {
    const out = await run(reply).result;
    expect(out.ok).toBe(false);
    expect(out).not.toHaveProperty('values');
    for (const secret of [input.app_password, session.accessJwt, session.refreshJwt]) expect(JSON.stringify(out)).not.toContain(secret);
  }
});
