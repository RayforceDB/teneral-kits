import { existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';

// Codex as a worker: OpenAI's coding agent, run a turn at a time with no terminal.
//
// A turn is `codex exec --json`, and the next turn of the same worker is `codex exec resume` with
// the id of the session the first one began: the conversation is the program's own, kept in its
// profile, and all that is carried here is that id. What it prints, as version 0.171.0 does:
//
//   {"type":"thread.started","thread_id":"…"}                       the session
//   {"type":"item.completed","item":{"type":"agent_message","text":"…"}}
//   {"type":"item.completed","item":{"type":"command_execution","command":"…","aggregated_output":"…","exit_code":0}}
//   {"type":"turn.completed","usage":{"input_tokens":…,"cached_input_tokens":…,"output_tokens":…}}
//   {"type":"turn.failed","error":{"message":"…"}}                  and the program ends with status 1
//
// A turn has ended well only when it said `turn.completed` and the program ended with status 0.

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

export interface CodexOptions {
  /** The program, and whatever stands before its own arguments. Not given: the one this kit brings, looked for when a worker is started. */
  program?: string[] | (() => string[]);
  /** Its profile: the sign-in and its sessions (`CODEX_HOME`). It outlives the container, whose home directory does not. */
  home: string;
  env?: Record<string, string | undefined>;
  idleMs?: number;
  now?: () => number;
}

/** How long a limit is taken to hold when the program did not say. */
const LIMIT_HOLD_MS = 30 * 60_000;

/** Brings the kind to the core it is given. */
export function codexWorker(core: Core, o: CodexOptions): void {
  const programNow = (): string[] => (o.program === undefined ? [hand.program('codex') ?? '/no/codex'] : typeof o.program === 'function' ? o.program() : o.program);
  const now = o.now ?? Date.now;
  /** Until when the last turn was held by a limit of the plan. */
  let heldUntil = 0;
  const hand = core.worker({
    tiers: {"light": {"effort": "low"}, "standard": {"effort": "medium"}, "heavy": {"effort": "high"}},
    ready() {
      if (!existsSync(programNow()[0]!)) return { ok: false, why: 'Codex is not installed: its program comes with the kit `codex`. Take it (`kit` with `take`, name `codex`) and start the worker again' };
      if (!existsSync(join(o.home, 'auth.json'))) return { ok: false, why: 'Codex is not signed in: your owner signs it in with ./one setup codex' };
      if (now() < heldUntil) return { ok: false, why: `Codex was held by a limit of its plan; try again after ${new Date(heldUntil).toISOString().slice(11, 16)} UTC` };
      return { ok: true };
    },
    async turn(spec): Promise<TurnEnd> {
      if (spec.work === null) return { outcome: 'failed', report: 'A worker of this kind works in a copy of a repository; one with no hands is a subagent of your own.' };
      const prompt = hand.promptOf(spec.journal, spec.session === undefined);
      if (prompt.trim() === '') return { outcome: 'failed', report: 'There was nothing to tell it.', ...(spec.session === undefined ? {} : { session: spec.session }) };
      mkdirSync(o.home, { recursive: true });
      const argv = [
        ...programNow(), 'exec', ...(spec.session === undefined ? [] : ['resume']), '--json', '--skip-git-repo-check', '--dangerously-bypass-approvals-and-sandbox',
        ...(spec.model === undefined ? [] : ['-m', spec.model]),
        ...(spec.effort === undefined ? [] : ['-c', `model_reasoning_effort=${JSON.stringify(spec.effort)}`]),
        ...(spec.session === undefined ? [] : [spec.session]),
        prompt,
      ];
      const write = hand.scribe(spec.journal);
      let session = spec.session;
      let said = '';
      let completed = false;
      let wrong = '';
      const ran = await hand.runLines(argv, spec.work, { ...(o.env ?? process.env), CODEX_HOME: o.home }, spec.signal, (e) => {
        const item = (typeof e.item === 'object' && e.item !== null ? e.item : {}) as Record<string, unknown>;
        if (e.type === 'thread.started' && typeof e.thread_id === 'string') {
          session = e.thread_id;
          // Set down at once: a turn that the body's end cuts short is gone on with all the same.
          try { writeFileSync(join(spec.dir, 'session'), `${session}\n`); } catch { /* the turn's end says it too */ }
        }
        else if (e.type === 'item.completed' && item.type === 'agent_message' && typeof item.text === 'string') { said = item.text; write.said(item.text); }
        else if (e.type === 'item.completed' && item.type === 'command_execution') write.did('bash', { command: String(item.command ?? '') }, item.exit_code === 0, String(item.aggregated_output ?? ''));
        else if (e.type === 'item.completed' && typeof item.type === 'string' && item.type !== 'reasoning' && item.type !== 'error') write.did(item.type, {}, true, '');
        else if (e.type === 'turn.completed') {
          completed = true;
          const u = (typeof e.usage === 'object' && e.usage !== null ? e.usage : {}) as Record<string, unknown>;
          const n = (value: unknown): number => (typeof value === 'number' && Number.isFinite(value) ? value : 0);
          spec.spent.requests += 1;
          spec.spent.input += n(u.input_tokens);
          spec.spent.cached += n(u.cached_input_tokens);
          spec.spent.output += n(u.output_tokens);
        } else if (e.type === 'turn.failed') {
          const error = (typeof e.error === 'object' && e.error !== null ? e.error : {}) as Record<string, unknown>;
          wrong = String(error.message ?? 'the turn failed');
        } else if (e.type === 'error' && typeof e.message === 'string' && wrong === '') wrong = e.message;
      }, o.idleMs);
      const with_ = (end: Omit<TurnEnd, 'session'>): TurnEnd => ({ ...end, ...(session === undefined ? {} : { session }) });
      const fromHere = hand.endedFromHere(ran, spec, said, session);
      if (fromHere !== null) return fromHere;
      if (completed && ran.code === 0) return with_({ outcome: 'returned', report: said });
      if (wrong !== '') {
        if (hand.saysLimit(wrong)) { heldUntil = now() + LIMIT_HOLD_MS; return with_({ outcome: 'limit', report: [said, wrong].filter((part) => part !== '').join('\n\n') }); }
        return with_({ outcome: 'failed', report: [said, `Codex said: ${wrong.slice(0, 600)}`].filter((part) => part !== '').join('\n\n') });
      }
      if (ran.code !== 0) return with_({ outcome: 'failed', report: [said, `Codex ended with status ${ran.code}${ran.err === '' ? '' : `: ${ran.err.slice(-600)}`}`].filter((part) => part !== '').join('\n\n') });
      // It ended with status 0 and never said the turn was over: what it printed broke off.
      return with_({ outcome: 'interrupted', report: said });
    },
  });
}

export default (env: { core: Core }) => {
  // Where `./one setup codex` signs it in: the kit's own directory. One signed in before a kit had a setup of its own lies with the owner's other sign-ins, and is used where it is.
  const auth = env.core.setting('TENERAL_AUTH');
  const own = env.core.profile(), before = auth ? join(auth, 'agents', 'codex') : null;
  const signedIn = (dir: string | null): dir is string => dir !== null && existsSync(join(dir, 'auth.json'));
  codexWorker(env.core, { home: signedIn(own) ? own : signedIn(before) ? before : own ?? '/no/sign-in' });
  return {};
};
