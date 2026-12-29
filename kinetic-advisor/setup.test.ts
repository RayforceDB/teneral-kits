import { expect, test } from 'bun:test';
import { checks } from './setup';

const TOKEN = 'kht_advisor-token-for-the-test-0123456789';
const answer = (status: number, ...names: string[]) => (async () => new Response(JSON.stringify({ jsonrpc: '2.0', id: 1, result: { tools: names.map((name) => ({ name })) } }), { status })) as unknown as typeof fetch;
const ask = (fetch: typeof globalThis.fetch, hub = ' hub.example.org/ ') => checks.hub({ hub, token: ` ${TOKEN} ` }, { fetch });

test('only an advisor\'s token is taken, over https, and the token is never said', async () => {
  expect(await ask(answer(200, 'rooms_list', 'advice_wanted'))).toMatchObject({ ok: true, values: { hub: 'https://hub.example.org', token: TOKEN } });
  expect(await ask(answer(200, 'rooms_list', 'advice_wanted', 'item_give'))).toMatchObject({ ok: false, why: expect.stringContaining('may run the hub') });
  expect(await ask(answer(200, 'rooms_list'))).toMatchObject({ ok: false, why: expect.stringContaining('no advisor') });
  expect(await ask(answer(401))).toMatchObject({ ok: false, why: expect.stringContaining('does not know') });
  expect(await ask(answer(200, 'advice_wanted'), 'http://hub.example.org')).toMatchObject({ ok: false });
  const down = await ask((async () => { throw new Error(`refused with ${TOKEN}`); }) as unknown as typeof fetch);
  expect(JSON.stringify(down)).not.toContain(TOKEN);
});
