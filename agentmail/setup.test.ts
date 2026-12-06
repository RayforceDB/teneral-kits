import { expect, test } from 'bun:test';
import { checks } from './setup';

test('the setup\'s check asks AgentMail whether it knows the key, and never says the key', async () => {
  const seen: string[] = [];
  const answer = (status: number, body: unknown) => (async (url: string, init?: RequestInit) => { seen.push(`${url} ${(init?.headers as Record<string, string>).Authorization}`); return new Response(JSON.stringify(body), { status }); }) as unknown as typeof fetch;
  expect(await checks.key({ api_key: ' am_k3y ' }, { fetch: answer(200, { inboxes: [{}] }) })).toEqual({ ok: true, values: { api_key: 'am_k3y' }, said: ['AgentMail knows the key: it opens one inbox.'], left: [] });
  expect(seen).toEqual(['https://api.agentmail.to/v0/inboxes Bearer am_k3y']);
  expect((await checks.key({ api_key: 'am_k3y' }, { fetch: answer(200, { inboxes: [] }) }) as { left: string[] }).left).toHaveLength(1);
  expect(await checks.key({ api_key: 'am_k3y' }, { fetch: answer(401, {}) })).toEqual({ ok: false, why: 'AgentMail does not know this key' });
  const down = await checks.key({ api_key: 'am_k3y' }, { fetch: (async () => { throw new Error('no route with am_k3y'); }) as unknown as typeof fetch });
  expect(JSON.stringify(down)).not.toContain('am_k3y');
});
