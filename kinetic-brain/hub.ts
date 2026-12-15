// A Kinetic hub, as its brain reaches it: the bus (wss://HUB/bus/v1, JSON-RPC over one WebSocket) for
// what happens, and MCP (https://HUB/mcp, JSON-RPC over HTTP) for what the brain asks and does. Both
// with the brain's token, which goes to the hub and nowhere else and is never told to the agent.
//
// What happens is told on the kit's plain line (teneral's body/kit-core.ts), each event with the board
// address of the one thing it concerns, so that the body's gate decides whether it starts a turn:
//
//   - said to the brain (a message that mentions @brain, or answers one of the brain's): no address,
//     so it is always told;
//   - an approval request waiting for a person: https://HUB/waiting;
//   - a new task, a task that failed or was released again and again, a task abandoned: https://HUB/tasks;
//   - a project that joined or left: https://HUB/projects;
//   - anything else of one task (done, released once, handed on, its thread): https://HUB/t/ID;
//   - talk in another room that is not for the brain: https://HUB/r/ROOM.
//
// The agent is woken for an address only while an intention it holds open names it; everything else is
// set down quietly and can be read back. Journal entries, checkpoints, usage, nodes and the brain's own
// messages are not told at all.

/** The parts of the body's core this kit uses. */
export interface Core {
  setting: (name: string) => string | undefined;
  line: () => { emit: (text: string, o?: { about?: string }) => void; delivered: () => { source: string; text: string }[] };
  notes: (kind: string) => { put: (data: unknown) => void; all: () => unknown[] };
  say: (line: string) => void;
}

/** How far the bus was read, for the hub it was read from: `{ hub, seq }`. */
export const CURSOR_KIND = 'kinetic-brain.cursor.v1';
/** A message the brain posted: `{ hub, seq }`, so that an answer to it is told as said to the brain. */
export const POSTED_KIND = 'kinetic-brain.posted.v1';
/** The beginning of every line the kit tells: the event's place in the hub's log. */
export const MARK = /^Kinetic #(\d+) /;
/** The bus topics the brain follows: tasks, rooms and projects. Not nodes, roles or the rest. */
export const TOPICS = ['tasks', 'rooms', 'projects'];

type Row = Record<string, unknown>;
export interface HubEvent { seq: number; ts: number; type: string; subject: string; data: Row }
export interface Told { text: string; about?: string }

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').slice(0, max);
/** Someone else's words, clipped and set apart so that they are not taken for the kit's own. */
const quoted = (text: unknown, max = 2000): string => {
  const s = typeof text === 'string' ? text : '';
  const clipped = s.length > max ? `${s.slice(0, max)} [...]` : s;
  return clipped.split('\n').map((l) => `> ${l}`).join('\n');
};

/** The hub's origin, as the owner gave it: https only, with nothing after the host. null for anything else. */
export function originOf(given: string | undefined): string | null {
  let s = (given ?? '').trim();
  if (s === '') return null;
  if (!/^[a-z]+:\/\//i.test(s)) s = `https://${s}`;
  try {
    const u = new URL(s);
    if (u.protocol !== 'https:' || u.username !== '' || u.password !== '') return null;
    return u.origin;
  } catch { return null; }
}

/** The board's addresses on a hub. */
export function board(origin: string) {
  return {
    task: (id: string | number) => `${origin}/t/${id}`,
    room: (room: string) => `${origin}/r/${room.replace(/^#/, '')}`,
    waiting: `${origin}/waiting`,
    tasks: `${origin}/tasks`,
    projects: `${origin}/projects`,
  };
}

/** Who said a message, as the hub records it. */
function speaker(from: unknown): string {
  if (!isRow(from)) return 'someone';
  if (from.kind === 'person') return `@${str(from.login, 39)}`;
  if (from.kind === 'agent') return `${from.login ? `@${str(from.login, 39)}'s agent` : 'an agent'} on task ${str(from.task, 20)} (@agent:${str(from.task, 20)})`;
  if (from.kind === 'brain') return `the hub's ${str(from.name, 64) || 'brain'} token`;
  return 'someone';
}
/** The task a room is the thread of, or null. */
export const taskOfRoom = (room: string): string | null => /^#task\/(\d{1,15})$/.exec(room)?.[1] ?? null;
const itemUrl = (repo: unknown, kind: unknown, number: unknown): string =>
  typeof repo === 'string' && typeof number === 'number' ? `https://github.com/${repo}/${kind === 'pr' ? 'pull' : 'issues'}/${number}` : '';

/** One task as `task_get` gives it without its journal: what the reader needs of it. */
export interface TaskView { id: number; repo?: string; kind?: string; number?: number; role?: string; title?: string; state?: string; failures?: number; attempts?: { n: number; outcome: string | null; login?: string | null }[] }

export interface ReaderOptions {
  origin: string;
  /** The name of the brain's own token on the hub: its own messages are not told back to it. */
  self: () => string | null;
  /** Messages the brain posted, by seq: an answer to one is said to the brain. */
  posted: Set<number>;
  /** Approval requests already told, by the seq of their message. */
  requests: Set<number>;
  /** One task, without its journal; null when it cannot be read now. */
  task: (id: string) => Promise<TaskView | null>;
}

/**
 * What one hub event is to the brain: a line and the address it concerns, or null for what is not
 * told at all. A pure reading of the event, but for the task it looks up when a task stumbles.
 */
export function reader(o: ReaderOptions): (e: HubEvent) => Promise<Told | null> {
  const at = board(o.origin);
  const head = (e: HubEvent, what: string): string => `Kinetic #${e.seq} ${what}`;
  const taskLine = (t: TaskView | null, id: string): string => {
    if (t === null) return `task ${id} (${at.task(id)})`;
    const item = itemUrl(t.repo, t.kind, t.number);
    return `task ${id}, ${t.role ?? '?'} of ${t.repo ?? '?'}#${t.number ?? '?'} "${str(t.title, 200)}" (${at.task(id)}${item ? `; ${item}` : ''})`;
  };
  return async (e) => {
    const d = isRow(e.data) ? e.data : {};
    const id = e.subject;
    switch (e.type) {
      case 'room.message': {
        const room = e.subject;
        const from = isRow(d.from) ? d.from : {};
        const seqReplied = typeof d.reply_to === 'number' ? d.reply_to : null;
        // What the brain said itself is not told back; it is remembered so that an answer to it is.
        if (from.kind === 'brain' && o.self() !== null && from.name === o.self()) { o.posted.add(e.seq); return null; }
        const kind = str(d.kind, 32) || 'message';
        const mentions = Array.isArray(d.mentions) ? d.mentions : [];
        const task = taskOfRoom(room);
        if (kind === 'approval.request') {
          o.requests.add(e.seq);
          const t = task === null ? null : await o.task(task);
          return {
            text: `${head(e, 'approval.request')}: ${speaker(from)} asks a person to approve before it goes on, request ${e.seq} in ${room}; ${task === null ? '' : taskLine(t, task)}.\n${quoted(d.text)}\n`
              + `It waits at ${at.waiting}. A maintainer of the project or an operator may decide it on the board; the brain decides with kinetic_decide {request: ${e.seq}, decision: "approve" | "deny", text}.`,
            about: at.waiting,
          };
        }
        const replied = seqReplied !== null && o.posted.has(seqReplied);
        const where = `${room} (${at.room(room)})`;
        if (mentions.includes('brain') || replied) {
          return {
            text: `${head(e, 'room.message')}: ${speaker(from)} ${replied ? `answers your message ${seqReplied}` : 'mentions @brain'} in ${where}, a ${kind}, message ${e.seq}:\n${quoted(d.text)}\n`
              + `Answer in the room with kinetic_post {room: "${room}", reply_to: ${e.seq}${kind === 'question' ? ', kind: "answer"' : ''}}.`,
          };
        }
        if (kind === 'approval.reply') {
          return { text: `${head(e, 'approval.reply')}: ${speaker(from)} ${d.decision === 'approve' ? 'approved' : 'denied'} request ${str(d.reply_to, 20)} in ${where}.\n${quoted(d.text, 500)}`, about: task === null ? at.room(room) : at.task(task) };
        }
        return {
          text: `${head(e, 'room.message')}: ${speaker(from)} in ${where}, a ${kind}, message ${e.seq}${seqReplied === null ? '' : `, answering ${seqReplied}`}:\n${quoted(d.text, 1000)}`,
          about: task === null ? at.room(room) : at.task(task),
        };
      }
      case 'task.opened': {
        const item = itemUrl(d.repo, d.kind, d.number);
        const what = `${str(d.role, 32)} of ${str(d.repo)}#${str(d.number, 20)} "${str(d.title, 300)}"`;
        if (typeof d.parent === 'string') {
          return { text: `${head(e, 'task.opened')}: task ${id}, ${what}, split off task ${d.parent} by its agent (${at.task(id)}).`, about: at.task(d.parent) };
        }
        return { text: `${head(e, 'task.opened')}: new task ${id}, ${what} (${at.task(id)}; ${item}). It waits for a free agent at priority 0; kinetic_prioritize sets another.`, about: at.tasks };
      }
      case 'task.released': {
        const reason = str(d.reason, 32);
        const detail = typeof d.detail === 'string' && d.detail !== '' ? `\n${quoted(d.detail, 500)}` : '';
        if (reason === 'cancelled' || reason === 'handoff') return { text: `${head(e, 'task.released')}: task ${id} attempt ${str(d.attempt, 10)} ended: ${reason}.${detail}`, about: at.task(id) };
        // A task that stumbles again and again is the brain's to look at: by the attempts up to this one.
        const t = await o.task(id);
        const upTo = (t?.attempts ?? []).filter((a) => typeof d.attempt !== 'number' || a.n <= d.attempt);
        const failed = upTo.filter((a) => a.outcome === 'failed').length;
        const released = upTo.filter((a) => a.outcome === 'failed' || a.outcome === 'lost' || a.outcome === 'yield').length;
        const repeated = failed >= 2 || released >= 3;
        const count = t === null ? '' : ` (${failed} failed, ${released} released of ${upTo.length} attempts so far)`;
        return {
          text: `${head(e, 'task.released')}: ${taskLine(t, id)}, attempt ${str(d.attempt, 10)} ${reason === 'failed' ? 'failed' : `was released: ${reason}`}${count}.${detail}`
            + (repeated ? '\nIt keeps stumbling: kinetic_task shows its journal and thread; a clearer role or prompt, a note in its thread, or cancelling it may serve.' : ''),
          about: repeated ? at.tasks : at.task(id),
        };
      }
      case 'task.abandoned': {
        const t = await o.task(id);
        return { text: `${head(e, 'task.abandoned')}: ${taskLine(t, id)} was abandoned after ${str(d.failures, 10)} failures. kinetic_reopen puts it back in the queue.`, about: at.tasks };
      }
      case 'task.waiting': {
        const request = typeof d.request === 'number' ? d.request : null;
        if (request !== null && o.requests.has(request)) return null;
        return { text: `${head(e, 'task.waiting')}: task ${id} waits again on approval request ${request ?? '?'} (${at.task(id)}); kinetic_waiting lists what waits.`, about: at.waiting };
      }
      case 'task.resumed': return { text: `${head(e, 'task.resumed')}: task ${id} goes on: request ${str(d.request, 20)} was ${d.decision === 'approve' ? 'approved' : d.decision === 'deny' ? 'denied' : 'decided'}.`, about: at.task(id) };
      case 'task.done': return { text: `${head(e, 'task.done')}: task ${id} is done${Array.isArray(d.contributors) && d.contributors.length > 0 ? `, by ${d.contributors.map((c) => `@${str(c, 39)}`).join(', ')}` : ''} (${at.task(id)}).`, about: at.task(id) };
      case 'task.published': return { text: `${head(e, 'task.published')}: task ${id} published a ${str(d.kind, 32) === 'pull_request' ? 'pull request' : 'comment'}: ${str(d.url, 300)}`, about: at.task(id) };
      case 'task.cancelled': return { text: `${head(e, 'task.cancelled')}: task ${id} was cancelled: ${str(d.reason, 300)}.`, about: at.task(id) };
      case 'task.superseded': return { text: `${head(e, 'task.superseded')}: task ${id} was superseded by task ${str(d.by, 20)} (a new push).`, about: at.task(id) };
      case 'task.reopened': return { text: `${head(e, 'task.reopened')}: task ${id} was reopened (it was ${str(d.from, 32)}).`, about: at.task(id) };
      case 'task.handoff': return { text: `${head(e, 'task.handoff')}: task ${id} was handed on by @${str(d.from, 39)} to ${str(d.to, 140)}.${typeof d.note === 'string' ? `\n${quoted(d.note, 500)}` : ''}`, about: at.task(id) };
      case 'task.started': return { text: `${head(e, 'task.started')}: task ${id} was taken by @${str(d.login, 39) || '?'}'s agent, attempt ${str(d.attempt, 10)}.`, about: at.task(id) };
      case 'project.added': return { text: `${head(e, 'project.added')}: ${id} joined the hub (https://github.com/${id}; ${at.room(`#${id}`)}). Its labelled issues and pull requests become tasks.`, about: at.projects };
      case 'project.removed': return { text: `${head(e, 'project.removed')}: ${id} left the hub; its live tasks were cancelled.`, about: at.projects };
      // Journal entries, checkpoints, usage, assignments to nodes, priorities and the rest: not told.
      default: return null;
    }
  };
}

/** MCP over HTTP, as a brain token calls it: one JSON-RPC request a call, no session. */
export function mcp(o: { endpoint: () => string | null; token: () => string | null; fetch?: typeof fetch }) {
  let ids = 0;
  async function rpc(method: string, params: unknown, signal?: AbortSignal): Promise<Row> {
    const endpoint = o.endpoint(), token = o.token();
    if (endpoint === null || token === null) throw new Error('no Kinetic hub is set up: the owner runs ./one setup kinetic-brain');
    let r: Response;
    try {
      r = await (o.fetch ?? fetch)(`${endpoint}/mcp`, {
        method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++ids, method, params }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
      });
    } catch (err) { throw new Error(`the hub could not be reached: ${(err instanceof Error ? err.message : String(err)).replaceAll(token, '[token]').slice(0, 200)}`); }
    if (r.status === 401) throw new Error('the hub does not know the brain\'s token: the owner makes one with `kinetic-hub token create brain` and gives it with ./one setup kinetic-brain');
    if (r.status === 429) throw new Error('the hub asks to slow down (429): try again in a minute');
    let body: unknown;
    try { body = await r.json(); } catch { throw new Error(`the hub answered ${r.status} with no JSON`); }
    if (!isRow(body)) throw new Error(`the hub answered ${r.status} with no JSON-RPC reply`);
    if (isRow(body.error)) throw new Error(`the hub refused: ${str(body.error.message, 300)}`);
    if (!isRow(body.result)) throw new Error(`the hub answered ${r.status} with no result`);
    return body.result;
  }
  /** A tool of the hub's: what it returned, parsed; its refusal thrown with the hub's words. */
  async function call(name: string, args: Row, signal?: AbortSignal): Promise<unknown> {
    const result = await rpc('tools/call', { name, arguments: args }, signal);
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content.map((c) => (isRow(c) && typeof c.text === 'string' ? c.text : '')).join('');
    if (result.isError === true) throw new Error(`the hub refused: ${text.slice(0, 500)}`);
    try { return JSON.parse(text); } catch { return text; }
  }
  /** A resource, such as kinetic://roles. */
  async function read(uri: string, signal?: AbortSignal): Promise<unknown> {
    const result = await rpc('resources/read', { uri }, signal);
    const first = Array.isArray(result.contents) ? result.contents[0] : undefined;
    const text = isRow(first) && typeof first.text === 'string' ? first.text : '';
    try { return JSON.parse(text); } catch { return text; }
  }
  return { call, read, rpc };
}

/** What the brain is told the first time its kit reaches a hub. */
export function connectedLine(origin: string, seq: number, name: string | null): string {
  const at = board(origin);
  return `Kinetic #${seq} hub.connected: you are now the brain of the Kinetic hub ${origin}${name === null ? '' : `, by its token "${name}"`}. `
    + `What mentions @brain or answers your messages always reaches you. New and failing tasks are told about ${at.tasks}, approval requests about ${at.waiting} and projects about ${at.projects}: `
    + `they wake you only while an open intention of yours names those addresses, for example "Coordinate the Kinetic hub: tasks ${at.tasks}, approvals ${at.waiting}, projects ${at.projects}". `
    + `What happened before now is in the hub's log (kinetic_events, kinetic_tasks).`;
}

export interface Status { hub: string | null; connected: boolean; brain: string | null; seq: number; since: string | null; trouble: string | null }

export interface ConnectionOptions {
  core: Core;
  /** The hub's origin, for the board's addresses: https. */
  origin: () => string | null;
  /** Where the hub is reached: its origin, unless a test puts it elsewhere. */
  endpoint: () => string | null;
  token: () => string | null;
  /** One task without its journal, for what the reader looks up. */
  task: (id: string) => Promise<TaskView | null>;
  WebSocket?: typeof WebSocket;
  /** Waits before connecting again: the first, doubled each time to the last. */
  backoff?: { min: number; max: number };
  /** How long after the last event the cursor is set down, when nothing was told meanwhile. */
  settleMs?: number;
}

/**
 * The bus, as the brain's sensor holds it: one socket, authenticated with the token, subscribed from
 * where it read last, and opened again after any loss, waiting longer each time it fails.
 */
export function connection(o: ConnectionOptions) {
  const line = o.core.line();
  const cursors = o.core.notes(CURSOR_KIND), postedNotes = o.core.notes(POSTED_KIND);
  const min = o.backoff?.min ?? 1000, max = o.backoff?.max ?? 60_000, settleMs = o.settleMs ?? 10_000;
  const status: Status = { hub: null, connected: false, brain: null, seq: 0, since: null, trouble: null };
  let stopped = true, ws: WebSocket | null = null, wait = min;
  let retry: ReturnType<typeof setTimeout> | undefined, settle: ReturnType<typeof setTimeout> | undefined;
  /** The highest seq taken off the bus, and the highest dealt with and so safe to set down. */
  let queued = 0, done = 0, noted = 0;
  let chain: Promise<void> = Promise.resolve();
  let hub = '', told = new Set<number>(), looked = false;
  const posted = new Set<number>(), requests = new Set<number>();
  let read: ((e: HubEvent) => Promise<Told | null>) | null = null;
  let failing = '';

  /** Where this hub was read to, and what of it was told: from the journal, at each start and at a change of hub. */
  function recall(origin: string): void {
    hub = origin;
    queued = done = noted = 0; looked = false;
    for (const c of cursors.all()) if (isRow(c) && c.hub === origin && typeof c.seq === 'number') { queued = done = noted = c.seq; looked = true; }
    posted.clear(); requests.clear();
    for (const p of postedNotes.all()) if (isRow(p) && p.hub === origin && typeof p.seq === 'number') posted.add(p.seq);
    told = new Set<number>();
    for (const t of line.delivered()) {
      const m = MARK.exec(t.text);
      if (m === null) continue;
      told.add(Number(m[1]));
      if (t.text.startsWith(`Kinetic #${m[1]} approval.request`)) requests.add(Number(m[1]));
    }
    read = reader({ origin, self: () => status.brain, posted, requests, task: o.task });
    status.hub = origin; status.seq = done; status.since = noted > 0 ? String(noted) : null;
  }
  function note(): void {
    if (settle !== undefined) { clearTimeout(settle); settle = undefined; }
    if (done <= noted || hub === '') return;
    try { cursors.put({ hub, seq: done }); noted = done; } catch { /* set down at the next one */ }
  }
  function trouble(what: string): void {
    status.trouble = what;
    // Said once until it changes: a hub that is away is not news every second.
    if (what !== failing) { failing = what; o.core.say(`kinetic: ${what}`); }
  }
  async function deal(e: HubEvent): Promise<void> {
    if (e.seq <= done || read === null) return;
    const wasPosted = posted.size;
    if (!told.has(e.seq)) {
      let said: Told | null = null;
      try { said = await read(e); } catch (err) { trouble(`event ${e.seq} could not be read: ${err instanceof Error ? err.message : String(err)}`); }
      if (said !== null) {
        line.emit(said.text, said.about === undefined ? undefined : { about: said.about });
        told.add(e.seq);
      }
    }
    if (posted.size > wasPosted) try { postedNotes.put({ hub, seq: e.seq }); } catch { /* remembered while this runs */ }
    done = e.seq; status.seq = done;
    if (told.has(e.seq)) note();
    else if (settle === undefined) settle = setTimeout(note, settleMs);
  }

  function connect(): void {
    if (stopped) return;
    const origin = o.origin(), endpoint = o.endpoint(), token = o.token();
    if (origin === null || endpoint === null || token === null) {
      // Not set up yet: looked at again in a while, with nothing asked of anyone.
      status.connected = false; status.trouble = 'not set up: ./one setup kinetic-brain';
      retry = setTimeout(connect, max);
      return;
    }
    if (origin !== hub) recall(origin);
    const pending = new Map<number, { ok: (v: unknown) => void; no: (e: Error) => void }>();
    let ids = 0, refused = false;
    const socket = new (o.WebSocket ?? WebSocket)(`${endpoint.replace(/^http/, 'ws')}/bus/v1`);
    ws = socket;
    const ask = (method: string, params: unknown): Promise<unknown> => new Promise((ok, no) => {
      const id = ++ids;
      pending.set(id, { ok, no });
      socket.send(JSON.stringify({ jsonrpc: '2.0', id, method, params }));
    });
    const subscribe = async (since: number | undefined): Promise<void> => {
      for (;;) {
        const r = await ask('subscribe', since === undefined ? { topics: TOPICS } : { topics: TOPICS, since });
        const seq = isRow(r) && typeof r.seq === 'number' ? r.seq : 0;
        // A first look: what lies in the log is the past, and the brain is told of what comes after.
        if (since === undefined) {
          looked = true; queued = Math.max(queued, seq);
          chain = chain.then(() => {
            done = Math.max(done, seq); status.seq = done;
            // Said once for a hub, ever: what the brain is now, and what wakes it.
            if (!told.has(seq)) { line.emit(connectedLine(hub, seq, status.brain)); told.add(seq); }
            // Set down even for an empty log: from here on the bus is read from where it was.
            try { cursors.put({ hub, seq: done }); noted = done; } catch { /* set down with the next event */ }
          });
        }
        if (!(isRow(r) && r.more === true)) return;
        since = Math.max(seq, queued);
      }
    };
    socket.onmessage = (ev) => {
      let m: Row;
      try { const parsed: unknown = JSON.parse(String(ev.data)); if (!isRow(parsed)) return; m = parsed; } catch { return; }
      if (m.method === 'hello') {
        void (async () => {
          try {
            const who = await ask('auth', { token });
            status.brain = isRow(who) && typeof who.name === 'string' ? who.name : null;
            await subscribe(looked ? queued : undefined);
            status.connected = true; status.trouble = null; failing = ''; wait = min;
          } catch (err) {
            refused = true;
            trouble(`the hub's bus refused: ${err instanceof Error ? err.message : String(err)}`);
            socket.close();
          }
        })();
        return;
      }
      if (m.method === 'event' && isRow(m.params)) {
        const p = m.params;
        if (typeof p.seq !== 'number' || typeof p.type !== 'string' || p.seq <= queued) return;
        const e: HubEvent = { seq: p.seq, ts: typeof p.ts === 'number' ? p.ts : 0, type: p.type, subject: str(p.subject, 300), data: isRow(p.data) ? p.data : {} };
        queued = e.seq;
        chain = chain.then(() => deal(e)).catch((err) => { trouble(`event ${e.seq} was not told: ${err instanceof Error ? err.message : String(err)}`); });
        return;
      }
      if ((typeof m.id === 'number') && pending.has(m.id)) {
        const waiting = pending.get(m.id)!;
        pending.delete(m.id);
        if (isRow(m.error)) waiting.no(new Error(str(m.error.message, 300))); else waiting.ok(m.result);
      }
    };
    socket.onclose = (ev) => {
      if (ws === socket) ws = null;
      for (const p of pending.values()) p.no(new Error('the socket closed'));
      pending.clear();
      const was = status.connected;
      status.connected = false;
      if (stopped) return;
      if (was) wait = min;
      if (refused) { /* said when it was refused */ }
      else if (ev.code === 4001) trouble('the hub refuses the brain\'s token');
      else if (ev.code === 1008) trouble('the hub closed the bus for too many messages');
      else if (!was) trouble(`the hub's bus could not be reached at ${endpoint}; trying again in ${Math.round(wait / 1000)} s`);
      retry = setTimeout(connect, wait);
      wait = Math.min(max, wait * 2);
    };
    socket.onerror = () => { /* followed by close */ };
  }

  return {
    status: (): Status => ({ ...status }),
    /** The sensor: starts the socket, and gives what stops it. */
    start(): () => void {
      stopped = false;
      connect();
      return () => {
        stopped = true;
        if (retry !== undefined) clearTimeout(retry);
        ws?.close();
        ws = null;
        void chain.then(note);
      };
    },
    /** Resolves when every event taken so far was dealt with: for tests. */
    settled: (): Promise<void> => chain,
  };
}
