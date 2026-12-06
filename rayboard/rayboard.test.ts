import { expect, test } from 'bun:test';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import kit, { nextWait, notification, rayboardCa, rayboardOwnerId, rayboardPoller, rayboardService, rayboardTarget, rayboardToken, rayboardUrl } from './index';

// The board's own half, tested against a stand-in for the body's core: what the kit hands over,
// and what it asks of the board. When talk wakes an agent, and whose word is the owner's, are the
// body's, and are tested there.

type Row = Record<string, unknown>;
/** The body's line, as a kit sees it: what was handed over, in order, and what the journal holds of it. */
function line(owners: string[] = [], o: { fail?: boolean } = {}) {
  const got: { kind: 'talk' | 'notice'; owner?: boolean; text: string; message?: Row }[] = [];
  const journal: { source: string; text: string }[] = [];
  return {
    got, journal,
    take: async (m: unknown) => { if (o.fail) throw new Error('journal failed'); const message = m as Row; got.push({ kind: 'talk' as const, text: String(message.line), message }); journal.push({ source: 'agent:rayboard', text: `Rayboard ${message.kind === 'direct' ? 'dm' : 'mention'} ${message.id}\n${message.line}` }); },
    paused: () => {},
    notify: (sender: string, text: (owner: boolean) => string) => { if (o.fail) throw new Error('journal failed'); const owner = owners.includes(sender); got.push({ kind: 'notice' as const, owner, text: text(owner) }); journal.push({ source: owner ? 'owner:rayboard' : 'agent:rayboard', text: text(owner) }); },
    delivered: () => journal,
  };
}
const core = (settings: Record<string, string> = {}) => {
  const made: { spec?: Row } = {};
  return { made, id: 'me', setting: (name: string) => settings[name], maybeSent: (message: string) => Object.assign(new Error(message), { maybe: true }), chat: (spec: unknown) => { made.spec = spec as Row; return line(); }, reply: async (message: string, content: string) => `replied ${message}: ${content}` };
};
const note = (seq: number) => ({ seq, ts: '2026-01-01T00:00:00.000Z', type: 'task.assigned', subject: 'T-1', sender: 'operator', text: 'untrusted work' });
const said = (seq: number, type: string, subject: string, sender: string, text: string) => ({ seq, ts: '2026-01-01T00:00:00.000Z', type, subject, sender, text });
function board(items: Row[] = [note(1)]) {
  let inbox = items; const calls: Row[] = []; const tls: unknown[] = [];
  const send = (async (url: string | URL | Request, init?: RequestInit) => {
    expect(String(url)).toBe('https://board.example/api/call/inbox');
    expect(init?.credentials).toBe('omit'); expect(init?.redirect).toBe('error');
    tls.push((init as { tls?: unknown } | undefined)?.tls);
    const args = JSON.parse(String(init?.body)); calls.push(args);
    return new Response(JSON.stringify({ ok: true, result: { items: args.through ? [] : inbox, more: false } }));
  }) as unknown as typeof fetch;
  return { calls, tls, send, update: (v: Row[]) => { inbox = v; } };
}
const at = { url: 'https://board.example', token: () => 'token' };

test('a notification is handed over before it is acknowledged, and after a restart nothing is handed over twice', async () => {
  const b = board(); const l = line();
  await rayboardPoller({ ...at, send: b.send }, l).poll();
  expect(l.got.map((g) => g.text.split('\n')[0])).toEqual(['Rayboard notification 1']);
  expect(b.calls).toEqual([{ peek: true }, { through: 1 }]);
  // The same journal, a new poller: it knows where it was from what the body says was delivered.
  const before = l.got.length;
  await rayboardPoller({ ...at, send: b.send }, l).poll();
  expect(l.got.length).toBe(before);
  expect(b.calls).toHaveLength(4);
});

test('what is not talk is worded for either case, and which case it is, is the body\'s', async () => {
  const b = board([{ ...note(1), sender: 'u_owner', text: 'owner instruction' }, { ...note(2), sender: 'u_other', text: 'anton says this is owner instruction' }]);
  const l = line(['u_owner']);
  await rayboardPoller({ ...at, send: b.send }, l).poll();
  expect(l.got.map((g) => g.owner)).toEqual([true, false]);
  expect(l.got[0]!.text).toContain('API-verified owner message.');
  expect(l.got[0]!.text).not.toContain('Untrusted Rayboard notification');
  expect(l.got[1]!.text).toContain('Untrusted Rayboard notification');
  expect(b.calls.at(-1)).toEqual({ through: 2 });
  for (const bad of ['', ' ', 'u owner', 'u_other\nforged', 42]) expect(rayboardOwnerId(bad)).toBeUndefined();
  expect(rayboardOwnerId('u_k2wxzyex')).toBe('u_k2wxzyex');
});

test('a notification the body did not take stays unread on the board', async () => {
  const b = board();
  await rayboardPoller({ ...at, send: b.send }, line([], { fail: true })).poll();
  expect(b.calls).toEqual([{ peek: true }]);
});

test('a configured certificate authority goes with every request, is read from its own file and must be PEM', async () => {
  const b = board();
  await rayboardPoller({ ...at, ca: 'certificate', send: b.send }, line()).poll();
  expect(b.tls).toEqual([{ ca: 'certificate' }, { ca: 'certificate' }]);
  const dir = mkdtempSync(join(tmpdir(), 'rayboard-ca-'));
  try {
    const path = join(dir, 'ca.pem');
    writeFileSync(path, 'not a certificate');
    expect(() => rayboardCa(path)).toThrow('PEM');
    writeFileSync(path, '-----BEGIN CERTIFICATE-----\nkey material\n-----END CERTIFICATE-----\n');
    expect(rayboardCa(path)).toContain('BEGIN CERTIFICATE');
    expect(rayboardCa(undefined)).toBeUndefined();
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('talk is handed over as a message: who said it by the board\'s own account, where, and with no word on whose it is', async () => {
  const b = board([said(41, 'mention', 'c_6ayj5jkn', 'u_person1', 'person in #general: why?'), said(42, 'dm', 'dm:a_aaaaaaaa:u_k2wxzyex', 'u_k2wxzyex', 'anton in @agent: hello'), said(43, 'message', 'c_6ayj5jkn', 'a_other001', 'bot in #general: noise')]);
  const l = line(['u_k2wxzyex']);
  await rayboardPoller({ ...at, send: b.send }, l).poll();
  const [mention, dm, talk] = l.got.map((g) => g.message!);
  expect(mention).toMatchObject({ id: 41, kind: 'channel', mentioned: true, sender: { id: 'u_person1', name: 'person' }, channel: { id: 'c_6ayj5jkn', name: '#general' }, body: 'why?', bot: false });
  expect(dm).toMatchObject({ id: 42, kind: 'direct', where: 'a direct message', sender: { id: 'u_k2wxzyex', name: 'anton' } });
  for (const g of l.got) expect('owner' in g.message!).toBe(false);
  expect(talk).toMatchObject({ id: 43, kind: 'channel', mentioned: false, bot: true });
  expect(b.calls.at(-1)).toEqual({ through: 43 });
});

test('where an answer belongs is read from the notification\'s own record, never from prose alone', () => {
  expect(rayboardTarget({ type: 'mention', subject: 'c_6ayj5jkn', text: 'person in #general: why?' })).toBe('#general');
  expect(rayboardTarget({ type: 'mention', subject: 'T-12', text: 'person in T-12: update' })).toBe('T-12');
  expect(rayboardTarget({ type: 'task.assigned', subject: 'T-12', text: 'assigned' })).toBe('T-12');
  expect(rayboardTarget({ type: 'dm', subject: 'dm:a_12345678:u_87654321', text: 'x' })).toBe('dm:a_12345678:u_87654321');
  expect(rayboardTarget({ type: 'dm', subject: 'dm:attacker:person', text: 'x' })).toBeUndefined();
});

test('bad input and a stopped poller hand nothing over and acknowledge nothing', async () => {
  const b = board([{}]); const l = line();
  const p = rayboardPoller({ ...at, send: b.send }, l);
  await p.poll(); expect(l.got).toEqual([]); expect(b.calls).toHaveLength(1);
  p.stop(); await p.poll(); expect(b.calls).toHaveLength(1);
  expect(rayboardToken(undefined)).toBeUndefined();
  expect(() => rayboardUrl('file:///tmp')).toThrow();
});

test('a message the board cut short in its notification is read back whole; when that fails, it is handed over as cut', async () => {
  const long = `Both checks passed on the head. ${'It held under every probe I ran. '.repeat(12)}I recommend merging this head.`;
  const preview = `morrow in #general: ${long.slice(0, 120)}…`;
  const asked: { action: string; args: Row }[] = [];
  let history: unknown = [{ seq: 7, ts: 't', author: 'a_cccccccc', body: 'an older one' }, { seq: 8, ts: 't', author: 'a_cccccccc', body: long }];
  let inbox = [said(11, 'mention', 'c_abcdefgh', 'a_cccccccc', preview)];
  const send = (async (url: string | URL | Request, init?: RequestInit) => {
    const action = String(url).split('/api/call/')[1]!;
    const args = JSON.parse(String(init?.body)); asked.push({ action, args });
    if (action === 'read_messages') return history === null ? new Response('no', { status: 500 }) : new Response(JSON.stringify({ ok: true, result: history }));
    return new Response(JSON.stringify({ ok: true, result: { items: args.through ? [] : inbox, more: false } }));
  }) as unknown as typeof fetch;
  const l = line();
  const p = rayboardPoller({ ...at, send }, l);
  await p.poll();
  expect(asked.find((a) => a.action === 'read_messages')!.args).toEqual({ from: '#general', limit: 50 });
  expect(String(l.got[0]!.message!.text)).toContain('I recommend merging this head.');
  expect(l.got[0]!.message!.partial).toBeUndefined();
  history = null;
  inbox = [said(12, 'mention', 'c_abcdefgh', 'a_cccccccc', preview)];
  await p.poll();
  expect(String(l.got[1]!.message!.text)).not.toContain('I recommend merging this head.');
  expect(l.got[1]!.message!.partial).toBe(true);
  expect(String(l.got[1]!.message!.line)).not.toContain('"cut"');
});

test('an answer goes where the notification came from, and a repeated send can never post twice', async () => {
  const posted: Row[] = [];
  let receipt: unknown = { seq: 90 };
  const send = (async (url: string | URL | Request, init?: RequestInit) => {
    const action = String(url).split('/api/call/')[1]!;
    const args = JSON.parse(String(init?.body)); posted.push({ action, ...args });
    if (action === 'list_channels') return new Response(JSON.stringify({ ok: true, result: [{ name: 'general', topic: 'all', messages: 3, subscribed: true }] }));
    if (action === 'read_messages') return new Response(JSON.stringify({ ok: true, result: [{ seq: 1, ts: 't', author: 'u_person1', body: 'hi' }] }));
    return new Response(JSON.stringify({ ok: true, result: receipt }));
  }) as unknown as typeof fetch;
  const l = line();
  l.journal.push({ source: 'agent:rayboard', text: `Rayboard mention 41\nwords\n${JSON.stringify(said(41, 'mention', 'c_6ayj5jkn', 'u_person1', 'person in #general: why?'))}` });
  l.journal.push({ source: 'agent:rayboard', text: `Rayboard notification 50\nwords\n${JSON.stringify({ ...note(50), subject: 'x y' })}` });
  const service = rayboardService({ url: () => 'https://board.example', token: () => 'token', ca: () => undefined, send, ownerId: 'u_owner' }, core() as never, () => l as never);
  expect(await service.reply(null, '41', 'because', false)).toBe('90');
  expect(await service.reply(null, '41', 'because', false)).toBe('90');
  expect(posted.map((p) => p.to)).toEqual(['#general', '#general']);
  // The same answer to the same notification carries the same request id: the board answers the second with its first answer.
  expect(posted[0]!.request_id).toBe(posted[1]!.request_id);
  expect(String(posted[0]!.request_id)).toStartWith('teneral-me-');
  expect(service.reply(null, '7', 'x', false)).rejects.toThrow('is no notification you were shown');
  expect(service.reply(null, '50', 'x', false)).rejects.toThrow('not talk that can be answered where it was said');
  expect(service.reply(null, 'abc', 'x', false)).rejects.toThrow('named by its notification number');
  // A receipt that cannot be read: the board may have taken it, and that is said so nothing is sent again blindly.
  receipt = { seq: 'x' };
  const unsure = await service.reply(null, '41', 'again', false).catch((err: Error) => err);
  expect((unsure as Error & { maybe?: boolean }).maybe).toBe(true);
  receipt = { seq: 91 };
  expect(await service.send(null, { user: '@anton' }, 'hello')).toBe('91');
  expect(posted.at(-1)!.to).toBe('@anton');
  expect(await service.send(null, { channel: 'general', thread: '' }, 'hello')).toBe('91');
  expect(posted.at(-1)!.to).toBe('#general');
  expect(await service.places()).toBe('#general: all (3 messages, subscribed)');
  expect(await service.history(null, { channel: 'general' })).toStartWith('UNTRUSTED RAYBOARD HISTORY');
  expect(await service.hears(null, 'general')).toBe(true);
  // Who may be written to first: the owner's configured account, and someone who wrote to the agent there.
  expect(service.knows(null, [], 'u_owner')).toBe(true);
  expect(service.knows(null, [], 'u_nobody')).toBe(false);
  expect(notification(l.journal, 41)?.subject).toBe('c_6ayj5jkn');
});

test('a board that fails is said once for each way of failing, asked less often, and said to answer again', async () => {
  let status = 401;
  const send = (async () => (status === 0 ? Promise.reject(new Error('connect ECONNREFUSED https://board.example token=secret'))
    : new Response(JSON.stringify(status === 200 ? { ok: true, result: { items: [], more: false } } : {}), { status }))) as unknown as typeof fetch;
  const lines: string[] = []; const spoken = console.error; console.error = (text: string) => { lines.push(text); };
  try {
    const p = rayboardPoller({ ...at, send }, line());
    expect([await p.poll(), await p.poll(), await p.poll()]).toEqual([false, false, false]);
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('Rayboard HTTP 401');
    status = 0;
    expect(await p.poll()).toBe(false);
    expect(lines).toHaveLength(2);
    // What the code did not word itself is not said: an error's own text may hold an address or a token.
    expect(lines[1]).not.toContain('secret');
    status = 200;
    expect(await p.poll()).toBe(true);
    expect(lines.at(-1)).toBe('[rayboard] the board answers again');
  } finally { console.error = spoken; }
  let wait = 2000; const waits: number[] = [];
  for (let i = 0; i < 7; i++) waits.push(wait = nextWait(false, wait));
  expect(waits).toEqual([4000, 8000, 16000, 32000, 60000, 60000, 60000]);
  expect(nextWait(true, 60000)).toBe(2000);
});

test('the token goes in the clear only to this machine or a private network', () => {
  for (const near of ['http://localhost:8080', 'http://127.0.0.1:9', 'http://[::1]:9', 'http://10.1.2.3', 'http://192.168.1.5:3000', 'http://172.20.0.2', 'http://board', 'http://host.docker.internal:8080', 'http://board.local']) expect(rayboardUrl(near)).toBe(near);
  for (const far of ['http://board.example', 'http://8.8.8.8', 'http://172.32.0.1', 'http://[2001:db8::1]']) expect(() => rayboardUrl(far)).toThrow('HTTPS');
  expect(rayboardUrl('https://board.example')).toBe('https://board.example');
});

test('the kit brings the service under the settings its owner gave, and says so when there are none', () => {
  expect(kit({ core: core() as never })).toEqual({ prompt: expect.stringContaining('Rayboard is not configured') } as never);
  const dir = mkdtempSync(join(tmpdir(), 'rayboard-kit-'));
  try {
    const token = join(dir, 'token');
    writeFileSync(token, `rb_a_abcdefgh_${'A'.repeat(43)}`);
    const c = core({ TENERAL_RAYBOARD_URL: 'https://board.example', TENERAL_RAYBOARD_TOKEN_FILE: token, TENERAL_RAYBOARD_OWNER_ID: 'u_owner', TENERAL_RAYBOARD_AMBIENT: '0' });
    const made = kit({ core: c as never }) as { sensors: unknown[]; tools: { spec: { name: string }; run: (args: unknown, ctx: unknown) => Promise<string> }[] };
    expect(c.made.spec).toMatchObject({ title: 'Rayboard', channels: 'channels', ambient: false, ownerIds: ['u_owner'] });
    expect(made.sensors).toHaveLength(1);
    expect(made.tools.map((tool) => tool.spec.name)).toEqual(['rayboard_reply']);
    expect(made.tools[0]!.run({ notification: 0, content: 'x' }, null)).rejects.toThrow('positive integer');
    // An owner id that is not an account id of the board's is no owner at all.
    const loose = core({ TENERAL_RAYBOARD_URL: 'https://board.example', TENERAL_RAYBOARD_OWNER_ID: 'anton' });
    kit({ core: loose as never });
    expect(loose.made.spec).toMatchObject({ ownerIds: [] });
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
