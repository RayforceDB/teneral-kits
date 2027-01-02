import { expect, test } from 'bun:test';
import { createHash } from 'node:crypto';
import { advisor, READS } from './index';
import { readReport, render, ReportContinuationMalformed, ReportContinuationRejected, ReportPageInvalid, ReportPointerMissing, type ReportOptions } from './report';

// Synthetic only: a fake hub that pages task_get as src/hub/mcp.ts (taskReport) and context.ts (reportSlice) do.
const PAGE = 3072, CAP = 20_000;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');
type Task = { state: string; attempts: number; output: string | null };

function hub(tasks: Record<string, Task>) {
  const calls: Record<string, unknown>[] = [], h = { calls, status: 200, deny: null as null | { rpc?: boolean; text: string }, before: null as null | ((n: number) => void), fetch: null as unknown as typeof fetch };
  const refuse = (text: string) => new Response(JSON.stringify({ result: { content: [{ type: 'text', text }], isError: true } }));
  h.fetch = (async (_url: string, init: RequestInit) => {
    const { params } = JSON.parse(String(init.body)), a = params.arguments;
    expect(params.name).toBe('task_get');
    calls.push(a);
    h.before?.(calls.length);
    if (h.deny) return h.deny.rpc ? new Response(JSON.stringify({ error: { code: -32601, message: h.deny.text } })) : refuse(h.deny.text);
    if (h.status !== 200) return new Response('{}', { status: h.status });
    const t = tasks[a.id];
    if (!t) return refuse('No such task');
    if (t.state !== 'done' || t.output == null) return refuse('No completed report for this task');
    const p = { task: String(a.id), attempt: t.attempts, sha256: sha(t.output) };
    if (a.report_from !== 0 || a.report_attempt !== undefined || a.report_sha256 !== undefined)
      if (a.report_attempt !== p.attempt || a.report_sha256 !== p.sha256) return refuse('Give report_attempt and report_sha256 from the first page; if the report changed, start again at report_from:0');
    const all = Buffer.from(t.output), from = a.report_from;
    if (!Number.isSafeInteger(from) || from < 0 || from > all.length || (from < all.length && (all[from]! & 0xc0) === 0x80)) return refuse('from is next of the page before, or 0');
    let to = Math.min(all.length, from + PAGE);
    while (to < all.length && (all[to]! & 0xc0) === 0x80) to--;
    const page = { ...p, bytes: all.length, from, next: to < all.length ? to : null, text: all.subarray(from, to).toString('utf8') };
    return new Response(JSON.stringify({ result: { content: [{ type: 'text', text: JSON.stringify(page) }] } }));
  }) as unknown as typeof fetch;
  return h;
}
const core = { setting: (n: string) => ({ hub: 'https://hub.example.org', token: 'kht_advisor-token-for-the-test-0123456789' } as Record<string, string>)[n], line: () => ({ emit() {}, delivered: () => [] }), say() {} };
const tool = (h: ReturnType<typeof hub>) => {
  const t = advisor({ core, fetch: h.fetch }).tools.find((x) => x.spec.name === 'kinetic_advisor_report')!;
  return async (args: Record<string, unknown>) => { const s = await t.run(args); expect(s.length).toBeLessThanOrEqual(CAP); return JSON.parse(s); };
};
// The first boundary falls inside a four-byte character; whitespace at both ends stays.
const big = ' ' + 'x'.repeat(PAGE - 2) + '🚀' + '界é\r\n'.repeat(6000) + 'final line  \n';

test('a long report comes whole and exact over calls of bounded contiguous pages, one attempt and sha256 throughout', async () => {
  const h = hub({ 31: { state: 'done', attempts: 2, output: big } }), read = tool(h);
  let r = await read({ task: '31', pages: 3 }), text = r.text, calls = 0;
  expect(r).toMatchObject({ task: '31', attempt: 2, sha256: sha(big), bytes: Buffer.byteLength(big), from: 0, pages: 3, verified: false });
  expect(h.calls.slice(0, 2).map((c) => c.report_from)).toEqual([0, PAGE - 1]);
  expect(h.calls).toHaveLength(3);
  expect(h.calls[0]).toEqual({ id: '31', report_from: 0 });
  while (r.continue) {
    expect(r.next).toBe(Buffer.byteLength(text));
    expect(r.continue).toEqual({ task: '31', from: r.next, attempt: 2, sha256: sha(big) });
    const before = h.calls.length;
    r = await read({ ...r.continue, pages: 3 });
    expect(h.calls.length - before).toBeLessThanOrEqual(3);
    for (const c of h.calls.slice(before)) expect(c).toMatchObject({ id: '31', report_attempt: 2, report_sha256: sha(big) });
    expect(r.from).toBe(Buffer.byteLength(text));
    text += r.text; calls++;
  }
  expect(r.next).toBeNull();
  expect(text).toBe(big);
  expect(calls).toBeGreaterThan(1);
});

test('a short report is read whole in one call and its sha256 checked; an empty one too', async () => {
  const h = hub({ 4: { state: 'done', attempts: 1, output: 'Done.\n' }, 5: { state: 'done', attempts: 1, output: '' } }), read = tool(h);
  expect(await read({ task: 4 })).toEqual({ task: '4', attempt: 1, sha256: sha('Done.\n'), bytes: 6, from: 0, next: null, pages: 1, text: 'Done.\n', verified: true, continue: null });
  expect(await read({ task: '5' })).toMatchObject({ bytes: 0, next: null, text: '', verified: true, continue: null });
  expect(h.calls).toHaveLength(2);
});

test('a continuation without its pointer, and arguments that are no continuation, are refused before the hub is asked', async () => {
  const h = hub({ 31: { state: 'done', attempts: 2, output: big } }), read = tool(h), s = sha(big);
  for (const a of [{ task: '31', from: 3071 }, { task: '31', from: 3071, attempt: 2 }, { task: '31', from: 3071, sha256: s }, { task: '31', attempt: 2 }])
    await expect(read(a)).rejects.toBeInstanceOf(ReportPointerMissing);
  for (const a of [{ task: 'abc' }, { task: '31', from: -1 }, { task: '31', from: 1.5 }, { task: '31', from: '3071', attempt: 2, sha256: s }, { task: '31', from: 3071, attempt: 2, sha256: 'XYZ' }, { task: '31', from: 3071, attempt: 2, sha256: s.toUpperCase() }, { task: '31', pages: 0 }, { task: '31', pages: 9 }])
    await expect(read(a)).rejects.toBeInstanceOf(ReportContinuationMalformed);
  expect(h.calls).toEqual([]);
});

test('a continuation the hub rejects is said as such, and no revision is joined with another', async () => {
  const t = { state: 'done', attempts: 2, output: big }, h = hub({ 31: t }), read = tool(h);
  const first = await read({ task: '31', pages: 1 });
  // Not a UTF-8 boundary: inside the rocket. An earlier boundary the hub reads again: which offset is the caller's, next.
  const off = await read({ ...first.continue, from: first.next + 1 }).catch((x) => x);
  expect(off).toBeInstanceOf(ReportContinuationRejected);
  expect(off.message).toContain('UTF-8 character boundary');
  expect(await read({ ...first.continue, from: first.next - 1, pages: 1 })).toMatchObject({ from: first.next - 1 });
  // Same attempt, other bytes; then a rerun with byte-identical output.
  t.output = big.replace('final line', 'other line');
  await expect(read(first.continue)).rejects.toBeInstanceOf(ReportContinuationRejected);
  t.output = big; t.attempts = 3;
  const e = await read(first.continue).catch((x) => x);
  expect(e).toBeInstanceOf(ReportContinuationRejected);
  expect(e.message).toContain('start at from 0');
  // Pins at from 0 are checked too.
  await expect(read({ task: '31', from: 0, attempt: 2, sha256: sha(big) })).rejects.toBeInstanceOf(ReportContinuationRejected);
  expect(await read({ task: '31', pages: 1 })).toMatchObject({ attempt: 3, sha256: sha(big) });
  // A first page the hub refuses is its refusal, not a rejected continuation.
  t.state = 'open';
  const open = await read({ task: '31' }).catch((x) => x);
  expect(open).not.toBeInstanceOf(ReportContinuationRejected);
  expect(open.message).toContain('No completed report');
});

test('any other refusal under pins is passed on unchanged, never taken for a changed report or a wrong offset', async () => {
  const t = { state: 'done', attempts: 2, output: big }, h = hub({ 31: t }), read = tool(h);
  const first = await read({ task: '31', pages: 1 });
  for (const deny of [{ text: 'Permission denied: this token may not read task 31' }, { rpc: true, text: 'Method disabled' }, { rpc: true, text: 'from is next of the page before, or 0' }, { text: 'Give report_attempt and report_sha256 from the first page (reworded)' }]) {
    h.deny = deny;
    const e = await read(first.continue).catch((x) => x);
    expect(e).not.toBeInstanceOf(ReportContinuationRejected);
    expect(e.message).toBe(`the hub refused: ${deny.text}`);
  }
  h.deny = null; t.state = 'open';
  const e = await read(first.continue).catch((x) => x);
  expect(e).not.toBeInstanceOf(ReportContinuationRejected);
  expect(e.message).toBe('the hub refused: No completed report for this task');
});

test('a report that changes between the pages of one call gives nothing of either', async () => {
  const t = { state: 'done', attempts: 2, output: big }, h = hub({ 31: t }), read = tool(h);
  h.before = (n) => { if (n === 2) t.output = big.replace('final', 'FINAL'); };
  await expect(read({ task: '31', pages: 4 })).rejects.toBeInstanceOf(ReportContinuationRejected);
  expect(h.calls).toHaveLength(2);
});

test('a hub that is away is a failure to reach it, not a rejected continuation', async () => {
  const h = hub({ 31: { state: 'done', attempts: 2, output: big } }), read = tool(h);
  const first = await read({ task: '31', pages: 1 });
  h.status = 502;
  const e = await read(first.continue).catch((x) => x);
  expect(e).not.toBeInstanceOf(ReportContinuationRejected);
  expect(e.message).toContain('502');
});

test('pages are fewer when escaping would not let them fit the tool\'s output, never cut', async () => {
  const out = '\x01'.repeat(PAGE * 3 + 5), h = hub({ 7: { state: 'done', attempts: 1, output: out } }), read = tool(h);
  let r = await read({ task: '7', pages: 8 }), text = r.text;
  expect(r.pages).toBe(1);
  while (r.continue) { r = await read({ ...r.continue, pages: 8 }); text += r.text; }
  expect(text).toBe(out);
});

// Pages that break the contract, straight from a stub call.
const stub = (...pages: unknown[]): ReportOptions => ({ call: async () => pages.shift(), refusal: () => null, cap: CAP });
const p = (o: Record<string, unknown>) => ({ task: '9', attempt: 1, sha256: sha('abcdef'), bytes: 6, from: 0, next: 3, text: 'abc', ...o });

test('a page that breaks the contract is refused, and nothing of the read is given', async () => {
  const bad = [
    [p({ task: '8' })], [p({ sha256: 'nope' })], [p({ from: 1 })], [p({ next: 0 })], [p({ next: 7 })], [p({ text: 'ab' })], ['not a page'],
    [p({}), p({ from: 3, next: null, text: 'def', attempt: 2 })], [p({}), p({ from: 3, next: null, text: 'def', bytes: 7 })],
    [p({ next: null, text: 'abcdef' , sha256: sha('other!') })],
  ];
  for (const pages of bad) await expect(readReport({ task: 9, pages: 2 }, stub(...pages))).rejects.toBeInstanceOf(ReportPageInvalid);
  expect(await readReport({ task: 9, pages: 2 }, stub(p({}), p({ from: 3, next: null, text: 'def' })))).toMatchObject({ text: 'abcdef', verified: true, pages: 2 });
  // One page bigger than the cap is never shown cut.
  await expect(readReport({ task: 9 }, { ...stub(p({})), cap: 50 })).rejects.toBeInstanceOf(ReportPageInvalid);
  expect(render(await readReport({ task: 9 }, stub(p({ next: null, text: 'abcdef' })))).length).toBeLessThan(CAP);
});

test('the existing tools and reads stay as they were', () => {
  expect(Object.keys(READS)).toHaveLength(12);
  expect(advisor({ core }).tools.map((t) => t.spec.name)).toEqual(['kinetic_advisor_questions', 'kinetic_advisor_read', 'kinetic_advisor_report', 'kinetic_advisor_answer', 'kinetic_advisor_ask_person', 'kinetic_advisor_tell', 'kinetic_advisor_actions', 'kinetic_advisor_do']);
});

test('task_get refusal on page two returns no buffered text, fallback read or retry', async () => {
  const marker = 'synthetic-first-page-only';
  for (const [status, message] of [[200, 'the hub refused: Unknown tool task_get'], [403, 'the hub refused: Unknown tool task_get'], [429, 'the hub answered 429'], [503, 'the hub answered 503']] as const) {
    const h = hub({ '31': { state: 'done', attempts: 2, output: marker + big } });
    const first = h.fetch;
    h.fetch = (async (url: Parameters<typeof fetch>[0], init?: RequestInit) => {
      if (!h.calls.length) return first(url, init);
      const { params } = JSON.parse(String(init!.body));
      expect(params.name).toBe('task_get');
      h.calls.push(params.arguments);
      return Response.json({ error: { code: -32602, message: 'Unknown tool task_get' } }, { status });
    }) as typeof fetch;
    const result = await tool(h)({ task: '31', pages: 2 }).catch((e: Error) => e.message);
    expect(result).toBe(message);
    expect(result).not.toContain(marker);
    expect(h.calls).toHaveLength(2);
    expect(h.calls[1]).toMatchObject({ report_attempt: 2, report_sha256: sha(marker + big) });
  }
});
