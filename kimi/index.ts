import { randomUUID } from 'node:crypto';
import { existsSync, mkdirSync, readdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Kimi Code as a worker: Moonshot's coding agent, run a turn at a time with no terminal.
//
// A turn is `kimi --output-format stream-json --prompt=…`, and the next turn of the same worker adds
// `-S` with the id of the session the first one began. A turn asked for with a prompt never asks for
// a permission: the program sets that itself, and refuses the options that say so beside a prompt.
// What it prints, as version 2.8.1 does (read from the program, which is JavaScript: the plan at
// hand had reached its limit, so no turn that went well was seen):
//
//   {"role":"meta","type":"system.version","version":"…"}
//   {"role":"assistant","content":"…","tool_calls":[{"id":"…","function":{"name":"…","arguments":"{…}"}}]}
//   {"role":"tool","tool_call_id":"…","content":"…"}
//   {"role":"meta","type":"turn.step.retrying","status_code":429,…}
//   {"role":"meta","type":"session.resume_hint","session_id":"…"}       last, and only of a turn that went well
//
// A turn that failed prints `error: failed to run prompt: …` on stderr and ends with status 1. It
// says nothing of what a turn cost, so a worker of this kind is charged nothing that is known here.

// The kit brings the kind through the body's core (teneral's body/kit-core.ts): the body runs the
// program and keeps the worker's journal, the same for every kind, and what this program is told
// and what it prints is here.

type Outcome = 'returned' | 'step_limit' | 'timed_out' | 'out_of_budget' | 'stopped' | 'failed' | 'cut_off' | 'limit' | 'interrupted';
/** One turn of one worker, as the body hands it over. */
export interface TurnSpec {
  name: string;
  dir: string;
  journal: string;
  work: string | null;
  signal: AbortSignal;
  why: () => Outcome | null;
  end: (why: Outcome) => void;
  spent: { input: number; output: number; cached: number; requests: number };
  model?: string;
  effort?: string;
  session?: string;
}
export interface TurnEnd { outcome: Outcome; report: string; session?: string }
interface Ran { code: number | null; err: string; killed: 'signal' | 'idle' | null }
type Ready = { ok: true } | { ok: false; why: string };
/** The parts of the body's core this kit uses. */
export interface Core {
  setting: (name: string) => string | undefined;
  profile: () => string | null;
  notes: (kind: string) => { put: (data: unknown) => void; all: () => unknown[] };
  worker: (spec: { ready: () => Ready; turn: (spec: TurnSpec) => Promise<TurnEnd>; quota?: () => { key: string; status: string; observed: number; expires: number } | null; tiers?: Record<string, { model?: string; effort?: string }> }) => {
    program: (name: string) => string | null;
    promptOf: (journal: string, fresh?: boolean) => string;
    scribe: (journal: string) => { said: (text: string) => void; did: (name: string, args: Record<string, unknown>, ok: boolean, output: string) => void };
    runLines: (argv: string[], cwd: string, env: Record<string, string | undefined>, signal: AbortSignal, line: (event: Record<string, unknown>) => void, idleMs?: number) => Promise<Ran>;
    endedFromHere: (ran: Ran, spec: TurnSpec, said: string, session: string | undefined) => TurnEnd | null;
    saysLimit: (message: string) => boolean;
  };
}

export interface KimiOptions {
  quotaStatusTimeoutMs?: number;
  /** Asks how much of the plan is left. Not given: the program's own usage client is asked; null: nothing is. */
  quotaStatus?: ((signal: AbortSignal) => Promise<'available' | 'unavailable' | 'exhausted'>) | null;
  /** The program, and whatever stands before its own arguments. Not given: the one this kit brings, looked for when a worker is started. */
  program?: string[] | (() => string[]);
  /** Its profile: the sign-in and its sessions (`KIMI_CODE_HOME`). It outlives the container, whose home directory does not. */
  home: string;
  env?: Record<string, string | undefined>;
  idleMs?: number;
  now?: () => number;
}

/** How long a limit is taken to hold when the program did not say. */
const LIMIT_HOLD_MS = 30 * 60_000;
const OBSERVATION_TTL_MS = 24 * 60 * 60_000;
const HOLD_KIND = 'kimi.hold.v1';

/** Whether a sign-in lies in a profile of Kimi Code: its sign-in leaves files under `credentials/`. */
export function kimiSignedIn(home: string): boolean {
  try { return readdirSync(join(home, 'credentials')).length > 0; } catch { return false; }
}

/** Brings the kind to the core it is given. */
export function kimiWorker(core: Core, o: KimiOptions): void {
  const programNow = (): string[] => (o.program === undefined ? [hand.program('kimi') ?? '/no/kimi'] : typeof o.program === 'function' ? o.program() : o.program);
  const now = o.now ?? Date.now;
  /** Until when the last turn was held by a limit of the plan. */
  let heldUntil = 0;
  // What was learned of the plan, in the kit's own notes: a hold, `{ key, until }`, or what a check of the plan said,
  // `{ key, status, observed, expires }`. One that said the plan is spent is itself the hold until it expires: no
  // second note can leave what the agent is told and what is started disagreeing after a crash.
  const holds = core.notes(HOLD_KIND);
  type Entry = { key?: string; until?: number; status?: string; observed?: number; expires?: number };
  const entries = (): Entry[] => { try { return holds.all().filter((e): e is Entry => typeof e === 'object' && e !== null); } catch { return []; } };
  const sound = (e: Entry): boolean => typeof e.observed === 'number' && Number.isSafeInteger(e.observed) && typeof e.expires === 'number' && Number.isSafeInteger(e.expires);
  function holdDeadline(e: Entry): number | undefined {
    if (e.status === undefined) return Number(e.until);
    if (e.status === 'exhausted' && sound(e) && e.observed! <= now() && e.expires! > e.observed!) return e.expires;
  }
  function lastHold() {
    for (const e of entries().reverse()) {
      const until = holdDeadline(e);
      if (until !== undefined) return { id: e.key, until };
    }
  }
  heldUntil = lastHold()?.until ?? 0;

  function save(until: number) {
    heldUntil = until;
    const key = randomUUID();
    try { holds.put({ key, until }); return key; } catch {
      // Neither a real worker limit nor its local expiry depends on journal health.
      return undefined;
    }
  }

  let checking = false;
  async function refresh(check: NonNullable<KimiOptions['quotaStatus']>, clearedId: string) {
    const observed = now();
    const expires = observed + OBSERVATION_TTL_MS;
    try {
      const signal = AbortSignal.timeout(o.quotaStatusTimeoutMs ?? 6000);
      const timeout = new Promise<'unavailable'>(resolve => {
        signal.addEventListener('abort', () => resolve('unavailable'), { once: true });
      });
      const status = await Promise.race([timeout, Promise.resolve().then(() => check(signal))]);
      // A newer turn's limit wins, even if it was recorded by a reopened driver.
      if (heldUntil !== 0) return; // A concurrent limit wins even if its append failed.
      const current = lastHold();
      if (current?.id !== clearedId) {
        if (current) heldUntil = current.until;
        return;
      }
      if (signal.aborted || now() >= expires) return;
      holds.put({ key: randomUUID(), status, observed, expires });
      if (status === 'exhausted') heldUntil = expires;
    } catch {
      // A failed check (or a result we cannot record) is not evidence of exhaustion.
    } finally {
      checking = false;
    }
  }

  function held(): boolean {
    if (checking) return true;
    if (!heldUntil) return false;
    if (now() < heldUntil) return true;
    // Consume this expiry once. Only the in-flight check gates callers, not a speculative durable hold.
    const clearedId = save(0);
    const check = o.quotaStatus === undefined ? kimiUsageCheck(hand.runLines, programNow, o.home) : o.quotaStatus;
    if (!clearedId || check === null) return false;
    checking = true;
    void refresh(check, clearedId);
    return true;
  }
  const hand = core.worker({
    // What a check of the plan last said, for the agent to choose what to do about a plan that is spent.
    quota() {
      const last = entries().findLast((e) => e.status !== undefined);
      return last === undefined || typeof last.key !== 'string' || !sound(last) ? null : { key: last.key, status: last.status!, observed: last.observed!, expires: last.expires! };
    },
    ready() {
      if (!existsSync(programNow()[0]!)) return { ok: false, why: 'Kimi Code is not installed: its program comes with the kit `kimi`. Take it (`kit` with `take`, name `kimi`) and start the worker again' };
      if (!kimiSignedIn(o.home)) return { ok: false, why: 'Kimi Code is not signed in: your owner signs it in with ./one setup kimi' };
      if (held()) return { ok: false, why: checking ? "Checking Kimi Code quota status." : `Kimi Code was held by a limit of its plan; try again after ${new Date(heldUntil).toISOString().slice(11, 16)} UTC` };
      return { ok: true };
    },
    async turn(spec): Promise<TurnEnd> {
      if (held()) return { outcome: 'limit', report: 'Kimi worker is on quota hold.' };
      if (spec.work === null) return { outcome: 'failed', report: 'A worker of this kind works in a copy of a repository; one with no hands is a subagent of your own.' };
      const prompt = hand.promptOf(spec.journal, spec.session === undefined);
      if (prompt.trim() === '') return { outcome: 'failed', report: 'There was nothing to tell it.', ...(spec.session === undefined ? {} : { session: spec.session }) };
      mkdirSync(o.home, { recursive: true });
      const argv = [
        ...programNow(), '--output-format', 'stream-json',
        ...(spec.model === undefined ? [] : ['-m', spec.model]),
        ...(spec.session === undefined ? [] : ['-S', spec.session]),
        // In one word with its option, so that what it begins with is never taken for another.
        `--prompt=${prompt}`,
      ];
      const write = hand.scribe(spec.journal);
      /** The calls it made whose results have not come: what a result is of. */
      const calls = new Map<string, { name: string; args: Record<string, unknown> }>();
      let session = spec.session;
      let said = '';
      let completed = false;
      let limited = false;
      const ran = await hand.runLines(argv, spec.work, { ...(o.env ?? process.env), KIMI_CODE_HOME: o.home }, spec.signal, (e) => {
        if (e.role === 'assistant') {
          if (typeof e.content === 'string' && e.content.trim() !== '') { said = e.content; write.said(e.content); }
          for (const call of (Array.isArray(e.tool_calls) ? e.tool_calls : []) as Record<string, unknown>[]) {
            const fn = (typeof call.function === 'object' && call.function !== null ? call.function : {}) as { name?: unknown; arguments?: unknown };
            let args: Record<string, unknown> = {};
            try { const parsed: unknown = JSON.parse(String(fn.arguments ?? '{}')); if (typeof parsed === 'object' && parsed !== null && !Array.isArray(parsed)) args = parsed as Record<string, unknown>; } catch { args = { arguments: String(fn.arguments ?? '') }; }
            if (typeof call.id === 'string') calls.set(call.id, { name: String(fn.name ?? 'tool').toLowerCase(), args });
          }
        } else if (e.role === 'tool' && typeof e.tool_call_id === 'string') {
          const call = calls.get(e.tool_call_id);
          calls.delete(e.tool_call_id);
          write.did(call?.name ?? 'tool', call?.args ?? {}, true, typeof e.content === 'string' ? e.content : JSON.stringify(e.content ?? ''));
        } else if (e.role === 'meta' && e.type === 'turn.step.retrying' && e.status_code === 429) limited = true;
        else if (e.role === 'meta' && e.type === 'session.resume_hint' && typeof e.session_id === 'string') {
          session = e.session_id;
          completed = true;
          try { writeFileSync(join(spec.dir, 'session'), `${session}\n`); } catch { /* the turn's end says it too */ }
        }
      }, o.idleMs);
      const with_ = (end: Omit<TurnEnd, 'session'>): TurnEnd => ({ ...end, ...(session === undefined ? {} : { session }) });
      const fromHere = hand.endedFromHere(ran, spec, said, session);
      if (fromHere !== null) return fromHere;
      if (completed && ran.code === 0) { spec.spent.requests += 1; return with_({ outcome: 'returned', report: said }); }
      if (ran.code !== 0) {
        const wrong = (/error: failed to run prompt: ([^\n]+)/.exec(ran.err)?.[1] ?? ran.err.slice(-600)).trim();
        if (limited || hand.saysLimit(wrong)) { save(now() + LIMIT_HOLD_MS); return with_({ outcome: 'limit', report: wrong }); }
        return with_({ outcome: 'failed', report: [said, `Kimi Code said: ${wrong === '' ? `it ended with status ${ran.code}` : wrong.slice(0, 600)}`].filter((part) => part !== '').join('\n\n') });
      }
      // It ended with status 0 and never said the turn was over: what it printed broke off.
      return with_({ outcome: 'interrupted', report: said });
    },
  });
}

/** Read only a managed quota response from the loopback origin of our own CLI child. Never follow redirects or log its ephemeral bearer. */
export async function readKimiUsage(origin: string, token: string, signal: AbortSignal): Promise<'available' | 'exhausted' | 'unavailable'> {
  if (!/^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/.test(origin) || !/^[A-Za-z0-9_-]{43}$/.test(token)) return 'unavailable';
  try {
    const response = await fetch(`${origin}/api/v1/oauth/usage`, { headers: { authorization: `Bearer ${token}` }, redirect: 'error', signal });
    if (!response.ok || !response.body) return 'unavailable';
    const reader = response.body.getReader(), chunks: Uint8Array[] = [];
    let size = 0;
    for (;;) {
      const { done, value } = await reader.read(); if (done) break;
      if ((size += value.length) > 32768) { await reader.cancel(); return 'unavailable'; } chunks.push(value);
    }
    const result = JSON.parse(Buffer.concat(chunks).toString());
    const u = result.data?.quota?.usages;
    if (result.code !== 0 || result.data?.kind !== 'ok' || !u || typeof u !== 'object') return 'unavailable';
    const windows = ['limit5h','limit7d','monthCode','monthTotal'].filter(k => k in u);
    if (windows.some(k => typeof u[k]?.usedRatio !== 'number' || !Number.isFinite(u[k].usedRatio) || u[k].usedRatio < 0)) return 'unavailable';
    if (windows.some(k => u[k].usedRatio >= 1)) return 'exhausted';
    return 'monthTotal' in u ? 'available' : 'unavailable';
  } catch { return 'unavailable'; }
}

/** Start only the CLI's read-only usage client path. Discard output; never journal the ready line. */
export function kimiUsageCheck(runLines: ReturnType<Core['worker']>['runLines'], given: string[] | (() => string[]), home: string, env: Record<string, string | undefined> = process.env) {
  return async (signal: AbortSignal): Promise<'available' | 'exhausted' | 'unavailable'> => {
    if (signal.aborted) return 'unavailable';
    const program = typeof given === 'function' ? given() : given;
    // An agent that has not taken the kit has no usage to ask about, and nothing is started to find that out.
    if (!existsSync(program[0]!)) return 'unavailable';
    const stop = new AbortController();
    const life = AbortSignal.any([signal, stop.signal, AbortSignal.timeout(5000)]);
    let pending: ReturnType<typeof readKimiUsage> | undefined;
    try {
      await runLines([...program, 'web', '--host', '127.0.0.1', '--port', '0', '--json'], home,
        { ...env, KIMI_CODE_HOME: home }, life, ({ origin, token }) => {
          if (pending || life.aborted || typeof origin !== 'string' || typeof token !== 'string') return;
          pending = readKimiUsage(origin, token, life).finally(() => stop.abort());
        });
      return !signal.aborted && pending ? await pending : 'unavailable';
    } catch { return 'unavailable'; } finally { stop.abort(); }
  };
}

export default (env: { core: Core }) => {
  // Where `./one setup kimi` signs it in: the kit's own directory. One signed in before a kit had a setup of its own lies with the owner's other sign-ins, and is used where it is.
  const auth = env.core.setting('TENERAL_AUTH');
  const own = env.core.profile(), before = auth ? join(auth, 'agents', 'kimi') : null;
  const signedIn = (dir: string | null): dir is string => dir !== null && kimiSignedIn(dir);
  kimiWorker(env.core, { home: signedIn(own) ? own : signedIn(before) ? before : own ?? '/no/sign-in' });
  return {};
};
