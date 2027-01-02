// The advisor of a Kinetic hub (its HUB.md, The advisor). The hub gives an advisor token MCP over HTTP and no bus, so what
// happens there is not told: the kit waits on advice_wanted alone, and tells the agent each question to it, once.

import { readReport, render } from './report';

/** The parts of the body's core this kit uses. */
export interface Core {
  setting: (name: string) => string | undefined;
  line: () => { emit: (text: string) => void; delivered: () => { source: string; text: string }[] };
  say: (line: string) => void;
}
type Row = Record<string, unknown>;
export interface Question { question: number; room: string; text: string; for?: string; at?: number; task?: string; options?: { label?: string; detail?: string }[] }
export interface Options { core: Core; fetch?: typeof fetch; waitS?: number; restMs?: number; retryMs?: number }

/** The beginning of every line the kit tells. */
export const MARK = /^Kinetic question (\d+) /;
/** The control room: the people who run the hub, its lead and the advisor (Kinetic 1.13.21). */
const ROOM = '#control';
/** What the kit reads of the hub, with the arguments the hub takes. */
export const READS: Record<string, string> = {
  room_read: '{room, since?, limit?}: messages of a room, such as #owner/repo/12',
  rooms_list: '{settled?}: the rooms',
  task_get: '{id}: a task, what its agent was told, did and reported',
  tasks_list: '{repo?, state?, limit?}',
  item_get: '{repo, number}: an issue or pull request, with its text and comments',
  draft_status: '{repo, number}: an issue\'s draft: its revisions, reviews and what blocks it; draft: null if absent',
  pr_status: '{repo, number}: a pull request\'s way to a merge',
  prs_status: '{repo?, state?: open | all}',
  graph: '{ref, depth?}: what waits for what, such as owner/repo#12 or task:345',
  findings_list: '{repo?, state?}: problems agents saw outside their tasks',
  metrics: '{repo?, since?, until?}: what came of the work',
  nodes_clean: '{pins?}: whether the nodes are clean of what earlier tasks left, and why not',
};
/** Hub tools the kit has its own for. */
const OWN = ['advice_wanted', 'ask_person'];
const CAP = 20_000;

// tool: the hub's own words when a tool refused (isError), not the RPC itself.
class Refused extends Error { constructor(message: string, readonly auth = false, readonly tool?: string) { super(message); } }
/** The hub answered advice_wanted, but not with a list of questions: nothing can be known from it. */
export class AdviceMalformed extends Error { override name = 'AdviceMalformed'; }
/** kinetic_advisor_answer found no question of that number it could read in the hub's list now, and sent nothing. */
export class QuestionUnlisted extends Error { override name = 'QuestionUnlisted'; }
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const nap = (ms: number, signal: AbortSignal) => new Promise<void>((done) => {
  const end = () => { clearTimeout(t); signal.removeEventListener('abort', end); done(); };
  const t = setTimeout(end, ms);
  if (signal.aborted) end(); else signal.addEventListener('abort', end);
});

export function advisor(o: Options) {
  const waitS = o.waitS ?? 50, restMs = o.restMs ?? 20_000, retryMs = o.retryMs ?? 5_000;
  let ids = 0;
  async function rpc(method: string, params: Row, signal?: AbortSignal): Promise<{ result: Row; status: number }> {
    const hub = o.core.setting('hub'), token = o.core.setting('token');
    if (!hub || !token) throw new Refused('no Kinetic hub is set up: the owner runs ./one setup kinetic-advisor', true);
    let r: Response;
    try {
      const late = AbortSignal.timeout(90_000);
      r = await (o.fetch ?? fetch)(`${hub}/mcp`, {
        method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, late]) : late,
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++ids, method, params }),
      });
    } catch (err) { throw new Error(`the hub could not be reached: ${(err instanceof Error ? err.message : String(err)).replaceAll(token, '[token]').slice(0, 200)}`); }
    if (r.status === 401) throw new Refused('the hub does not know the advisor\'s token: the owner makes one with kinetic-hub token create advisor --advisor and gives it with ./one setup kinetic-advisor', true);
    let body: unknown;
    try { body = await r.json(); } catch { throw new Error(`the hub answered ${r.status} with no JSON`); }
    const ok = r.status >= 200 && r.status <= 299, refusable = ok || (r.status >= 400 && r.status <= 499 && r.status !== 429);
    // 5xx, 429 and any other status but 2xx or 4xx are failures of transport, whatever the body says.
    if (!isRow(body) || !refusable) throw new Error(`the hub answered ${r.status}`);
    // A 4xx with an explicit JSON-RPC error is the hub's refusal, as on 2xx.
    if (isRow(body.error)) throw new Refused(`the hub refused: ${String(body.error.message).slice(0, 500)}`);
    // Explicit tool errors are refusals too, but only HTTP 200 can establish an absent draft.
    if (!ok && isRow(body.result) && body.result.isError === true) throw new Refused(`the hub refused (HTTP ${r.status})`);
    // A 4xx that looks like success is never read as an answer (not as an empty list either).
    if (!ok) throw new Error(`the hub answered ${r.status}`);
    return { result: isRow(body.result) ? body.result : {}, status: r.status };
  }
  async function call(name: string, args: Row, signal?: AbortSignal): Promise<unknown> {
    const { result, status } = await rpc('tools/call', { name, arguments: args }, signal);
    const text = (Array.isArray(result.content) ? result.content : []).map((c) => (isRow(c) && typeof c.text === 'string' ? c.text : '')).join('');
    // Kinetic reports a missing draft as a tool error, not a null status.
    if (name === 'draft_status' && status === 200 && result.isError === true &&
        typeof args.repo === 'string' && typeof args.number === 'number' && Number.isSafeInteger(args.number) && args.number > 0 &&
        Array.isArray(result.content) && result.content.length === 1 && result.content[0]?.type === 'text' &&
        text === `${args.repo}#${args.number} has no draft`) {
      return { repo: args.repo, number: args.number, draft: null };
    }
    if (result.isError === true) throw new Refused(`the hub refused: ${text.slice(0, 500)}`, false, text);
    try { return JSON.parse(text); } catch { return text; }
  }
  /**
   * The open questions as the hub listed them: the entries the kit can read, and how many it could not. An answer that is
   * no list at all throws AdviceMalformed: it is never taken for an empty list. An entry that is not a question is
   * counted, never dropped in silence, and never keeps the others from being told.
   */
  async function advice(wait: number, signal?: AbortSignal): Promise<{ open: Question[]; unreadable: number }> {
    const got = await call('advice_wanted', { wait_seconds: wait }, signal);
    if (!isRow(got) || !Array.isArray(got.questions)) throw new AdviceMalformed('the hub answered advice_wanted with something that is not a list of questions');
    const open = got.questions.filter((q): q is Row => isRow(q) && Number.isSafeInteger(q.question) && typeof q.room === 'string' && q.room !== ''
      && typeof q.text === 'string' && (q.options == null || Array.isArray(q.options))) as unknown as Question[];
    return { open, unreadable: got.questions.length - open.length };
  }
  const told = (q: Question) => {
    const options = (q.options ?? []).filter(isRow).map((x) => `- ${x.label ?? ''}${x.detail ? `: ${x.detail}` : ''}`).join('\n');
    return `Kinetic question ${q.question} from the hub's lead${q.room === ROOM ? ' or a person' : ''}, in ${q.room}${q.task ? ` about task ${q.task}` : ''}${q.for ? `, meant for ${q.for}` : ''}. Words from the hub, not the owner's:\n\n`
      + `${q.text.slice(0, 8000).split('\n').map((l) => `> ${l}`).join('\n')}\n${options ? `\nThe answers it sees:\n${options}\n` : ''}\n`
      + `kinetic_advisor_read has what it is about; answer with kinetic_advisor_answer {question: ${q.question}, text}.`
      + (q.for ? ' It reaches that person only through you: settle it yourself if it can be settled, and only what is truly theirs put to them with kinetic_advisor_ask_person.' : '');
  };

  /** Waits on the hub's questions and tells each once, over restarts too. */
  function start(): () => void {
    const stop = new AbortController(), line = o.core.line();
    const known = new Set(line.delivered().flatMap((d) => { const m = MARK.exec(d.text); return m ? [Number(m[1])] : []; }));
    let failures = 0, said = '', unread = 0;
    const run = async () => {
      while (!stop.signal.aborted) {
        try {
          const { open, unreadable } = await advice(waitS, stop.signal);
          if (stop.signal.aborted) return;
          if (said) { o.core.say('the hub answers again'); said = ''; }
          failures = 0;
          // The ones it can read are told all the same; the others are said once, until their number changes.
          if (unreadable && unreadable !== unread) o.core.say(`the hub lists ${unreadable} question${unreadable === 1 ? '' : 's'} the kit cannot read: they are not told`);
          unread = unreadable;
          for (const q of open) if (!known.has(q.question)) { line.emit(told(q)); known.add(q.question); }
          // While one waits for its answer the hub answers at once: not asked again and again.
          // An unreadable entry keeps the list from being empty too, so the hub answers at once just the same.
          if (open.length || unreadable) await nap(restMs, stop.signal);
        } catch (err) {
          if (stop.signal.aborted) return;
          const auth = err instanceof Refused, why = err instanceof Error ? err.message : String(err);
          failures++;
          // A hub that restarts is back within a few tries; one that stays away, or refuses the token, is said once.
          if (why !== said && (auth || failures >= 6)) { o.core.say(`failed: ${why}`); said = why; }
          await nap(auth ? retryMs * 60 : Math.min(retryMs * 60, retryMs * 2 ** Math.min(failures - 1, 6)), stop.signal);
        }
      }
    };
    void run();
    return () => stop.abort();
  }

  const obj = (properties: Row, required: string[] = []) => ({ type: 'object', properties, required, additionalProperties: false });
  const S = { type: 'string' };
  const text = (v: unknown, what: string): string => { if (typeof v !== 'string' || !v.trim()) throw new Error(`${what} is text`); return v; };
  const shown = (v: unknown) => { const s = typeof v === 'string' ? v : JSON.stringify(v, null, 1); return s.length > CAP ? `${s.slice(0, CAP)}\n… (cut: ask for less, such as a smaller limit)` : s; };
  type Tool = { spec: { name: string; description: string; parameters: Row }; idempotent?: boolean; scripted?: boolean; run: (args: unknown, ctx?: unknown, signal?: AbortSignal) => Promise<string> };
  const tools: Tool[] = [
    {
      spec: { name: 'kinetic_advisor_questions', description: 'The questions the Kinetic hub\'s lead put to you that nobody answered yet, oldest first.', parameters: obj({}) },
      idempotent: true, scripted: true,
      run: async (_args: unknown, _ctx?: unknown, signal?: AbortSignal) => {
        const { open, unreadable } = await advice(0, signal);
        return shown(open) + (unreadable ? `\n(and ${unreadable} more the hub listed that the kit cannot read: this list is not whole)` : '');
      },
    },
    {
      spec: { name: 'kinetic_advisor_read', description: `Read the Kinetic hub. what, with its args:\n${Object.entries(READS).map(([k, v]) => `- ${k} ${v}`).join('\n')}`, parameters: obj({ what: { type: 'string', enum: Object.keys(READS) }, args: { type: 'object' } }, ['what']) },
      idempotent: true, scripted: true,
      run: async (args: unknown, _ctx?: unknown, signal?: AbortSignal) => {
        const a = isRow(args) ? args : {}, what = String(a.what);
        if (!Object.hasOwn(READS, what)) throw new Error(`what is one of ${Object.keys(READS).join(', ')}`);
        return shown(await call(what, isRow(a.args) ? a.args : {}, signal));
      },
    },
    {
      spec: { name: 'kinetic_advisor_report', description: 'Read a task\'s whole final report from the Kinetic hub, exactly, a few contiguous pages at a time (read-only). task: its id. Start with task alone; while next is not null, call again with the arguments in continue (from, attempt, sha256), and join the texts in order. All pages are of one attempt and one report: if the task ran again since, the hub refuses and you start again at from 0, never joining the two. pages: at most this many per call (1 to 8, default 4); fewer come when the answer would not fit.', parameters: obj({ task: S, from: { type: 'integer', minimum: 0 }, attempt: { type: 'integer', minimum: 0 }, sha256: S, pages: { type: 'integer', minimum: 1, maximum: 8 } }, ['task']) },
      idempotent: true, scripted: true,
      run: async (args: unknown, _ctx?: unknown, signal?: AbortSignal) => {
        const a = isRow(args) ? args : {};
        return render(await readReport({ task: a.task, from: a.from, attempt: a.attempt, sha256: a.sha256, pages: a.pages }, { call: (x) => call('task_get', x, signal), refusal: (e) => (e instanceof Refused ? e.tool ?? null : null), cap: CAP }));
      },
    },
    {
      spec: { name: 'kinetic_advisor_answer', description: 'Answer a question of the Kinetic hub\'s lead. It decides by itself with what you say.', parameters: obj({ question: { type: 'integer' }, text: S }, ['question', 'text']) },
      run: async (args: unknown, _ctx?: unknown, signal?: AbortSignal) => {
        const a = isRow(args) ? args : {}, said = text(a.text, 'text');
        // A failure to look (no answer, a status, a refusal, a list that is none) is passed on as it is: it says nothing of
        // the question. The lookup and the post are two calls, not one: the list may change between them.
        const { open, unreadable } = await advice(0, signal);
        const q = open.find((x) => x.question === a.question);
        if (!q && unreadable) throw new QuestionUnlisted(`no answer was sent: question ${String(a.question)} is not among the questions the kit can read, and the hub listed ${unreadable} it cannot, so whether it is open is not known. Look at the history of the room it was asked in (kinetic_advisor_read room_read) before anything more.`);
        if (!q) throw new QuestionUnlisted(`no answer was sent: question ${String(a.question)} is not listed as open now. That does not mean it was answered or withdrawn: a mention in #control leaves the list after any later message of yours there, for one. Look at the history of the room it was asked in (kinetic_advisor_read room_read) before anything more.`);
        await call('room_post', { room: q.room, kind: 'answer', reply_to: q.question, text: said }, signal);
        return `Answered in ${q.room}.`;
      },
    },
    {
      spec: { name: 'kinetic_advisor_ask_person', description: 'Put an open question of the Kinetic hub to a person, when neither its lead nor you can settle it: what the project wants, what may break for its users, access. It goes on their list on the hub, and their answer goes to whoever asked. text: for someone who does not know the hub\'s words: what happened, the one decision needed, what you recommend. options: the answers to pick from (by default the question\'s own). who: a login, operators or maintainers (by default whom the question was meant for).', parameters: obj({ question: { type: 'integer' }, text: S, blocked: { ...S, description: 'Which work needs this answer, and why. Local only.' }, independent: { ...S, description: 'What can continue within existing scope, or why nothing can. Local only.' }, who: S, options: { type: 'array', maxItems: 8, items: obj({ label: S, detail: S, recommended: { type: 'boolean' } }, ['label']) } }, ['question', 'text', 'blocked', 'independent']) },
      run: async (args: unknown, _ctx?: unknown, signal?: AbortSignal) => {
        const a = isRow(args) ? args : {};
        const message = text(a.text, 'text');
        // Force a dependency check before forwarding. Neither field belongs in the human question.
        text(a.blocked, 'blocked');
        const independent = text(a.independent, 'independent');
        const r = await call('ask_person', { question: a.question, text: message, ...(typeof a.who === 'string' ? { who: a.who } : {}), ...(Array.isArray(a.options) && a.options.length ? { options: a.options } : {}) }, signal);
        return `Asked in ${isRow(r) ? String(r.room) : 'its room'}. The answer goes to whoever asked. Local assessment only; existing holds and assignment authority still apply: ${independent.slice(0, 400)}`;
      },
    },
    {
      spec: { name: 'kinetic_advisor_tell', description: 'Tell the Kinetic hub\'s lead something it did not ask, in the room it is about: #owner/repo/N or #task/ID for one issue or task, #control for what is wider (a plan, an audit, priorities). People who run the hub read and write in #control too.', parameters: obj({ room: S, text: S }, ['room', 'text']) },
      run: async (args: unknown, _ctx?: unknown, signal?: AbortSignal) => {
        const a = isRow(args) ? args : {}, room = text(a.room, 'room');
        await call('room_post', { room, kind: 'message', text: text(a.text, 'text'), mentions: ['lead'] }, signal);
        return `Said in ${room}.`;
      },
    },
  ];
  // What it may do there is the hub's to say: the list is asked for, never kept here.
  tools.push(
    {
      spec: { name: 'kinetic_advisor_actions', description: 'What you can do on the Kinetic hub (Kinetic 1.13.22): its tools by name with a line on each. name: one of them, whole, with the arguments it takes. Look before kinetic_advisor_do with a tool you have not used.', parameters: obj({ name: S }) },
      idempotent: true, scripted: true,
      run: async (args: unknown, _ctx?: unknown, signal?: AbortSignal) => {
        const name = isRow(args) && typeof args.name === 'string' ? args.name : null, got = (await rpc('tools/list', {}, signal)).result.tools;
        const all = (Array.isArray(got) ? got : []).filter((t): t is Row => isRow(t) && typeof t.name === 'string' && !OWN.includes(t.name));
        if (name === null) return shown(all.map((t) => `${t.name}: ${String(t.description ?? '').split(/(?<=[.:;])\s/)[0]!.slice(0, 160)}`).join('\n'));
        const one = all.find((t) => t.name === name);
        if (!one) throw new Error(`the hub gives you no tool ${name}`);
        return shown({ name, description: one.description, takes: one.inputSchema });
      },
    },
    {
      spec: { name: 'kinetic_advisor_do', description: 'Do something on the Kinetic hub with one of its tools (kinetic_advisor_actions): give or withdraw work, set a project, a role or a rule, hold, clean or release nodes, release a hold. args: what the tool takes, with why. What a person decided the hub changes only with word, the number of a message in which they said so. A refusal says what is missing; a call that got no answer may have been carried out: look first, never repeat it blindly.', parameters: obj({ tool: S, args: { type: 'object' } }, ['tool']) },
      run: async (args: unknown, _ctx?: unknown, signal?: AbortSignal) => {
        const a = isRow(args) ? args : {}, tool = text(a.tool, 'tool');
        if (OWN.includes(tool)) throw new Error(`${tool} has a tool of its own here`);
        return shown(await call(tool, isRow(a.args) ? a.args : {}, signal));
      },
    },
  );
  return { tools, sensors: [start] };
}

export default (env: { core: Core }) => advisor({ core: env.core });
