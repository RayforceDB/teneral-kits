import { expect, test } from 'bun:test';
import { zulipAt } from './index';

// Capture what the kit registers, without a listener, settings or network access.
function registered(answer: (url: URL, init: RequestInit) => Response, configured = true) {
  let lookup!: (name: string, signal?: AbortSignal) => Promise<unknown>;
  const core = { chat(spec: any) { lookup = spec.service.lookupName; return {}; } };
  zulipAt({ core: core as any, workspace: '' }, {
    credentials: () => configured ? { site: 'https://realm.invalid', email: 'bot@invalid', api_key: 'fake' } : undefined,
    send: (async (input, init) => answer(new URL(String(input)), init!)) as typeof fetch,
  });
  return lookup;
}
const member = (user_id: number, full_name = 'Ada Lee', is_active = true) => ({ user_id, full_name, is_active, email: 'private@invalid' });
const roster = (members: unknown[]) => ({ result: 'success', msg: '', members });

test('registered exact lookup reads fresh active members, returning only distinct IDs and names', async () => {
  let rows = [member(9, 'ADA LEE', false), member(2, ' Ada Lee '), member(2, ' Ada Lee '), member(6, 'Ada Lee Jr')];
  let calls = 0;
  const lookup = registered((url, init) => {
    calls++;
    expect(url.href).toBe('https://realm.invalid/api/v1/users');
    expect(init).toMatchObject({ method: 'GET', redirect: 'error', cache: 'no-store' });
    expect(new Headers(init.headers).get('authorization')).toBe('Basic ' + Buffer.from('bot@invalid:fake').toString('base64'));
    return Response.json(roster(rows));
  });
  expect(await lookup('  aDa LeE')).toEqual([{ id: '2', name: 'Ada Lee' }]);
  expect(await lookup('Ada')).toEqual([]);
  rows.push(member(3), member(4));
  expect(await lookup('Ada Lee')).toEqual([{ id: '2', name: 'Ada Lee' }, { id: '3', name: 'Ada Lee' }]);
  rows = [];
  expect(await lookup('Ada Lee')).toEqual([]);
  expect(calls).toBe(4);
});

test('partial, malformed and unavailable never yield directory evidence', async () => {
  for (const response of [
    Response.json(roster([member(2), member(3), {}])), Response.json(roster([member(2), member(2, 'Changed')])),
    Response.json(roster([member(2), { ...member(4), is_active: undefined }])), Response.json({ result: 'success' }),
    Response.json({ ...roster([member(2)]), next_cursor: 'more' }), Response.json(roster([member(2)]), { status: 206 }),
    new Response('bad json'), Response.json({ result: 'error', members: [] }), new Response('', { status: 403 }),
  ]) expect(await registered(() => response)('Ada Lee')).toBeNull();
  expect(await registered(() => Response.json(roster([member(2, 'addr@invalid')])))('addr@invalid')).toBeNull();
  expect(await registered(() => Response.json(roster([member(2, "Unknown user")]))) ("Unknown user")).toBeNull();
  let calls = 0;
  const down = () => { calls++; throw Error('private upstream text'); };
  expect(await registered(down, false)('Ada Lee')).toBeNull();
  expect(await registered(down)('Ada Lee', AbortSignal.abort())).toBeNull();
  expect(calls).toBe(0);
  expect(await registered(down)('Ada Lee')).toBeNull();
  expect(calls).toBe(1);
});

test('caller abort reaches transport and discards a late response', async () => {
  const controller = new AbortController();
  let aborted = false;
  const lookup = registered((_, init) => {
    controller.abort();
    aborted = init.signal!.aborted;
    return Response.json(roster([member(2)]));
  });
  expect(await lookup('Ada Lee', controller.signal)).toBeNull();
  expect(aborted).toBe(true);
});
