import { expect, test } from 'bun:test';
import { GITHUB_SOURCE, type JournalEvent, type Stimulus } from './github';
import { INTAKE, intakePoller, openingDelivery, type IntakeCursor, type Opening } from './intake';

const repository = 'org/repo';
const base = `https://api.github.com/repos/${repository}/issues`;
const old = '2026-01-01T00:00:00Z';
const created = '2026-01-02T00:00:00Z';
const row = (number: number, created_at = created) => ({
  number, created_at, repository_url: base.slice(0, -'/issues'.length), title: `Thread ${number}`,
  user: { login: 'contributor' }, body: 'Public context', state: 'closed',
  ...(number % 2 ? { pull_request: {} } : {}),
});
const opening: Opening = { repository, number: 2, kind: 'issue', created, author: 'contributor', title: 'Thread 2', body: 'Please help @agent' };
const mention = (body: string) => ({ type: 'verified-mention' as const, body });
const firstLine = (s: Stimulus) => s.text.split('\n')[0];
const payload = (s: Stimulus) => JSON.parse(s.text.split('\n')[2]);

function fixture(kinds = new Set(['issue', 'pr'])) {
  const events: JournalEvent[] = [];
  const told: Stimulus[] = [];
  const checkpoints: IntakeCursor[] = [];
  const requests: string[] = [];
  const emit = (s: Stimulus) => { told.push(s); events.push({ type: 'stimulus', ...s }); };
  const checkpoint = (c: IntakeCursor) => {
    checkpoints.push(c);
    events.push({ type: 'note', kind: INTAKE, text: '', data: c });
  };
  const rows = new Map<number, ReturnType<typeof row>>();
  const api = {
    override: (_number: number | null): Response | undefined => undefined,
  };
  const send = (async (input: string, init?: RequestInit) => {
    requests.push(input);
    const url = new URL(input);
    expect(url.origin).toBe('https://api.github.com');
    expect(new Headers(init?.headers).get('authorization')).toBeNull();
    if (url.pathname === new URL(base).pathname) {
      expect(url.searchParams.get('state')).toBe('all');
      expect(url.searchParams.has('page')).toBe(false);
      return api.override(null) ?? Response.json([...rows.values()].sort((a, b) =>
        b.created_at.localeCompare(a.created_at) || b.number - a.number
      ).slice(0, Number(url.searchParams.get('per_page'))));
    }
    const number = Number(url.pathname.split('/').pop());
    expect(input).toBe(`${base}/${number}`);
    expect(init?.redirect).toBe('manual');
    return api.override(number) ?? (rows.has(number) ? Response.json(rows.get(number)) : new Response(null, { status: 404 }));
  }) as typeof fetch;
  const start = () => intakePoller('ORG/REPO', kinds, events, checkpoint, emit, send);
  return { api, rows, events, told, requests, checkpoints, checkpoint, emit, send, start };
}

test('quiet baseline and bounded catch-up survive removals, transfers and a restart', async () => {
  const f = fixture();
  f.rows.set(1, row(1, old));
  let worker = f.start();
  await worker.poll();
  expect(f.told).toEqual([]);
  expect(f.checkpoints.at(-1)?.scanned).toBe(1);

  for (let n = 2; n <= 82; n++) f.rows.set(n, row(n));
  f.api.override = number => {
    if (number === 2) {
      // Removing an item from the sampled first page shifts every later offset.
      f.rows.delete(82);
      f.rows.delete(30);
      return new Response(null, { status: 301, headers: { Location: 'https://api.github.com/repos/other/repo/issues/900' } });
    }
  };
  const before = f.requests.length;
  await worker.poll();
  expect(f.requests.length - before).toBeLessThanOrEqual(18);
  expect(f.checkpoints.at(-1)).toMatchObject({ scanned: 17, through: 82 });
  worker = f.start();
  for (let i = 0; i < 6; i++) await worker.poll();

  const numbers = f.told.map(s => Number(firstLine(s).split('#')[1]));
  expect(numbers).toEqual(Array.from({ length: 79 }, (_, i) => i + 3).filter(n => n !== 30));
  expect(f.checkpoints.at(-1)).toMatchObject({ scanned: 82, through: 82 });
  const pr = f.told[0];
  expect(pr.about).toBeUndefined();
  expect(payload(pr)).toEqual({
    url: 'https://github.com/org/repo/pull/3', title: 'Thread 3', author: 'contributor', created, body: 'Public context',
  });
});

test('failures leave the scan pending, including rate responses and loss of public access during a hole check', async () => {
  const f = fixture(new Set(['issue']));
  f.rows.set(1, row(1, old));
  const worker = f.start();
  await worker.poll();
  for (let n = 2; n <= 80; n++) f.rows.set(n, row(n));
  const failures: [number, HeadersInit][] = [
    [503, {}], [403, {}], [429, {}], [404, { 'Retry-After': '60' }], [404, { 'X-RateLimit-Remaining': '0' }],
  ];
  for (const [status, headers] of failures) {
    f.api.override = number => number === 3 ? new Response(null, { status, headers }) : undefined;
    await worker.poll();
    expect(f.checkpoints).toHaveLength(1);
    expect(f.told).toHaveLength(0);
  }
  let publicReads = 0;
  f.api.override = number => {
    if (number === 3 || (number === null && ++publicReads === 2)) return new Response(null, { status: 404 });
  };
  await worker.poll();
  expect(f.checkpoints).toHaveLength(1);
  expect(f.told).toHaveLength(0);

  f.api.override = () => undefined;
  await worker.poll();
  expect(f.checkpoints.at(-1)?.scanned).toBe(17);
  expect(f.told.map(s => Number(firstLine(s).split('#')[1]))).toEqual([2, 4, 6, 8, 10, 12, 14, 16]);
  f.rows.get(4)!.title = 'Title changed';
  await f.start().poll();
  expect(f.told.filter(s => firstLine(s).endsWith('#4'))).toHaveLength(1);
});

test('legacy timestamp checkpoints keep their boundary through the bounded migration', async () => {
  const f = fixture();
  f.events.push({ type: 'note', kind: INTAKE, text: '', data: { repository, created, numbers: [19] } });
  for (let n = 1; n <= 21; n++) f.rows.set(n, row(n, n === 2 || n >= 19 ? created : old));
  await f.start().poll();
  expect(f.checkpoints.at(-1)?.legacy).toEqual({ created, numbers: [19] });
  await f.start().poll();
  expect(f.told.map(firstLine)).toEqual([2, 20, 21].map(n => `GitHub maintainer intake org/repo#${n}`));
  expect(f.checkpoints.at(-1)?.legacy).toBeUndefined();
});

test('opening and verified opening mention share a synchronous receipt in either order and after restart', async () => {
  for (const mentionFirst of [true, false]) {
    const f = fixture();
    f.rows.set(1, row(1, old));
    let deliver = openingDelivery(f.events, f.emit);
    const worker = intakePoller(repository, new Set(['issue']), f.events, f.checkpoint, f.emit, f.send, deliver);
    await worker.poll();
    f.rows.set(2, { ...row(2), body: opening.body! });
    if (mentionFirst) expect(deliver({ ...opening, repository: 'ORG/REPO' }, mention(opening.body!))).toBe(true);
    await worker.poll();
    deliver = openingDelivery(f.events, f.emit);
    expect(deliver(opening, mention(opening.body!))).toBe(false);
    expect(deliver(opening)).toBe(false);
    expect(f.told.map(firstLine)).toEqual(['GitHub maintainer intake org/repo#2']);
    expect(deliver({ ...opening, repository: 'other/repo' })).toBe(true);
  }
});

test('an older or truncated receipt allows the verified request text to be delivered under the same key', () => {
  const body = 'Context '.repeat(800) + '\n@agent please inspect the reproducer';
  const key = 'GitHub maintainer intake org/repo#2';
  for (const legacy of [true, false]) {
    const f = fixture();
    if (legacy) f.emit({ source: GITHUB_SOURCE, text: `${key}\nNew issue opened.\n{"title":"Thread 2"}` });
    else openingDelivery(f.events, f.emit)({ ...opening, body });
    const deliver = openingDelivery(f.events, f.emit);
    expect(deliver(opening)).toBe(false);
    expect(deliver(opening, mention(body))).toBe(true);
    expect(payload(f.told[1]).body).toBe(body);
    expect(f.told.map(firstLine)).toEqual([key, key]);
    expect(openingDelivery(f.events, f.emit)(opening, mention(body))).toBe(false);
  }
});

test('receipts survive an opening append followed by failed checkpoint and failed emits can retry', async () => {
  const f = fixture();
  f.rows.set(1, row(1, old));
  await f.start().poll();
  f.rows.set(2, row(2));
  await f.start().poll();
  f.events.pop(); // Crash before persisting the latest scan checkpoint.
  await f.start().poll();
  expect(f.told.map(firstLine)).toEqual(['GitHub maintainer intake org/repo#2']);

  let fail = true;
  const deliver = openingDelivery([], s => {
    if (fail) throw new Error('append failed');
    f.emit(s);
  });
  expect(() => deliver(opening)).toThrow('append failed');
  fail = false;
  expect(deliver(opening)).toBe(true);
  expect(deliver(opening)).toBe(false);
});
