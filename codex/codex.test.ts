import { expect, test } from 'bun:test';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach } from 'bun:test';
import { rmSync } from 'node:fs';
import * as kit from './index';
import type { TurnSpec } from './index';

// The kit over the body's real core, from a checkout of the species (TENERAL_DIR, or ../teneral
// beside this repository): the body runs the stand-in for the program and keeps the worker's journal.

const TENERAL = process.env.TENERAL_DIR ?? join(import.meta.dir, '..', '..', 'teneral');
const { bench } = await import(join(TENERAL, 'test', 'body', 'kit-bench.ts'));
const { appendEvent, readEvents } = await import(join(TENERAL, 'brain', 'journal.ts'));
const MANIFEST = JSON.parse(readFileSync(join(import.meta.dir, 'kit.json'), 'utf8'));
type Outcome = ReturnType<TurnSpec['why']> & string;
const benches: { dispose: () => void; dir: string }[] = [];
/** Where a test staged a worker: taken away when it is done. */
const roots: string[] = [];
afterEach(() => {
  for (const b of benches.splice(0)) { b.dispose(); rmSync(b.dir, { recursive: true, force: true }); }
  for (const root of roots.splice(0)) rmSync(root, { recursive: true, force: true });
});
/** The kind as a test makes it: brought to a core of its own, and what the body would hold of it. */
function codexDriver(o: any) {
  const b = bench('codex', MANIFEST);
  benches.push(b);
  kit.codexWorker(b.core, o);
  return b.workers[0].driver;
}

// A stand-in for the program: it says what it was started with, does in its directory what the mode asks, and
// prints what Codex 0.171.0 printed for the same on a real run (the session's id apart).
const STANDIN = `
import { writeFileSync } from 'node:fs';
const mode = process.env.STANDIN_MODE;
writeFileSync(process.env.STANDIN_SAW, JSON.stringify({ argv: process.argv.slice(2), home: process.env.CODEX_HOME ?? null, key: process.env.TENERAL_API_KEY ?? null, token: process.env.GH_TOKEN ?? null, cwd: process.cwd() }));
const say = (o) => console.log(JSON.stringify(o));
say({ type: 'thread.started', thread_id: '01a22d23-4c77-7691-93bc-2a7f902fdde8' });
if (mode === 'failed' || mode === 'limit') {
  const message = mode === 'limit' ? "You've hit your usage limit. Try again later." : "The 'no-such-model' model is not supported when using Codex with a ChatGPT account.";
  say({ type: 'item.completed', item: { id: 'item_0', type: 'error', message: 'Model metadata not found. Defaulting to fallback metadata.' } });
  say({ type: 'turn.started' });
  say({ type: 'error', message });
  say({ type: 'turn.failed', error: { message } });
  process.exit(1);
}
say({ type: 'turn.started' });
say({ type: 'item.completed', item: { id: 'item_0', type: 'agent_message', text: 'I will read a.txt and then create b.txt.' } });
if (mode === 'hang') await new Promise(() => {});
console.log('this line is no JSON at all');
console.log('{"type":"item.completed","item":{"id":"half');
say({ type: 'item.started', item: { id: 'item_1', type: 'command_execution', command: "/bin/bash -lc 'cat a.txt'", aggregated_output: '', exit_code: null, status: 'in_progress' } });
say({ type: 'item.completed', item: { id: 'item_1', type: 'command_execution', command: "/bin/bash -lc 'cat a.txt'", aggregated_output: 'hello\\n', exit_code: 0, status: 'completed' } });
writeFileSync('b.txt', 'done\\n');
say({ type: 'item.completed', item: { id: 'item_3', type: 'agent_message', text: 'Read a.txt and created b.txt.' } });
if (mode === 'broken') process.exit(0);
say({ type: 'turn.completed', usage: { input_tokens: 35135, cached_input_tokens: 24576, cache_write_input_tokens: 0, output_tokens: 90, reasoning_output_tokens: 0 } });
if (mode === 'exit1') process.exit(1);
`;

function stage(mode: string, o: { signedIn?: boolean; idleMs?: number; now?: () => number } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'teneral-codex-'));
  roots.push(root);
  const work = join(root, 'work');
  mkdirSync(work);
  writeFileSync(join(work, 'a.txt'), 'hello\n');
  writeFileSync(join(root, 'standin.ts'), STANDIN);
  const home = join(root, 'profile');
  if (o.signedIn !== false) { mkdirSync(home); writeFileSync(join(home, 'auth.json'), '{}'); }
  const journal = join(root, 'journal.jsonl');
  appendEvent(journal, 'g1', { type: 'stimulus', source: 'terminal', text: 'Create b.txt.' });
  const saw = join(root, 'saw.json');
  const driver = codexDriver({
    gen: 'g1', program: [process.execPath, join(root, 'standin.ts')], home, idleMs: o.idleMs, now: o.now,
    env: { PATH: process.env.PATH, HOME: root, STANDIN_MODE: mode, STANDIN_SAW: saw, TENERAL_API_KEY: 'the-agents-key', GH_TOKEN: 'the-agents-token' },
  });
  const stop = new AbortController();
  let why: Outcome | null = null;
  const spec = (session?: string): TurnSpec => ({
    name: 'w', dir: root, journal, work, signal: stop.signal, why: () => why, end: (reason) => { why = reason; stop.abort(); },
    spent: { input: 0, output: 0, cached: 0, requests: 0 }, ...(session === undefined ? {} : { session }),
  });
  return { root, work, home, journal, driver, spec, saw: () => JSON.parse(readFileSync(saw, 'utf8')) as { argv: string[]; home: string | null; key: string | null; token: string | null; cwd: string }, stop: (reason: Outcome) => { why = reason; stop.abort(); } };
}

test('a turn of Codex: its program is run in the worker\'s copy with every permission and none of the agent\'s secrets, and what it did is the worker\'s journal', async () => {
  const s = stage('ok');
  expect(s.driver.ready()).toEqual({ ok: true });
  const turn = s.spec();
  const ended = await s.driver.turn(turn);
  expect(ended).toEqual({ outcome: 'returned', report: 'Read a.txt and created b.txt.', session: '01a22d23-4c77-7691-93bc-2a7f902fdde8' });
  expect(turn.spent).toEqual({ input: 35135, output: 90, cached: 24576, requests: 1 });
  const saw = s.saw();
  expect(saw.argv).toEqual(['exec', '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', '--', 'Create b.txt.']);
  expect(saw.cwd).toBe(s.work);
  expect(saw.home).toBe(s.home);
  expect([saw.key, saw.token]).toEqual([null, null]);
  expect(readFileSync(join(s.work, 'b.txt'), 'utf8')).toBe('done\n');
  // What it said and what it ran, as a subagent's are set down; a line that was no JSON, or half of one, is passed over.
  const events = readEvents(s.journal);
  expect(events.flatMap((e) => (e.type === 'assistant' ? [e.text] : []))).toEqual(['I will read a.txt and then create b.txt.', 'Read a.txt and created b.txt.']);
  expect(events.flatMap((e) => (e.type === 'tool.intent' ? [[e.name, e.args]] : []))).toEqual([['bash', { command: "/bin/bash -lc 'cat a.txt'" }]]);
  expect(events.flatMap((e) => (e.type === 'tool.result' ? [[e.ok, e.output]] : []))).toEqual([[true, 'hello\n']]);
});

test('the next turn goes on with the same session by its id, at the tier it is given, and is told only what was said since', async () => {
  const s = stage('ok');
  await s.driver.turn(s.spec());
  appendEvent(s.journal, 'g1', { type: 'stimulus', source: 'terminal', text: '--- follow-up --- Now say what b.txt holds.' });
  await s.driver.turn({ ...s.spec('01a22d23-4c77-7691-93bc-2a7f902fdde8'), model: 'a-model', effort: 'low' });
  expect(s.saw().argv).toEqual(['exec', 'resume', '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox', '-m', 'a-model', '-c', 'model_reasoning_effort="low"', '01a22d23-4c77-7691-93bc-2a7f902fdde8', '--', '--- follow-up --- Now say what b.txt holds.']);
});

test('a turn that failed says what Codex said, and a limit of the plan is told apart and holds the driver back', async () => {
  const failed = stage('failed');
  const f = await failed.driver.turn(failed.spec());
  expect(f.outcome).toBe('failed');
  expect(f.report).toContain("Codex said: The 'no-such-model' model is not supported");
  expect(f.session).toBe('01a22d23-4c77-7691-93bc-2a7f902fdde8');

  let at = Date.parse('2026-11-30T10:00:00Z');
  const held = stage('limit', { now: () => at });
  expect((await held.driver.turn(held.spec())).outcome).toBe('limit');
  expect(held.driver.ready()).toEqual({ ok: false, why: 'Codex was held by a limit of its plan; try again after 10:30 UTC' });
  at += 31 * 60_000;
  expect(held.driver.ready()).toEqual({ ok: true });
});

test('what broke off before it said it had ended is no answer, and neither is a stream that ended well from a program that did not', async () => {
  const broken = stage('broken');
  expect(await broken.driver.turn(broken.spec())).toMatchObject({ outcome: 'interrupted', report: 'Read a.txt and created b.txt.' });
  const exit1 = stage('exit1');
  const ended = await exit1.driver.turn(exit1.spec());
  expect(ended.outcome).toBe('failed');
  expect(ended.report).toContain('Codex ended with status 1');
});

test('a worker that is stopped ends for the keeper\'s reason, and one that prints nothing is taken for hung', async () => {
  const s = stage('hang');
  const running = s.driver.turn(s.spec());
  await Bun.sleep(300);
  s.stop('stopped');
  expect(await running).toMatchObject({ outcome: 'stopped', report: 'I will read a.txt and then create b.txt.', session: '01a22d23-4c77-7691-93bc-2a7f902fdde8' });

  const hung = stage('hang', { idleMs: 300 });
  const ended = await hung.driver.turn(hung.spec());
  expect(ended.outcome).toBe('failed');
  expect(ended.report).toContain('taken for hung');
});

test('Codex is ready only when its program is there and the owner signed it in; a reader is not its kind', async () => {
  const out = stage('ok', { signedIn: false });
  expect(out.driver.ready()).toEqual({ ok: false, why: 'Codex is not signed in: your owner signs it in with ./one setup codex' });
  const none = codexDriver({ gen: 'g1', program: ['/nowhere/codex'], home: out.home });
  expect(none.ready()).toEqual({ ok: false, why: 'Codex is not installed: its program comes with the kit `codex`. Take it (`kit` with `take`, name `codex`) and start the worker again' });
  const s = stage('ok');
  expect(await s.driver.turn({ ...s.spec(), work: null })).toMatchObject({ outcome: 'failed' });
});

test('a handoff header is prompt text on initial dispatch and retry without a session', async () => {
  const s = stage('ok');
  const text = '--- handoff ---\nContinue the draft.';
  writeFileSync(s.journal, '');
  appendEvent(s.journal, 'g1', { type: 'stimulus', source: 'terminal', text });
  await s.driver.turn(s.spec());
  expect(s.saw().argv.slice(-2)).toEqual(['--', text]);
  appendEvent(s.journal, 'g1', { type: 'stimulus', source: 'terminal', text: 'Continue.' });
  await s.driver.turn(s.spec());
  expect(s.saw().argv.slice(-2)).toEqual(['--', `${text}\n\nContinue.`]);
});
