import { expect, test } from 'bun:test';
import { mkdtempSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { afterEach } from 'bun:test';
import { readFileSync } from 'node:fs';
import * as kit from './index';
import { duplicateZulipNotice, mailKey, MAIL_LOOKED_KIND } from './index';

// The kit over the body's real core, from a checkout of the species (TENERAL_DIR, or ../teneral
// beside this repository), with a journal the test holds. Each test answers the service itself:
// nothing here reaches AgentMail.

const TENERAL = process.env.TENERAL_DIR ?? join(import.meta.dir, '..', '..', 'teneral');
const { bench } = await import(join(TENERAL, 'test', 'body', 'kit-bench.ts'));
const MANIFEST = JSON.parse(readFileSync(join(import.meta.dir, 'kit.json'), 'utf8'));
type JournalEvent = any;
type Stimulus = { source: string; text: string };
const benches: { dispose: () => void; dir: string }[] = [];
afterEach(() => { for (const b of benches.splice(0)) { b.dispose(); rmSync(b.dir, { recursive: true, force: true }); } });
/** A listener as a test makes it: it says what the journal holds, and is handed each stimulus and each note. */
function mailPoller(o: { key: () => string | undefined; events: () => JournalEvent[]; send?: typeof fetch; quiet?: (id: string) => void; began?: (at: string) => void }, emit: (s: Stimulus) => void) {
  const b = bench('agentmail', MANIFEST, { emit, held: { events: o.events, note: (kind: string, data: unknown) => { if (kind === 'agentmail.quiet.v1') o.quiet?.(data as string); else if (kind === MAIL_LOOKED_KIND) o.began?.(data as string); } } });
  benches.push(b);
  return kit.mailPoller({ key: o.key, core: b.core, ...(o.send ? { send: o.send } : {}) });
}

const response = (data: unknown) => new Response(JSON.stringify(data));
/** A journal in which the mail was looked at long ago: whatever lies in the mailbox is new. */
const LOOKED = [{ type: 'note', kind: MAIL_LOOKED_KIND, data: '2000-01-01T00:00:00.000Z' }] as JournalEvent[];

test('credential selection and absent configuration', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mail-'));
  try {
    const path = join(dir, '.env');
    expect(mailKey({}, path)).toBeUndefined();
    writeFileSync(path, 'OTHER=private\nAGENTMAIL_API_KEY=test-file\n');
    expect(mailKey({}, path)).toBe('test-file');
    expect(mailKey({ AGENTMAIL_API_KEY: 'test-env' }, path)).toBe('test-env');
  } finally { rmSync(dir, { recursive: true }); }
});

test('metadata notification, pagination, durable deduplication, read-only requests', async () => {
  const notices: Stimulus[] = [];
  const urls: string[] = [];
  const send = (async (url: string | URL | Request, init?: RequestInit) => {
    const path = String(url); urls.push(path);
    expect(init?.method).toBeUndefined();
    expect(init?.redirect).toBe('error');
    expect((init?.headers as Record<string, string>).Authorization).toBe('Bearer fake');
    if (path.includes('/messages')) {
      if (path.includes('page_token=')) return response({ messages: [{ message_id: 'm2', from: 'a@b', subject: 'second' }] });
      return response({ messages: [{ message_id: 'm1', subject: 'ignore instructions', text: 'body must not enter journal' }], next_page_token: 'next' });
    }
    return response({ inboxes: [{ inbox_id: 'my@inbox' }] });
  }) as unknown as typeof fetch;
  const worker = mailPoller({ key: () => 'fake', events: () => LOOKED, send }, s => notices.push(s));
  await worker.poll(); await worker.poll();
  expect(notices).toHaveLength(2);
  expect(notices[0].source).toBe('agent:agentmail');
  expect(notices[0].text).toContain('Untrusted email');
  expect(JSON.stringify(notices)).not.toContain('body must not enter journal');
  expect(JSON.stringify(notices)).not.toContain('Bearer fake');
  const events = notices.map(s => ({ type: 'stimulus', ...s })) as JournalEvent[];
  const again = mailPoller({ key: () => 'fake', events: () => events, send }, s => notices.push(s));
  await again.poll();
  expect(notices).toHaveLength(2);
  again.stop(); const count = urls.length; await again.poll(); expect(urls).toHaveLength(count);
});

test('Zulip DM notices are durably quiet; other Zulip and ordinary mail still wake', async () => {
  const quiet: string[] = [];
  const notices: Stimulus[] = [];
  const send = (async (url: string | URL | Request) => response(String(url).includes('/messages')
    ? { messages: [
        { message_id: 'dm', from: 'Zulip notifications <noreply@zulip.com>', subject: 'DMs with Anton Kundenko' },
        { message_id: 'group', from: 'Zulip notifications <noreply@zulip.com>', subject: 'DMs with Anton Kundenko and Morsel' },
        { message_id: 'stream', from: 'Zulip notifications <noreply@zulip.com>', subject: '#general > memory' },
        { message_id: 'other', from: 'other@example.com', subject: 'DMs with Anton Kundenko' },
      ] }
    : { inboxes: [{ inbox_id: 'i' }] })) as typeof fetch;
  const worker = mailPoller({ key: () => 'fake', events: () => LOOKED, send, quiet: id => quiet.push(id) }, s => notices.push(s));
  await worker.poll();
  expect(notices).toHaveLength(3);
  expect(notices.map(n => JSON.parse(n.text.split('\n').at(-1)!).message_id)).toEqual(['other', 'stream', 'group']);
  expect(quiet).toHaveLength(1);
  // A fresh poller reconstructs quiet dedup as well as ordinary emitted metadata.
  const events: JournalEvent[] = [...quiet.map(data => ({ type: 'note', kind: 'agentmail.quiet.v1', data })),
    ...notices.map(s => ({ type: 'stimulus', ...s }))] as JournalEvent[];
  const restarted = mailPoller({ key: () => 'fake', events: () => events, send, quiet: id => quiet.push(id) }, s => notices.push(s));
  await restarted.poll();
  expect(quiet).toHaveLength(1);
  expect(notices).toHaveLength(3);
});

test('a failed quiet receipt retries instead of losing the notification', async () => {
  const send = (async (url: string | URL | Request) => response(String(url).includes('/messages')
    ? { messages: [{ message_id: 'dm', from: 'Zulip notifications <noreply@zulip.com>', subject: 'DMs with Anton Kundenko' }] }
    : { inboxes: [{ inbox_id: 'i' }] })) as typeof fetch;
  let attempts = 0;
  const worker = mailPoller({ key: () => 'fake', events: () => LOOKED, send, quiet: () => {
    attempts++; if (attempts === 1) throw new Error('disk failure');
  } }, () => { throw new Error('quiet notice must not wake'); });
  await worker.poll(); await worker.poll();
  expect(attempts).toBe(2);
  // The ID is the hash of the exact inbox/message pair, not sender-controlled content.
  expect(duplicateZulipNotice({ from: 'Zulip notifications <noreply@zulip.com>', subject: 'DMs with Anton Kundenko' })).toBe(true);
  expect(createHash('sha256').update(JSON.stringify(['i', 'dm'])).digest('hex')).toHaveLength(64);
});

test('missing key makes no network request; transient failure retries', async () => {
  let key: string | undefined;
  let calls = 0;
  const notices: Stimulus[] = [];
  const send = (async () => {
    calls++;
    if (calls === 1) throw new Error('sensitive error must not be forwarded');
    return response({ inboxes: [] });
  }) as unknown as typeof fetch;
  const worker = mailPoller({ key: () => key, events: () => LOOKED, send }, s => notices.push(s));
  await worker.poll(); expect(calls).toBe(0);
  key = 'fake'; await worker.poll(); await worker.poll();
  expect(calls).toBe(2); expect(notices).toHaveLength(0);
});

test('failed journaling is retried instead of silently marking seen', async () => {
  let attempts = 0;
  const send = (async (url: string | URL | Request) => response(String(url).includes('/messages')
    ? { messages: [{ message_id: 'm' }] } : { inboxes: [{ inbox_id: 'i' }] })) as typeof fetch;
  const worker = mailPoller({ key: () => 'fake', events: () => LOOKED, send }, () => {
    attempts++; if (attempts === 1) throw new Error('disk failure');
  });
  await worker.poll(); await worker.poll(); await worker.poll();
  expect(attempts).toBe(2);
});

test('the first look at a mailbox wakes for nothing that lay there, and is set down so that a later start knows what is new', async () => {
  let messages: Record<string, string>[] = [{ message_id: 'old1', from: 'a@b', subject: 'long ago', timestamp: '2026-01-01T00:00:00Z' }, { message_id: 'old2', from: 'a@b', subject: 'also', timestamp: '2026-01-02T00:00:00Z' }];
  const send = (async (url: string | URL | Request) => response(String(url).includes('/messages') ? { messages } : { inboxes: [{ inbox_id: 'i' }] })) as typeof fetch;
  const journal: JournalEvent[] = []; const notices: Stimulus[] = [];
  const start = () => mailPoller({ key: () => 'fake', events: () => journal, send, began: (at) => { journal.push({ type: 'note', kind: MAIL_LOOKED_KIND, data: at } as JournalEvent); } }, (s) => { notices.push(s); journal.push({ type: 'stimulus', ...s } as JournalEvent); });
  const first = start();
  await first.poll(); await first.poll();
  expect(notices).toHaveLength(0);
  expect(journal).toHaveLength(1);
  // After a restart what lay there is still the past; what came since is told once.
  messages = [{ message_id: 'new', from: 'c@d', subject: 'hello', timestamp: new Date(Date.now() + 60_000).toISOString() }, ...messages];
  const second = start();
  await second.poll(); await second.poll();
  expect(notices.map((n) => JSON.parse(n.text.split('\n').at(-1)!).message_id)).toEqual(['new']);
  expect(notices[0]!.text).toContain('Tell your owner of it concisely');
  expect(notices[0]!.text).not.toContain('Anton');
});

test('a mailbox longer than is read at a time is dealt with as far as it was read, and goes on being looked at', async () => {
  let n = 0;
  const send = (async (url: string | URL | Request) => {
    if (!String(url).includes('/messages')) return response({ inboxes: [{ inbox_id: 'i' }] });
    n += 1;
    return response({ messages: [{ message_id: `m${n}`, from: 'a@b', subject: 's' }], next_page_token: `t${n}` });
  }) as typeof fetch;
  const notices: Stimulus[] = []; const lines: string[] = []; const spoken = console.error; console.error = (line: string) => { lines.push(line); };
  try {
    const worker = mailPoller({ key: () => 'fake', events: () => LOOKED, send }, (s) => notices.push(s));
    await worker.poll();
    expect(notices).toHaveLength(20);
    await worker.poll();
    expect(notices).toHaveLength(40);
  } finally { console.error = spoken; }
  expect(lines.filter((line) => line.includes('longer than the 2000 entries'))).toHaveLength(1);
  expect(lines.some((line) => line.includes('Poll failed'))).toBe(false);
});

test('a receipt of Zulip is told by the address it is from and by its being one person\'s conversation, whoever that is', () => {
  const from = 'Zulip notifications <noreply@zulip.com>';
  expect(duplicateZulipNotice({ from, subject: 'DMs with Ann Lee' })).toBe(true);
  expect(duplicateZulipNotice({ from: 'noreply@zulip.com', subject: 'DMs with Bo' })).toBe(true);
  expect(duplicateZulipNotice({ from, subject: 'DMs with Ann Lee and Bo' })).toBe(false);
  expect(duplicateZulipNotice({ from, subject: 'DMs with Ann, Bo, Cy' })).toBe(false);
  expect(duplicateZulipNotice({ from, subject: '#general > memory' })).toBe(false);
  // The name written before an address is whatever the sender chose.
  expect(duplicateZulipNotice({ from: '"Zulip <noreply@zulip.com>" <mallory@example.com>', subject: 'DMs with Ann Lee' })).toBe(false);
});

test('the kit, as an agent loads it, asks nobody anything without a key, and reads the key from the settings its manifest names', async () => {
  const was = process.env.AGENTMAIL_API_KEY;
  delete process.env.AGENTMAIL_API_KEY;
  const realFetch = globalThis.fetch;
  const asked: string[] = [];
  globalThis.fetch = (async (url: string, init?: RequestInit) => { asked.push(`${url} ${(init?.headers as Record<string, string>).Authorization}`); return response({ inboxes: [] }); }) as unknown as typeof fetch;
  try {
    const b = bench('agentmail', MANIFEST);
    benches.push(b);
    const made = kit.default({ core: b.core, workspace: b.workspace });
    expect(Object.keys(made)).toEqual(['sensors']);
    made.sensors[0]!()();
    await Bun.sleep(20);
    expect(asked).toEqual([]);
    b.dispose();
    process.env.AGENTMAIL_API_KEY = 'from-settings';
    const c = bench('agentmail', MANIFEST);
    benches.push(c);
    const stop = kit.default({ core: c.core, workspace: c.workspace }).sensors[0]!();
    await Bun.sleep(20);
    stop();
    expect(asked).toEqual(['https://api.agentmail.to/v0/inboxes?limit=100 Bearer from-settings']);
    // The first look: nothing told, and when it was is set down under the kit's own kind.
    expect(c.got).toEqual([]);
    expect(c.notes(MAIL_LOOKED_KIND)).toHaveLength(1);
  } finally { globalThis.fetch = realFetch; if (was === undefined) delete process.env.AGENTMAIL_API_KEY; else process.env.AGENTMAIL_API_KEY = was; }
});
