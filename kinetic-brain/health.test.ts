import { afterEach, expect, test } from 'bun:test';
import { appendFileSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fold, healthOf, reasonOf, watchJournal, type Health } from './health';
import { fakeHub } from './fake-hub';
import { kinetic } from './index';
import { readFileSync } from 'node:fs';

const TENERAL = process.env.TENERAL_DIR ?? join(import.meta.dir, '..', '..', 'teneral');
const { bench } = await import(join(TENERAL, 'test', 'body', 'kit-bench.ts'));
const MANIFEST = JSON.parse(readFileSync(join(import.meta.dir, 'kit.json'), 'utf8'));

const dirs: string[] = [];
afterEach(() => { for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true }); });
async function until(f: () => boolean, ms = 3000) { const end = Date.now() + ms; while (!f()) { if (Date.now() > end) throw new Error('waited in vain'); await Bun.sleep(5); } }
const failed = (message: string, retryAt: string | null, kind = 'passing', ts = '2026-12-18T10:00:00.000Z') =>
  ({ type: 'note', kind: 'turn.failed', data: { kind, failures: 1, message, retryAt }, ts });
const answered = (ts = '2026-12-18T10:10:00.000Z') => ({ type: 'assistant', text: '', toolCalls: [], usage: { input: 10, output: 2 }, ts });

test('why the model fails, in a few words, from what the provider said', () => {
  expect(reasonOf('provider answered 429: You have hit your usage limit')).toBe('a usage or rate limit of its model');
  expect(reasonOf('provider answered 401: invalid api key')).toBe('its provider refuses its key or account');
  expect(reasonOf('provider answered 529: overloaded_error')).toBe('its model\'s provider is failing');
  expect(reasonOf('fetch failed: ECONNRESET')).toBe('its model\'s provider cannot be reached');
  expect(reasonOf('TypeError: x is undefined', 'own')).toBe('an error in its own code');
  expect(reasonOf('provider answered 400: bad field', 'refused')).toBe('its provider refuses the request');
});

test('the journal\'s records fold into the health: a failure with its next try, kept from when it began; an answer is ok again', () => {
  const now = Date.parse('2026-12-18T10:00:30.000Z');
  expect(healthOf({ type: 'note', kind: 'memory.v1' })).toBeNull();
  expect(healthOf({ type: 'assistant', text: '', toolCalls: [] })).toBeNull();
  let h: Health | null = fold(null, failed('provider answered 429: usage limit', '2026-12-18T10:05:00.000Z'), now);
  expect(h).toEqual({ state: 'unavailable', reason: 'a usage or rate limit of its model', retry_at: Date.parse('2026-12-18T10:05:00.000Z'), since: Date.parse('2026-12-18T10:00:00.000Z') });
  h = fold(h, failed('provider answered 429: usage limit', '2026-12-18T10:20:00.000Z', 'passing', '2026-12-18T10:05:01.000Z'), now);
  expect(h).toMatchObject({ retry_at: Date.parse('2026-12-18T10:20:00.000Z'), since: Date.parse('2026-12-18T10:00:00.000Z') });
  h = fold(h, answered(), now);
  expect(h).toEqual({ state: 'ok', since: Date.parse('2026-12-18T10:10:00.000Z') });
  // The body gave up on a request the provider refuses: said as its reply.
  h = fold(h, { type: 'assistant', text: '[not from the model] The provider refused the request 5 times in a row with status 403: no\nOwner, please look', toolCalls: [], ts: '2026-12-18T11:00:00.000Z' }, now);
  expect(h).toMatchObject({ state: 'unavailable', reason: 'its provider refuses its key or account', retry_at: null });
});

test('the kit reads what the journal gains and tells the hub (lead.status), again after a reconnect', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'kb-health-')); dirs.push(dir);
  const journal = join(dir, 'journal.jsonl');
  writeFileSync(journal, JSON.stringify(answered()) + '\n');
  // Read alone first: the health at the start is what the last records say.
  const seen: Health[] = [];
  const stop = watchJournal(journal, (h) => seen.push(h), { everyMs: 10 })();
  expect(seen).toEqual([{ state: 'ok', since: Date.parse('2026-12-18T10:10:00.000Z') }]);
  appendFileSync(journal, JSON.stringify(failed('provider answered 429: limit', null, 'passing', '2026-12-18T10:11:00.000Z')) + '\n');
  await until(() => seen.length === 2);
  expect(seen[1]).toMatchObject({ state: 'unavailable', reason: 'a usage or rate limit of its model' });
  stop();

  const TOKEN = 'kht_' + 'h'.repeat(43);
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' } });
  try {
    const b = bench('kinetic-brain', MANIFEST, { settings: { hub: 'https://hub.test', token: TOKEN } });
    dirs.push(b.dir);
    const k = kinetic({ core: b.core, endpoint: hub.origin, journal, healthEveryMs: 10, backoff: { min: 20, max: 100 } });
    const stops = k.sensors.map((s) => s());
    try {
      await until(() => hub.statuses.length === 1);
      expect(hub.statuses[0]).toMatchObject({ state: 'unavailable', reason: 'a usage or rate limit of its model', since: Date.parse('2026-12-18T10:11:00.000Z') });
      // Only the category and the times leave the body: never what the provider said.
      expect(Object.keys(hub.statuses[0]!).sort()).toEqual(['reason', 'since', 'state']);
      expect(JSON.stringify(hub.statuses)).not.toContain('429');
      appendFileSync(journal, JSON.stringify(answered('2026-12-18T10:30:00.000Z')) + '\n');
      await until(() => hub.statuses.length === 2);
      expect(hub.statuses[1]).toEqual({ state: 'ok', since: Date.parse('2026-12-18T10:30:00.000Z') });
      hub.drop();
      await until(() => hub.statuses.length === 3);
      expect(hub.statuses[2]).toEqual(hub.statuses[1]!);
    } finally { for (const s of stops) s(); b.dispose(); }
  } finally { hub.stop(); }
});
