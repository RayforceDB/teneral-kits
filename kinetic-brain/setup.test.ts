import { expect, test } from 'bun:test';
import { checks } from './setup';

const TOKEN = 'kht_brain-token-for-the-test-0123456789';
const answer = (status: number, body: unknown, seen: string[] = []) => (async (url: string | URL, init?: RequestInit) => {
  seen.push(`${url} ${(init?.headers as Record<string, string>).authorization} ${init?.body}`);
  return new Response(JSON.stringify(body), { status });
}) as unknown as typeof fetch;
const brainTools = { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'tasks_list' }, { name: 'role_define' }, { name: 'task_prioritize' }] } };

test('the setup\'s check asks the hub whether the token is a brain\'s, and never says the token', async () => {
  const seen: string[] = [];
  expect(await checks.hub({ hub: ' hub.example.org/ ', token: ` ${TOKEN} ` }, { fetch: answer(200, brainTools, seen) })).toMatchObject({ ok: true, values: { hub: 'https://hub.example.org', token: TOKEN } });
  expect(seen).toEqual([`https://hub.example.org/mcp Bearer ${TOKEN} {"jsonrpc":"2.0","id":1,"method":"tools/list"}`]);
  expect(await checks.hub({ hub: 'https://hub.example.org', token: TOKEN }, { fetch: answer(401, { error: 'unauthorized' }) })).toMatchObject({ ok: false, why: expect.stringContaining('does not know this token') });
  // An attempt's token sees only the agent's tools: not the brain's.
  const agent = { jsonrpc: '2.0', id: 1, result: { tools: [{ name: 'rooms_list' }, { name: 'task_note' }] } };
  expect(await checks.hub({ hub: 'https://hub.example.org', token: TOKEN }, { fetch: answer(200, agent) })).toMatchObject({ ok: false, why: expect.stringContaining('agent\'s') });
  expect(await checks.hub({ hub: 'http://hub.example.org', token: TOKEN }, { fetch: answer(200, brainTools) })).toMatchObject({ ok: false });
  const down = await checks.hub({ hub: 'https://hub.example.org', token: TOKEN }, { fetch: (async () => { throw new Error(`refused with ${TOKEN}`); }) as unknown as typeof fetch });
  expect(JSON.stringify(down)).not.toContain(TOKEN);
});
