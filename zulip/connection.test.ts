import manifest from './kit.json';
import { expect, test } from 'bun:test';
import { existsSync, mkdtempSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { zulipAt } from './index';

// Same real bench and registry as the kit's compat tests. Supply dir to skip the birth event.
const body = process.env.TENERAL_DIR ?? join(import.meta.dir, '../../teneral');
const { bench } = await import(join(body, 'test/body/kit-bench.ts'));
const { reference } = await import(join(body, 'body/chat-tools.ts'));
const site = 'https://one.invalid';
const urls = ['/users/me', '/messages/42?apply_markdown=false', '/users'].map(p => site + '/api/v1' + p);
const q = { message: 42, owner: 8, digest: '111483dcbf33f1a113a18bd1f7396f7eaf4dad7c6a53958e9aabfb4213958db1', target: 12, name: 'Lin' };
for (const variant of ['ok', 'settings', 'redirect', 'owner', 'sender', 'digest', 'extra recipient', 'wrong recipient', 'edited', 'message id',
  'inactive', 'bot', 'target id', 'target name', 'duplicate', 'partial']) test('registered classifyDirect: ' + variant, async () => {
  const dir = mkdtempSync(join(import.meta.dir, '.fixture-'));
  const b = bench('zulip', manifest, { dir, settings: { site, email: 'fixture@invalid', api_key: 'synthetic' } });
  try {
    b.paired.add(variant === 'owner' ? '88' : '8');
    const config = { site, email: 'fixture@invalid', api_key: 'synthetic' };
    const recipients = [{ id: 8 }, { id: variant === 'wrong recipient' ? 77 : 7 }];
    if (variant === 'extra recipient') recipients.push({ id: 77 });
    const row = { user_id: variant === 'target id' ? 13 : 12, full_name: variant === 'target name' ? 'lin' : 'Lin',
      is_active: variant !== 'inactive', is_bot: variant === 'bot' };
    const replies = [{ user_id: 7 }, { message: { id: variant === 'message id' ? 43 : 42, sender_id: variant === 'sender' ? 18 : 8,
      type: 'private', content_type: 'text/x-markdown', content: (variant === 'digest' ? '' : '  ') + 'original 🚀\r\n',
      display_recipient: recipients, ...(variant === 'edited' ? { last_edit_timestamp: 0 } : {}) } },
      { members: variant === 'duplicate' ? [row, { ...row, user_id: 20, full_name: ' LIN ' }] : [row],
        ...(variant === 'partial' ? { next_cursor: 'more' } : {}) }];
    const calls: unknown[] = [];
    let captures = 0;
    zulipAt({ core: b.core, workspace: b.workspace }, { ...(variant === 'settings' ? {} : { credentials: () => { captures++; return config; } }),
      send: (async (input, init) => {
        const i = calls.length;
        calls.push([String(input), init?.method, init?.redirect, init?.cache, new Headers(init?.headers).get('authorization')]);
        // Rotate even the *same object* while the operation is in flight.
        Object.assign(config, { site: 'https://other.invalid', email: 'changed', api_key: 'changed' });
        if (variant === 'redirect' && i === 1) return Response.redirect('https://other.invalid/api/v1/messages/42', 307);
        return Response.json({ result: 'success', ...replies[i] });
      }) as typeof fetch });
    const { service } = reference('zulip:42');
    expect(await service.classifyDirect(q)).toBe(variant === 'ok' || variant === 'settings');
    const count = variant === 'owner' ? 0 : ['redirect','sender','digest','extra recipient','wrong recipient','edited','message id'].includes(variant) ? 2 : 3;
    expect(captures).toBe(count && variant !== 'settings' ? 1 : 0);
    expect(calls).toEqual(urls.slice(0, count).map(u => [u, 'GET', 'error', 'no-store', 'Basic ' + Buffer.from('fixture@invalid:synthetic').toString('base64')]));
    expect(existsSync(b.journal)).toBe(false);
  } finally { b.dispose(); rmSync(dir, { recursive: true, force: true }); }
});
