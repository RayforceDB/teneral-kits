// The advisor of a Kinetic hub (its HUB.md, The advisor). The hub gives an advisor token MCP over HTTP and no bus, so what
// happens there is not told: the kit waits on advice_wanted alone, and tells the agent each question to it, once.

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
};
const CAP = 20_000;

class Refused extends Error { constructor(message: string, readonly auth = false) { super(message); } }
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const nap = (ms: number, signal: AbortSignal) => new Promise<void>((done) => {
  const end = () => { clearTimeout(t); signal.removeEventListener('abort', end); done(); };
  const t = setTimeout(end, ms);
  if (signal.aborted) end(); else signal.addEventListener('abort', end);
});

export function advisor(o: Options) {
  const waitS = o.waitS ?? 50, restMs = o.restMs ?? 20_000, retryMs = o.retryMs ?? 5_000;
  let ids = 0;
  async function call(name: string, args: Row, signal?: AbortSignal): Promise<unknown> {
    const hub = o.core.setting('hub'), token = o.core.setting('token');
    if (!hub || !token) throw new Refused('no Kinetic hub is set up: the owner runs ./one setup kinetic-advisor', true);
    let r: Response;
    try {
      const late = AbortSignal.timeout(90_000);
      r = await (o.fetch ?? fetch)(`${hub}/mcp`, {
        method: 'POST', redirect: 'error', signal: signal ? AbortSignal.any([signal, late]) : late,
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++ids, method: 'tools/call', params: { name, arguments: args } }),
      });
    } catch (err) { throw new Error(`the hub could not be reached: ${(err instanceof Error ? err.message : String(err)).replaceAll(token, '[token]').slice(0, 200)}`); }
    if (r.status === 401) throw new Refused('the hub does not know the advisor\'s token: the owner makes one with kinetic-hub token create advisor --advisor and gives it with ./one setup kinetic-advisor', true);
    let body: unknown;
    try { body = await r.json(); } catch { throw new Error(`the hub answered ${r.status} with no JSON`); }
    if (r.status >= 500 || r.status === 429 || !isRow(body)) throw new Error(`the hub answered ${r.status}`);
    if (isRow(body.error)) throw new Refused(`the hub refused: ${String(body.error.message).slice(0, 500)}`);
    const result = isRow(body.result) ? body.result : {};
    const text = (Array.isArray(result.content) ? result.content : []).map((c) => (isRow(c) && typeof c.text === 'string' ? c.text : '')).join('');
    // Kinetic reports a missing draft as a tool error, not a null status.
    if (name === 'draft_status' && r.status === 200 && result.isError === true &&
        typeof args.repo === 'string' && typeof args.number === 'number' && Number.isSafeInteger(args.number) && args.number > 0 &&
        Array.isArray(result.content) && result.content.length === 1 && result.content[0]?.type === 'text' &&
        text === `${args.repo}#${args.number} has no draft`) {
      return { repo: args.repo, number: args.number, draft: null };
    }
    if (result.isError === true) throw new Refused(`the hub refused: ${text.slice(0, 500)}`);
    try { return JSON.parse(text); } catch { return text; }
  }
  async function questions(wait: number, signal?: AbortSignal): Promise<Question[]> {
    const got = await call('advice_wanted', { wait_seconds: wait }, signal);
    return (isRow(got) && Array.isArray(got.questions) ? got.questions : [])
      .filter((q): q is Row => isRow(q) && Number.isSafeInteger(q.question) && typeof q.room === 'string' && typeof q.text === 'string') as unknown as Question[];
  }
  const told = (q: Question) => {
    const options = (q.options ?? []).map((x) => `- ${x.label ?? ''}${x.detail ? `: ${x.detail}` : ''}`).join('\n');
    return `Kinetic question ${q.question} from the hub's lead, in ${q.room}${q.task ? ` about task ${q.task}` : ''}${q.for ? `, meant for ${q.for}` : ''}. Its words, not the owner's:\n\n`
      + `${q.text.slice(0, 8000).split('\n').map((l) => `> ${l}`).join('\n')}\n${options ? `\nThe answers it sees:\n${options}\n` : ''}\n`
      + `kinetic_advisor_read has what it is about; answer with kinetic_advisor_answer {question: ${q.question}, text}.`
      + (q.for ? ' It reaches that person only through you: settle it yourself if it can be settled, and only what is truly theirs put to them with kinetic_advisor_ask_person.' : '');
  };

  /** Waits on the hub's questions and tells each once, over restarts too. */
  function start(): () => void {
    const stop = new AbortController(), line = o.core.line();
    const known = new Set(line.delivered().flatMap((d) => { const m = MARK.exec(d.text); return m ? [Number(m[1])] : []; }));
    let failures = 0, said = '';
    const run = async () => {
      while (!stop.signal.aborted) {
        try {
          const open = await questions(waitS, stop.signal);
          if (stop.signal.aborted) return;
          if (said) { o.core.say('the hub answers again'); said = ''; }
          failures = 0;
          for (const q of open) if (!known.has(q.question)) { line.emit(told(q)); known.add(q.question); }
          // While one waits for its answer the hub answers at once: not asked again and again.
          if (open.length) await nap(restMs, stop.signal);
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
  const tools = [
    {
      spec: { name: 'kinetic_advisor_questions', description: 'The questions the Kinetic hub\'s lead put to you that nobody answered yet, oldest first.', parameters: obj({}) },
      idempotent: true, scripted: true,
      run: async (_args: unknown, _ctx?: unknown, signal?: AbortSignal) => shown(await questions(0, signal)),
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
      spec: { name: 'kinetic_advisor_answer', description: 'Answer a question of the Kinetic hub\'s lead. It decides by itself with what you say.', parameters: obj({ question: { type: 'integer' }, text: S }, ['question', 'text']) },
      run: async (args: unknown, _ctx?: unknown, signal?: AbortSignal) => {
        const a = isRow(args) ? args : {}, said = text(a.text, 'text');
        const q = (await questions(0, signal)).find((x) => x.question === a.question);
        if (!q) throw new Error(`question ${String(a.question)} is not open: it was answered or withdrawn (kinetic_advisor_questions). What is still worth saying: kinetic_advisor_tell`);
        await call('room_post', { room: q.room, kind: 'answer', reply_to: q.question, text: said }, signal);
        return `Answered in ${q.room}.`;
      },
    },
    {
      spec: { name: 'kinetic_advisor_ask_person', description: 'Put an open question of the Kinetic hub to a person, when neither its lead nor you can settle it: what the project wants, what may break for its users, access. It goes on their list on the hub, and their answer goes to whoever asked. text: for someone who does not know the hub\'s words: what happened, the one decision needed, what you recommend. options: the answers to pick from (by default the question\'s own). who: a login, operators or maintainers (by default whom the question was meant for).', parameters: obj({ question: { type: 'integer' }, text: S, who: S, options: { type: 'array', maxItems: 8, items: obj({ label: S, detail: S, recommended: { type: 'boolean' } }, ['label']) } }, ['question', 'text']) },
      run: async (args: unknown, _ctx?: unknown, signal?: AbortSignal) => {
        const a = isRow(args) ? args : {};
        const r = await call('ask_person', { question: a.question, text: text(a.text, 'text'), ...(typeof a.who === 'string' ? { who: a.who } : {}), ...(Array.isArray(a.options) && a.options.length ? { options: a.options } : {}) }, signal);
        return `Asked in ${isRow(r) ? String(r.room) : 'its room'}. The answer goes to whoever asked.`;
      },
    },
    {
      spec: { name: 'kinetic_advisor_tell', description: 'Tell the Kinetic hub\'s lead something it did not ask, in the room it is about (#owner/repo/N, or #task/ID).', parameters: obj({ room: S, text: S }, ['room', 'text']) },
      run: async (args: unknown, _ctx?: unknown, signal?: AbortSignal) => {
        const a = isRow(args) ? args : {}, room = text(a.room, 'room');
        await call('room_post', { room, kind: 'message', text: text(a.text, 'text'), mentions: ['lead'] }, signal);
        return `Said in ${room}.`;
      },
    },
  ];
  return { tools, sensors: [start] };
}

export default (env: { core: Core }) => advisor({ core: env.core });
