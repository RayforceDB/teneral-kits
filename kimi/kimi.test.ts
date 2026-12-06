import { expect, test } from 'bun:test';
import { existsSync, renameSync, rmdirSync, mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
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
/** The kind as a test makes it: brought to a core whose notes are the journal the test names, or none that can be written. */
function kimiDriver(o: any) {
  const q: string | undefined = o.quotaJournal;
  const b = bench('kimi', MANIFEST, { held: {
    events: () => (q !== undefined && existsSync(q) ? readEvents(q) : []),
    note: (kind: string, data: unknown) => { if (q === undefined) throw new Error('no journal for its notes'); appendEvent(q, 'g1', { type: 'note', kind, data }); },
  } });
  benches.push(b);
  kit.kimiWorker(b.core, { ...o, quotaStatus: o.quotaStatus ?? null });
  return b.workers[0].driver;
}
const checked = (e: any): boolean => e.type === 'note' && e.kind === 'kimi.hold.v1' && e.data?.status !== undefined;

// A stand-in for the program: it prints what Kimi Code 2.8.1 prints for a turn, as its own code writes it, and what
// that version and 2.5.3 printed on real runs that failed (a plan at its limit).
const STANDIN = `
import { writeFileSync } from 'node:fs';
const mode = process.env.STANDIN_MODE;
writeFileSync(process.env.STANDIN_SAW, JSON.stringify({ argv: process.argv.slice(2), home: process.env.KIMI_CODE_HOME ?? null, key: process.env.KIMI_API_KEY ?? null, cwd: process.cwd() }));
const say = (o) => console.log(JSON.stringify(o));
say({ role: 'meta', type: 'system.version', version: '2.8.1' });
if (mode === 'failed') { console.error('error: failed to run prompt: Prompt turn ended with reason: failed\\nSee log: /somewhere/kimi-code.log'); process.exit(1); }
if (mode === 'limit') { console.error("error: failed to run prompt: provider.api_error: You've reached your monthly usage limit for this billing cycle. Your quota will reset in the next cycle.\\nSee log: /somewhere/kimi-code.log"); process.exit(1); }
if (mode === 'retried') { say({ role: 'meta', type: 'turn.step.retrying', failed_attempt: 1, next_attempt: 2, max_attempts: 3, delay_ms: 10, status_code: 429 }); console.error('error: failed to run prompt: Prompt turn ended with reason: failed'); process.exit(1); }
say({ role: 'assistant', content: 'I will read a.txt first.', tool_calls: [{ type: 'function', id: 'call_1', function: { name: 'Bash', arguments: '{"command":"cat a.txt"}' } }] });
if (mode === 'hang') await new Promise(() => {});
say({ role: 'tool', tool_call_id: 'call_1', content: 'hello' });
writeFileSync('b.txt', 'done\\n');
say({ role: 'assistant', content: 'I created b.txt.' });
if (mode === 'broken') process.exit(0);
say({ role: 'meta', type: 'session.resume_hint', session_id: 'ad86c75a-89e3-4b62-9de6-e3e4f055a428', command: 'kimi -r ad86c75a', content: 'To resume this session: kimi -r ad86c75a' });
`;

function stage(mode: string, o: { signedIn?: boolean; idleMs?: number; now?: () => number; durable?:boolean } = {}) {
  const root = mkdtempSync(join(tmpdir(), 'teneral-kimi-'));
  roots.push(root);
  const work = join(root, 'work');
  mkdirSync(work);
  writeFileSync(join(root, 'standin.ts'), STANDIN);
  const home = join(root, 'profile');
  if (o.signedIn !== false) { mkdirSync(join(home, 'credentials'), { recursive: true }); writeFileSync(join(home, 'credentials', 'kimi-code.json'), '{}'); }
  const journal = join(root, 'journal.jsonl');
  appendEvent(journal, 'g1', { type: 'stimulus', source: 'terminal', text: '--plan is no flag here: create b.txt.' });
  const saw = join(root, 'saw.json');
  const driver = kimiDriver({
    gen: 'g1', program: [process.execPath, join(root, 'standin.ts')], home, quotaJournal:o.durable?journal:undefined, idleMs: o.idleMs, now: o.now,
    env: { PATH: process.env.PATH, HOME: root, STANDIN_MODE: mode, STANDIN_SAW: saw, KIMI_API_KEY: 'somebody\'s-key' },
  });
  const stop = new AbortController();
  let why: Outcome | null = null;
  const spec = (session?: string): TurnSpec => ({
    name: 'w', dir: root, journal, work, signal: stop.signal, why: () => why, end: (reason) => { why = reason; stop.abort(); },
    spent: { input: 0, output: 0, cached: 0, requests: 0 }, ...(session === undefined ? {} : { session }),
  });
  return { root, work, home, journal, driver, spec, saw: () => JSON.parse(readFileSync(saw, 'utf8')) as { argv: string[]; home: string | null; key: string | null; cwd: string }, stop: (reason: Outcome) => { why = reason; stop.abort(); } };
}

test('a turn of Kimi Code: its program is run in the worker\'s copy with no key of anybody\'s, and what it did is the worker\'s journal', async () => {
  const s = stage('ok');
  expect(s.driver.ready()).toEqual({ ok: true });
  const turn = s.spec();
  expect(await s.driver.turn(turn)).toEqual({ outcome: 'returned', report: 'I created b.txt.', session: 'ad86c75a-89e3-4b62-9de6-e3e4f055a428' });
  // It says nothing of what a turn cost: a turn is counted, and no tokens.
  expect(turn.spent).toEqual({ input: 0, output: 0, cached: 0, requests: 1 });
  const saw = s.saw();
  // No option for permissions: asked with a prompt, the program never asks. The prompt is one word with its option.
  expect(saw.argv).toEqual(['--output-format', 'stream-json', '--prompt=--plan is no flag here: create b.txt.']);
  expect([saw.cwd, saw.home, saw.key]).toEqual([s.work, s.home, null]);
  const events = readEvents(s.journal);
  expect(events.flatMap((e) => (e.type === 'assistant' ? [e.text] : []))).toEqual(['I will read a.txt first.', 'I created b.txt.']);
  expect(events.flatMap((e) => (e.type === 'tool.intent' ? [[e.name, e.args]] : []))).toEqual([['bash', { command: 'cat a.txt' }]]);
  expect(events.flatMap((e) => (e.type === 'tool.result' ? [e.output] : []))).toEqual(['hello']);
});

test('the next turn goes on with the same session by its id, with the model of its tier, and is told only what was said since', async () => {
  const s = stage('ok');
  await s.driver.turn(s.spec());
  appendEvent(s.journal, 'g1', { type: 'stimulus', source: 'terminal', text: 'Now say what b.txt holds.' });
  await s.driver.turn({ ...s.spec('ad86c75a-89e3-4b62-9de6-e3e4f055a428'), model: 'a-model', effort: 'low' });
  // It takes no effort; a tier that names one names it to nobody.
  expect(s.saw().argv).toEqual(['--output-format', 'stream-json', '-m', 'a-model', '-S', 'ad86c75a-89e3-4b62-9de6-e3e4f055a428', '--prompt=Now say what b.txt holds.']);
});

test('a turn that failed says what Kimi Code said, and a limit of the plan is told apart, by its words or by the refusals before it', async () => {
  const failed = stage('failed');
  expect(await failed.driver.turn(failed.spec())).toEqual({ outcome: 'failed', report: 'Kimi Code said: Prompt turn ended with reason: failed' });
  let at = Date.parse('2026-12-01T10:00:00Z');
  const held = stage('limit', { now: () => at });
  const ended = await held.driver.turn(held.spec());
  expect(ended.outcome).toBe('limit');
  expect(ended.report).toContain("You've reached your monthly usage limit");
  expect(held.driver.ready()).toEqual({ ok: false, why: 'Kimi Code was held by a limit of its plan; try again after 10:30 UTC' });
  at += 31 * 60_000;
  expect(held.driver.ready()).toEqual({ ok: true });
  const retried = stage('retried');
  expect((await retried.driver.turn(retried.spec())).outcome).toBe('limit');
});

test('what broke off before the program named its session is no answer; a stop and a hang end as with any kind', async () => {
  const broken = stage('broken');
  expect(await broken.driver.turn(broken.spec())).toEqual({ outcome: 'interrupted', report: 'I created b.txt.' });
  const s = stage('hang');
  const running = s.driver.turn(s.spec());
  await Bun.sleep(300);
  s.stop('stopped');
  expect(await running).toMatchObject({ outcome: 'stopped', report: 'I will read a.txt first.' });
  const hung = stage('hang', { idleMs: 300 });
  expect((await hung.driver.turn(hung.spec())).report).toContain('taken for hung');
});

test('Kimi Code is ready only when its program is there and the owner signed it in', () => {
  const out = stage('ok', { signedIn: false });
  expect(out.driver.ready()).toEqual({ ok: false, why: 'Kimi Code is not signed in: your owner signs it in with ./one setup agents' });
  expect(kimiDriver({ gen: 'g1', program: ['/nowhere/kimi'], home: out.home }).ready().ok).toBe(false);
});

test('restart cannot turn an outstanding worker quota hold into permission to dispatch', async()=>{
  const at=()=>Date.parse('2026-12-01T10:00:00Z');
  const s=stage('limit',{now:at,durable:true});
  expect((await s.driver.turn(s.spec())).outcome).toBe('limit');
  expect(s.driver.ready().ok).toBe(false);
  const reopened=kimiDriver({gen:'g1',program:[process.execPath,join(s.root,'standin.ts')],home:s.home,now:at,quotaJournal:s.journal});
  expect(reopened.ready().ok).toBe(false);
});

test('hold expiry checks status once, not a worker turn, and restores the observation', async()=>{
 let at=Date.now(), checks=0;
 const s=stage('limit',{now:()=>at,durable:true});
 expect((await s.driver.turn(s.spec())).outcome).toBe('limit');
 const open=()=>kimiDriver({gen:'g1',program:[process.execPath,join(s.root,'standin.ts')],home:s.home,quotaJournal:s.journal,now:()=>at,quotaStatus:async()=>++checks===1?'exhausted':'available'});
 at+=1800000;const driver=open(),attempt=s.spec();expect((await driver.turn(attempt)).outcome).toBe('limit');expect(attempt.spent.requests).toBe(0);await Bun.sleep(0);
 const observations=()=>readEvents(s.journal).filter(checked);expect(observations()).toMatchObject([{data:{status:'exhausted',observed:at}}]);
 const {quotaView}=await import(join(TENERAL,'brain','quota-view.ts'));for(let i=0;i<2;i++)expect(quotaView([{who:'kimi',...driver.quota()}],[],at).text).toContain('Kimi worker quota: exhausted');
 const restored=open();expect(restored.ready().ok).toBe(false);expect(checks).toBe(1);at+=86400000;expect(restored.ready().ok).toBe(false);await Bun.sleep(0);expect(open().ready().ok).toBe(true);expect(checks).toBe(2);expect(observations()).toHaveLength(2);
});

function expiredHold() {
  const at = Date.now();
  const s = stage('ok');
  appendEvent(s.journal, 'g1', { type: 'note', kind: 'kimi.hold.v1', data: { until: at } });
  const options = {
    gen: 'g1', home: s.home, program: [process.execPath, join(s.root, 'standin.ts')],
    quotaJournal: s.journal, now: () => at,
  };
  return { s, options };
}

test('expiry without a status adapter does not block dispatch', () => {
  const { options } = expiredHold();
  expect(kimiDriver(options).ready().ok).toBe(true);
});

for (const fault of ['unavailable', 'throw', 'timeout', 'write'] as const) {
  test(`expired hold is not renewed on ${fault}`, async () => {
    const { s, options } = expiredHold();
    let calls = 0;
    let finish!: (status: 'unavailable' | 'exhausted') => void;
    const open = () => kimiDriver({
      ...options, quotaStatusTimeoutMs: fault === 'timeout' ? 10 : 6000,
      quotaStatus: async () => {
        calls++;
        if (fault === 'throw') throw new Error('status failed');
        return new Promise<'unavailable' | 'exhausted'>(resolve => { finish = resolve; });
      },
    });
    const driver = open();
    expect(driver.ready().ok).toBe(false);
    expect((await driver.turn(s.spec())).outcome).toBe('limit');
    if (fault === 'write') {
      renameSync(s.journal, s.journal + '.saved');
      mkdirSync(s.journal);
    }
    if (fault === 'timeout') await Bun.sleep(30);
    if (fault !== 'throw') finish(fault === 'unavailable' ? 'unavailable' : 'exhausted');
    await Bun.sleep(0);
    if (fault === 'write') {
      rmdirSync(s.journal);
      renameSync(s.journal + '.saved', s.journal);
    }
    expect(driver.ready().ok).toBe(true);
    expect(open().ready().ok).toBe(true);
    expect(calls).toBe(1);
    expect(readEvents(s.journal).some((e: any) => checked(e) && e.data.status === 'exhausted')).toBe(false);
  });
}

test('restart during a check does not inherit a speculative hold; a newer limit wins', async () => {
  const { options, s } = expiredHold();
  let finish!: (status: 'exhausted') => void;
  const driver = kimiDriver({ ...options, quotaStatus: () => new Promise(resolve => { finish = resolve; }) });
  expect(driver.ready().ok).toBe(false);
  const restarted = kimiDriver({ ...options, env: { STANDIN_MODE: 'limit', STANDIN_SAW: join(s.root, 'saw.json') } });
  expect(restarted.ready().ok).toBe(true);
  expect((await restarted.turn(s.spec())).outcome).toBe('limit');
  const before = readEvents(s.journal);
  finish('exhausted');
  await Bun.sleep(0);
  expect(readEvents(s.journal)).toEqual(before);
  expect(driver.ready().ok).toBe(false);
  expect(kimiDriver(options).ready().ok).toBe(false);
});

test('a real limit still gates this driver when the quota journal cannot be appended', async () => {
  const s = stage('limit');
  const quotaJournal = join(s.root, 'quota');
  const driver = kimiDriver({ gen: 'g1', home: s.home, program: [process.execPath, join(s.root, 'standin.ts')],
    quotaJournal, env: { STANDIN_MODE: 'limit', STANDIN_SAW: join(s.root, 'saw.json') } });
  mkdirSync(quotaJournal); // Fail only quota writes, not the turn journal.
  const end = await driver.turn(s.spec());
  expect(end.outcome).toBe('limit');
  expect(end.report).toContain('monthly usage limit');
  expect(driver.ready().ok).toBe(false);
  expect((await driver.turn(s.spec())).report).toContain('on quota hold');
});

test('failure to journal the clear consumes expiry locally without starting a check', async () => {
  const { s, options } = expiredHold();
  let calls = 0;
  const driver = kimiDriver({ ...options, quotaStatus: async () => { calls++; return 'exhausted'; } });
  renameSync(s.journal, s.journal + '.saved');
  mkdirSync(s.journal);
  expect(driver.ready().ok).toBe(true);
  expect(driver.ready().ok).toBe(true);
  await Bun.sleep(0);
  expect(calls).toBe(0);
});

test('a restart at the exhausted observation boundary restores its hold', async () => {
  const { s, options } = expiredHold();
  const driver = kimiDriver({ ...options, quotaStatus: async () => 'exhausted' });
  expect(driver.ready().ok).toBe(false);
  await Bun.sleep(0);
  const lines = readFileSync(s.journal, 'utf8').trimEnd().split('\n');
  const index = lines.findIndex(line => JSON.parse(line).data?.status !== undefined);
  expect(index).toBeGreaterThan(-1);
  // Model process loss immediately after this append, before any subsequent write.
  writeFileSync(s.journal, lines.slice(0, index + 1).join('\n') + '\n');
  // What a body started anew holds: nothing but the notes.
  expect(kimiDriver(options).ready().ok).toBe(false);
});

test('quota checks use only the local usage endpoint, never a worker turn', async()=>{
 const dir=mkdtempSync(join(tmpdir(),'quota-client-'));try {
 const cli=join(dir,'cli.ts'), trace=join(dir,'trace');writeFileSync(cli,`import fs from 'node:fs';
 if(JSON.stringify(process.argv.slice(2))!==JSON.stringify(['web','--host','127.0.0.1','--port','0','--json']))process.exit(2);
 const token='x'.repeat(43),s=Bun.serve({hostname:'127.0.0.1',port:0,fetch(req){const route=req.method+' '+new URL(req.url).pathname;fs.appendFileSync('trace',route+'\\n');if(route!=='GET /api/v1/oauth/usage'||req.headers.get('authorization')!=='Bearer '+token)return new Response(null,{status:403});return Response.json(JSON.parse(fs.readFileSync('reply','utf8')));}});console.log(JSON.stringify({origin:s.url.origin,token}));`);
 const b=bench('kimi',MANIFEST);benches.push(b);const hand=b.core.worker({ready:()=>({ok:true}),turn:async()=>({outcome:'returned',report:''})});const check=kit.kimiUsageCheck(hand.runLines,[process.execPath,cli],dir,{PATH:process.env.PATH,HOME:dir});for(const [ratio,status] of [[0.25,'available'],[1,'exhausted'],[null,'unavailable']] as const){writeFileSync(join(dir,'reply'),JSON.stringify({code:0,data:{kind:'ok',quota:{usages:{monthTotal:{usedRatio:ratio}}}}}));expect(await check(new AbortController().signal)).toBe(status)}expect(readFileSync(trace,'utf8')).toBe('GET /api/v1/oauth/usage\n'.repeat(3));
 }finally{rmSync(dir,{recursive:true,force:true})}
});
