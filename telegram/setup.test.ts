import { expect, test } from 'bun:test';
import { checks } from './setup';

const TOKEN = '123456789:' + 'A'.repeat(35);
const telegram = (answers: Record<string, { status?: number; body: unknown }>) => (async (url: string) => {
  const method = String(url).split('/').pop()!;
  expect(String(url)).toBe(`https://api.telegram.org/bot${TOKEN}/${method}`);
  const a = answers[method] ?? { status: 404, body: {} };
  return new Response(JSON.stringify(a.body), { status: a.status ?? 200 });
}) as unknown as typeof fetch;

test('the setup\'s check asks Telegram which bot the token is, and stops for a bot whose messages a webhook takes', async () => {
  const me = { body: { ok: true, result: { id: 5, is_bot: true, username: 'mica_bot', first_name: 'Mica', can_read_all_group_messages: false } } };
  const ok = await checks.bot({ token: TOKEN }, { fetch: telegram({ getMe: me, getWebhookInfo: { body: { ok: true, result: { url: '' } } } }) });
  expect(ok).toMatchObject({ ok: true, values: { token: TOKEN }, said: ['Connected: @mica_bot (Mica).'] });
  expect((ok as { left: string[] }).left[1]).toContain('privacy mode is on');
  expect(JSON.stringify((ok as { said: string[]; left: string[] }).said)).not.toContain(TOKEN);
  const hooked = await checks.bot({ token: TOKEN }, { fetch: telegram({ getMe: me, getWebhookInfo: { body: { ok: true, result: { url: 'https://elsewhere.example/hook' } } } }) });
  expect(hooked).toMatchObject({ ok: false, stop: true, why: expect.stringContaining('elsewhere.example') });
  expect(await checks.bot({ token: TOKEN }, { fetch: telegram({ getMe: { status: 401, body: {} } }) })).toEqual({ ok: false, why: 'Telegram does not know this token' });
  const down = await checks.bot({ token: TOKEN }, { fetch: (async () => { throw new Error(`no route to bot${TOKEN}`); }) as unknown as typeof fetch });
  expect(JSON.stringify(down)).not.toContain(TOKEN);
});
