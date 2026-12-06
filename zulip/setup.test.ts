import { expect, test } from 'bun:test';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { checks } from './setup';
import { zulipAt } from './index';

const TENERAL = process.env.TENERAL_DIR ?? join(import.meta.dir, '..', '..', 'teneral');

test('the setup\'s check asks the organization whose account the key is, keeps the address as its origin, and never says the key', async () => {
  const asked: { url: string; auth: string }[] = [];
  const answer = (status: number, body: unknown) => (async (url: URL | string, init?: RequestInit) => { asked.push({ url: String(url), auth: (init?.headers as Record<string, string>).Authorization ?? '' }); return new Response(JSON.stringify(body), { status }); }) as unknown as typeof fetch;
  const bot = await checks.account({ site: 'example.zulipchat.com/some/page', email: 'mica-bot@example.zulipchat.com', api_key: 'k3y' }, { fetch: answer(200, { result: 'success', user_id: 7, full_name: 'Mica', is_bot: true, email: 'mica-bot@example.zulipchat.com' }) });
  expect(asked).toEqual([{ url: 'https://example.zulipchat.com/api/v1/users/me', auth: `Basic ${Buffer.from('mica-bot@example.zulipchat.com:k3y').toString('base64')}` }]);
  expect(bot).toMatchObject({ ok: true, values: { site: 'https://example.zulipchat.com', email: 'mica-bot@example.zulipchat.com', api_key: 'k3y' }, said: ['Connected: Mica (mica-bot@example.zulipchat.com), a bot, in example.zulipchat.com.'] });
  // A bot is told of channels; a person's account is not.
  expect((bot as { left: string[] }).left).toHaveLength(3);
  const person = await checks.account({ site: 'https://example.zulipchat.com', email: 'a@b.c', api_key: 'k3y' }, { fetch: answer(200, { result: 'success', user_id: 8, full_name: 'A', is_bot: false }) });
  expect((person as { left: string[] }).left).toHaveLength(1);
  expect(await checks.account({ site: 'https://example.zulipchat.com', email: 'a@b.c', api_key: 'k3y' }, { fetch: answer(401, {}) })).toEqual({ ok: false, why: 'the organization does not know this e-mail with this key' });
  expect(await checks.account({ site: 'http://example.zulipchat.com', email: 'a@b.c', api_key: 'k3y' }, { fetch: answer(200, {}) })).toMatchObject({ ok: false, why: expect.stringContaining('https://') });
  const down = await checks.account({ site: 'https://example.zulipchat.com', email: 'a@b.c', api_key: 'k3y' }, { fetch: (async () => { throw new Error('refused with k3y in it'); }) as unknown as typeof fetch });
  expect(down).toMatchObject({ ok: false });
  expect(JSON.stringify(down)).not.toContain('k3y');
});

test('the kit reaches the organization with what the owner answered at its setup', async () => {
  const { bench } = await import(join(TENERAL, 'test', 'body', 'kit-bench.ts'));
  const { writeKitSettings } = await import(join(TENERAL, 'body', 'kit-settings.ts'));
  const auth = mkdtempSync(join(tmpdir(), 'zulip-setup-auth-'));
  const b = bench('zulip', JSON.parse(readFileSync(join(import.meta.dir, 'kit.json'), 'utf8')), { auth });
  try {
    const { options } = zulipAt({ core: b.core, workspace: b.workspace });
    expect(options.credentials()).toBeUndefined();
    writeKitSettings(auth, 'zulip', { site: 'https://example.zulipchat.com', email: 'mica-bot@example.zulipchat.com', api_key: 'k3y' });
    expect(options.credentials()).toEqual({ site: 'https://example.zulipchat.com', email: 'mica-bot@example.zulipchat.com', api_key: 'k3y' });
  } finally { b.dispose(); rmSync(b.dir, { recursive: true, force: true }); rmSync(auth, { recursive: true, force: true }); }
});
