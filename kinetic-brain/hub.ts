// A Kinetic hub, as its lead reaches it: the bus (wss://HUB/bus/v1, JSON-RPC over one WebSocket) for
// what happens, and MCP (https://HUB/mcp, JSON-RPC over HTTP) for what the lead asks and does. Both
// with the lead's token, which goes to the hub and nowhere else and is never told to the agent. The lead
// was called the brain before Kinetic 1.2: on the wire its messages still carry from.kind "brain" and
// messages for it for: "brain" in 1.2, so both "brain" and "lead" are read everywhere.
//
// What happens is told on the kit's plain line (teneral's body/kit-core.ts), each event with the board
// address of the one thing it concerns, so that the body's gate decides whether it starts a turn:
//
//   - said to the lead (a message for it, that mentions @lead or @brain, or answers one of the lead's, its
//     questions asked with kinetic_ask among them), and a task's pull request merged or closed (what the
//     lead learns from): no address, so it is always told;
//   - an approval request waiting for a person: https://HUB/waiting;
//   - a new task, a task that failed or was released again and again, a task abandoned: https://HUB/tasks;
//   - a project that joined or left, a new issue or pull request of any project, a digest of a project's
//     smaller changes, talk on an item no task works on: https://HUB/projects, so that one intention
//     watches every project, those that join later too;
//   - anything else of one task (done, released once, handed on, its thread, comments, reviews and
//     checks on its item or its pull request): https://HUB/t/ID;
//   - talk in an item's room (#OWNER/REPO/N) not for the lead: https://HUB/t/ID of its task, else the room;
//   - talk in another room that is not for the lead: https://HUB/r/ROOM;
//   - agents free with nothing in the queue they may take (hub.idle): https://HUB/tasks, at most once
//     until the hub says they are busy again (hub.busy, not told) and no sooner than a while after the last;
//     idle agents are fine, so it says only what they could take, never to make work for them;
//   - open work that waits on what free agents lack (hub.low: a toolchain, a project not chosen): https://HUB/tasks,
//     as often as the hub says (it spaces them);
//   - a pipeline rule that opened tasks or found a role missing (rule.fired): https://HUB/tasks;
//   - a pull request Kinetic opened that turned ready to merge or gained a blocker (pr.status): https://HUB/projects;
//   - an issue's draft ready to publish (draft.ready) or out of writer rounds (draft.asked): no address, always told;
//     a draft published or closed: https://HUB/r/OWNER/REPO/N, quietly; its other events are not told.
//
// The agent is woken for an address only while an intention it holds open names it; everything else is
// set down quietly and can be read back. Journal entries, checkpoints, usage, nodes and the lead's own
// messages and comments are not told at all. Updates of items, closings and checks no task waits on
// are many: they are gathered for a while and told as one digest a project.

/** The parts of the body's core this kit uses. */
export interface Core {
  setting: (name: string) => string | undefined;
  line: () => { emit: (text: string, o?: { about?: string }) => void; delivered: () => { source: string; text: string }[] };
  notes: (kind: string) => { put: (data: unknown) => void; all: () => unknown[] };
  say: (line: string) => void;
}

/** How far the bus was read, for the hub it was read from: `{ hub, seq }`. */
export const CURSOR_KIND = 'kinetic-brain.cursor.v1';
/** A message the lead posted: `{ hub, seq }`, so that an answer to it is told as said to the lead. */
export const POSTED_KIND = 'kinetic-brain.posted.v1';
/** The beginning of every line the kit tells: the event's place in the hub's log, or the stretch a digest covers. */
export const MARK = /^Kinetic #(\d+)(?:-(\d+))? /;
/** The bus topics the lead follows: tasks, rooms, projects, the projects' issues and pull requests, what became of tasks' pull requests, what agents are free for, and what its pipeline rules opened. Not nodes, roles or the rest. */
export const TOPICS = ['tasks', 'rooms', 'projects', 'items', 'results', 'capacity', 'rules'];
/** Topics an older hub refuses (capacity before hub.idle, rules before pipeline rules): the rest is followed without them. */
const OPTIONAL_TOPICS = ['capacity', 'rules'];
/** How long after an idle line the next is held back, by the events' time. */
export const IDLE_QUIET_MS = 10 * 60_000;

type Row = Record<string, unknown>;
export interface HubEvent { seq: number; ts: number; type: string; subject: string; data: Row }
/** A line and its address; or, with `digest` (a project, OWNER/REPO), one entry of that project's digest, told later with the rest. */
export interface Told { text: string; about?: string; digest?: string }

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
    project: (repo: string) => `${origin}/p/${repo}`,
  };
}

/** Who said a message, as the hub records it. */
function speaker(from: unknown): string {
  if (!isRow(from)) return 'someone';
  if (from.kind === 'person') return `@${str(from.login, 39)}`;
  if (from.kind === 'agent') return `${from.login ? `@${str(from.login, 39)}'s agent` : 'an agent'} on task ${str(from.task, 20)} (@agent:${str(from.task, 20)})`;
  if (isLead(from.kind)) return from.name === 'hub' ? 'the hub' : `the lead (token ${str(from.name, 64) || '?'})`;
  return 'someone';
}
/** The lead, as the wire names it: "brain" before and in Kinetic 1.2, "lead" after. */
export const isLead = (v: unknown): boolean => v === 'brain' || v === 'lead';
/** Whether mentions name the lead: @lead, or @brain as before 1.2. */
const mentionsLead = (mentions: unknown[]): boolean => mentions.some((m) => typeof m === 'string' && isLead(m.replace(/^@/, '').toLowerCase()));
/** The task a room is the thread of, or null. */
export const taskOfRoom = (room: string): string | null => /^#task\/(\d{1,15})$/.exec(room)?.[1] ?? null;
/** The item a room is the room of (#OWNER/REPO/N, Kinetic 1.2), or null. */
export const itemOfRoom = (room: string): { repo: string; number: number } | null => {
  const m = /^#([A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100})\/(\d{1,15})$/.exec(room);
  return m === null ? null : { repo: m[1]!, number: Number(m[2]) };
};
/** An item's room, as the hub names it. */
export const roomOfItem = (repo: string, number: number): string => `#${repo.toLowerCase()}/${number}`;
const itemUrl = (repo: unknown, kind: unknown, number: unknown): string =>
  typeof repo === 'string' && typeof number === 'number' ? `https://github.com/${repo}/${kind === 'pr' ? 'pull' : 'issues'}/${number}` : '';

/** One task as `task_get` gives it without its journal: what the reader needs of it. */
export interface TaskView { id: number; repo?: string; kind?: string; number?: number; role?: string; title?: string; state?: string; failures?: number; attempts?: { n: number; outcome: string | null; login?: string | null }[] }

export interface ReaderOptions {
  origin: string;
  /** The name of the lead's own token on the hub: its own messages are not told back to it. */
  self: () => string | null;
  /** Messages the lead posted, by seq: an answer to one is said to the lead. */
  posted: Set<number>;
  /** Approval requests already told, by the seq of their message. */
  requests: Set<number>;
  /** One task, without its journal; null when it cannot be read now. */
  task: (id: string) => Promise<TaskView | null>;
  /** The live task working on an issue or pull request, if any; null when there is none or it cannot be read now. */
  live?: (repo: string, number: number) => Promise<TaskView | null>;
  /** Whether a comment on an item is one the lead wrote itself (kinetic_comment). */
  mine?: (repo: string, number: number, text: string) => boolean;
  /** How long after an idle line the next is held back (IDLE_QUIET_MS). */
  idleQuietMs?: number;
}

const LIVE = new Set(['open', 'assigned', 'waiting']);
const labelsOf = (v: unknown): string[] => (Array.isArray(v) ? v.flatMap((l) => (typeof l === 'string' ? [l.slice(0, 64)] : isRow(l) && typeof l.name === 'string' ? [l.name.slice(0, 64)] : [])) : []);

/**
 * What one hub event is to the lead: a line and the address it concerns, or null for what is not
 * told at all. A pure reading of the event, but for the task it looks up when a task stumbles.
 */
export function reader(o: ReaderOptions): (e: HubEvent) => Promise<Told | null> {
  const at = board(o.origin);
  const head = (e: HubEvent, what: string): string => `Kinetic #${e.seq} ${what}`;
  /** When items were opened, as their events told it: talk on a fresh one is told at once, for its triage. */
  const opened = new Map<string, number>();
  const FRESH_MS = 3_600_000;
  /** Whether agents sit idle as last told (until hub.busy), and when that was last told. */
  let idle = false, idleTold = -Infinity;
  const idleQuietMs = o.idleQuietMs ?? IDLE_QUIET_MS;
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
        // What the lead said itself is not told back; it is remembered so that an answer to it is.
        if (isLead(from.kind) && o.self() !== null && from.name === o.self()) { o.posted.add(e.seq); return null; }
        const kind = str(d.kind, 32) || 'message';
        const mentions = Array.isArray(d.mentions) ? d.mentions : [];
        // A task's thread (#task/ID), or an item's room (#OWNER/REPO/N) with the task it speaks of.
        const task = taskOfRoom(room) ?? (itemOfRoom(room) !== null && (typeof d.task === 'number' || typeof d.task === 'string') ? str(d.task, 20) : null);
        if (kind === 'approval.request') {
          o.requests.add(e.seq);
          const t = task === null ? null : await o.task(task);
          return {
            text: `${head(e, 'approval.request')}: ${speaker(from)} asks a person to approve before it goes on, request ${e.seq} in ${room}; ${task === null ? '' : taskLine(t, task)}.\n${quoted(d.text)}\n`
              + `It waits at ${at.waiting}. A maintainer of the project or an operator may decide it on the board; the lead decides with kinetic_decide {request: ${e.seq}, decision: "approve" | "deny", text}.`,
            about: at.waiting,
          };
        }
        const replied = seqReplied !== null && o.posted.has(seqReplied);
        const where = `${room} (${at.room(room)})`;
        // The hub says whom a message is for (data.for, src/hub/rooms.ts); a hub without it, by the mentions.
        const named = mentionsLead(mentions);
        if (isLead(d.for) || named || replied) {
          const how = replied ? `answers your message ${seqReplied}` : named ? 'mentions @lead' : 'writes to you (no agent or person is there to answer)';
          const t = task === null ? null : await o.task(task);
          const over = t !== null && typeof t.state === 'string' && !LIVE.has(t.state);
          return {
            text: `${head(e, 'room.message')}: ${speaker(from)} ${how} in ${where}, a ${kind}, message ${e.seq}:\n${quoted(d.text)}\n`
              + (over ? `This is the thread of task ${task}, which is ${t.state}: answer about its result (kinetic_task ${task}: attempts, outcome, its pull request). ` : '')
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
        // A task that stumbles again and again is the lead's to look at: by the attempts up to this one.
        const t = await o.task(id);
        const upTo = (t?.attempts ?? []).filter((a) => typeof d.attempt !== 'number' || a.n <= d.attempt);
        const failed = upTo.filter((a) => a.outcome === 'failed').length;
        const released = upTo.filter((a) => a.outcome === 'failed' || a.outcome === 'lost' || a.outcome === 'yield').length;
        const repeated = failed >= 2 || released >= 3;
        const count = t === null ? '' : ` (${failed} failed, ${released} released of ${upTo.length} attempts so far)`;
        return {
          text: `${head(e, 'task.released')}: ${taskLine(t, id)}, attempt ${str(d.attempt, 10)} ${reason === 'failed' ? 'failed' : `was released: ${reason}`}${count}.${detail}`
            + (repeated ? '\nIt keeps stumbling: kinetic_task shows its journal and thread; clearer instructions (kinetic_instruct), a better prompt for its role, a note in its thread, or cancelling it may serve.' : ''),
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
      case 'project.added': return { text: `${head(e, 'project.added')}: ${id} joined the hub (https://github.com/${id}; ${at.room(`#${id}`)}). Work there comes from the board, the lead (kinetic_give) and its rules, never from labels; its new issues and pull requests are told about ${at.projects} like every project's.`, about: at.projects };
      case 'project.removed': return { text: `${head(e, 'project.removed')}: ${id} left the hub; its live tasks were cancelled.`, about: at.projects };
      case 'item.opened': case 'item.updated': case 'item.closed': case 'item.commented': case 'item.reviewed': case 'item.checks': {
        const repo = str(d.repo, 140) || id.replace(/#\d+$/, '');
        const n = typeof d.number === 'number' ? d.number : Number(/#(\d+)$/.exec(id)?.[1] ?? NaN);
        if (repo === '' || !Number.isFinite(n)) return null;
        const pr = d.kind === 'pr' || d.kind === 'pull_request';
        const link = str(d.url, 300) || itemUrl(repo, pr ? 'pr' : 'issue', n);
        const ref = `${pr ? 'pull request' : 'issue'} ${repo}#${n} "${str(d.title, 200)}" (${link})`;
        const labels = labelsOf(d.labels);
        const author = str(d.author, 39) || str(d.login, 39);
        const by = author === '' ? 'someone' : `@${author}`;
        const what = e.type.slice('item.'.length);
        const text = typeof d.excerpt === 'string' ? d.excerpt : typeof d.text === 'string' ? d.text : typeof d.body === 'string' ? d.body : '';
        const born = typeof d.created_at === 'string' ? Date.parse(d.created_at) : typeof d.created_at === 'number' ? d.created_at : what === 'opened' ? e.ts : opened.get(`${repo}#${n}`);
        if (what === 'opened' && typeof born === 'number' && Number.isFinite(born)) {
          opened.set(`${repo}#${n}`, born);
          if (opened.size > 2000) opened.delete(opened.keys().next().value!);
        }
        if (what === 'opened' && (typeof d.task === 'number' || typeof d.task === 'string')) {
          // A pull request a task published: its task tells of it, and the lead follows it there.
          return { text: `${head(e, 'item.opened')}: ${ref} was opened for task ${str(d.task, 20)} (${at.task(str(d.task, 20))}).`, about: at.task(str(d.task, 20)) };
        }
        if (what === 'opened') {
          return {
            text: `${head(e, 'item.opened')}: ${by} opened ${ref}${labels.length > 0 ? `, labelled ${labels.join(', ')}` : ''}.${text === '' ? '' : `\n${quoted(text, 1500)}`}\n`
              + (`If it is real work, triage first: kinetic_give {repo: "${repo}", number: ${n}, role: "triage", why, instructions} (a trivial one: role "fix", trivial: true, why saying so); kinetic_item reads it whole; kinetic_comment answers on GitHub; kinetic_ask asks a person when the decision is theirs.`),
            about: at.projects,
          };
        }
        if (what === 'commented' && (d.brain === true || d.lead === true || o.mine?.(repo, n, text) === true)) return null;
        const t = typeof d.task === 'number' || typeof d.task === 'string' ? await o.task(String(d.task)) : await (o.live?.(repo, n) ?? Promise.resolve(null));
        const live = t !== null && (t.state === undefined || LIVE.has(t.state)) ? t : null;
        const on = live === null ? '' : `, which task ${live.id}${live.role ? ` (${live.role})` : ''} works on (${at.task(live.id)})`;
        if (what === 'commented' || what === 'reviewed') {
          const verdict = what === 'reviewed' ? ` (${str(d.state, 40).toLowerCase().replace(/_/g, ' ') || 'reviewed'})` : '';
          // Talk on an item no task works on is gathered, unless it calls the lead or the item is fresh.
          const calls = /(^|[^\w-])@(lead|brain|coordinator)\b/i.test(text);
          const fresh = typeof born === 'number' && Number.isFinite(born) && (e.ts || Date.now()) - born < FRESH_MS;
          if (live === null && !calls && !fresh) {
            const said = text.replace(/\s+/g, ' ').trim();
            return { text: `#${n} "${str(d.title, 80)}" ${what === 'reviewed' ? `reviewed${verdict}` : 'commented'} by ${by}${said === '' ? '' : `: ${said.length > 160 ? `${said.slice(0, 160)} [...]` : said}`}`, digest: repo };
          }
          return {
            text: `${head(e, `item.${what}`)}: ${by} ${what === 'reviewed' ? 'reviewed' : 'commented on'} ${ref}${verdict}${on}:\n${quoted(text, 1500)}\n`
              + `kinetic_comment {repo: "${repo}", number: ${n}, text} answers on GitHub${live === null ? '' : `; kinetic_post {room: "#task/${live.id}"} tells its agent`}.`,
            about: live === null ? at.projects : at.task(live.id),
          };
        }
        if (what === 'checks') {
          const result = str(d.conclusion, 40) || str(d.state, 40) || '?';
          const failing = /fail|error|timed_out|cancel|action_required/i.test(result);
          if (failing && live !== null) return { text: `${head(e, 'item.checks')}: the checks of ${ref}${on} ended ${result}${typeof d.name === 'string' ? ` (${str(d.name, 100)})` : ''}.`, about: at.task(live.id) };
          return { text: `#${n} checks ${result}${live === null ? '' : ` (task ${live.id})`}`, digest: repo };
        }
        if (what === 'closed') {
          const how = d.merged === true ? 'merged' : 'closed';
          if (live !== null) return { text: `${head(e, 'item.closed')}: ${ref} was ${how}${author === '' ? '' : ` by ${by}`}${on}.`, about: at.task(live.id) };
          return { text: `#${n} "${str(d.title, 80)}" ${how}${author === '' ? '' : ` by ${by}`}`, digest: repo };
        }
        // Updated: titles, labels, assignees, pushes. Many, and of little weight each.
        const change = Array.isArray(d.changed) ? d.changed.map((c) => str(c, 40)).join(', ') : str(d.changed, 120) || str(d.action, 40);
        return { text: `#${n} "${str(d.title, 80)}" updated${change === '' ? '' : ` (${change})`}${labels.length > 0 ? `, labels ${labels.join(', ')}` : ''}${str(d.state, 20) === 'closed' ? ', closed' : ''}${live === null ? '' : ` (task ${live.id})`}`, digest: repo };
      }
      case 'result.merged': case 'result.closed': case 'result.reviewed': case 'result.checks': {
        const task = str(d.task, 20) || id;
        const t = await o.task(task);
        const repo = str(d.repo, 140) || t?.repo || '?';
        const n = typeof d.number === 'number' ? d.number : '?';
        const link = str(d.url, 300) || itemUrl(repo, 'pr', n);
        const whose = `the pull request of task ${task}${t?.role ? `, role ${t.role}` : ''}${t?.title ? ` "${str(t.title, 200)}"` : ''} (${repo}#${n}, ${link}; ${at.task(task)})`;
        const author = str(d.by, 39) || str(d.author, 39) || str(d.login, 39);
        const text = typeof d.excerpt === 'string' ? d.excerpt : typeof d.text === 'string' ? d.text : '';
        if (e.type === 'result.merged' || e.type === 'result.closed') {
          const merged = e.type === 'result.merged';
          return {
            text: `${head(e, e.type)}: ${whose} was ${merged ? 'merged' : 'closed without merging'}${author === '' ? '' : ` by @${author}`}.${text === '' ? '' : `\n${quoted(text, 800)}`}\n`
              + `Learn from it: kinetic_task ${task} shows how it went; \`know\` what made it ${merged ? 'land' : 'fail'} (the role, its prompt, the project), and refine the role if it ${merged ? 'needed help' : 'missed'}.`,
          };
        }
        if (e.type === 'result.reviewed') {
          return { text: `${head(e, 'result.reviewed')}: ${author === '' ? 'someone' : `@${author}`} reviewed ${whose}: ${str(d.state, 40).toLowerCase().replace(/_/g, ' ') || 'reviewed'}.${text === '' ? '' : `\n${quoted(text, 1500)}`}`, about: at.task(task) };
        }
        return { text: `${head(e, 'result.checks')}: the checks of ${whose} ended ${str(d.conclusion, 40) || str(d.state, 40) || '?'}${typeof d.name === 'string' ? ` (${str(d.name, 100)})` : ''}.`, about: at.task(task) };
      }
      // Agents free with nothing to take. Idle agents are fine: what they could take is said, never to make work for them.
      // Once until they are busy again, and not too often.
      case 'hub.busy': idle = false; return null;
      case 'hub.idle': {
        if (idle) return null;
        idle = true;
        if (e.ts - idleTold < idleQuietMs) return null;
        idleTold = e.ts;
        const free = typeof d.free === 'number' ? d.free : 0, open = typeof d.queue_open === 'number' ? d.queue_open : 0;
        const kinds = isRow(d.agents) ? Object.entries(d.agents).filter(([, n]) => typeof n === 'number' && n > 0).map(([k, n]) => `${str(k, 32)} ${n}`) : [];
        const projects = Array.isArray(d.projects_with_free_agents) ? d.projects_with_free_agents.filter((p): p is string => typeof p === 'string').slice(0, 12).map((p) => str(p, 140)) : [];
        const where = d.any_project === true ? 'on nodes taking any project' : projects.length > 0 ? `on nodes choosing ${projects.join(', ')}` : 'on nodes choosing no project of the hub';
        const who = `${kinds.length > 0 ? `${kinds.join(', ')} ` : ''}${where}`;
        // Why open tasks wait though agents are free: what they require that no free node has.
        const notes = Array.isArray(d.notes) ? d.notes.filter((n): n is string => typeof n === 'string').slice(0, 4).map((n) => str(n, 120)) : [];
        return {
          text: `${head(e, 'hub.idle')}: ${free} agent${free === 1 ? '' : 's'} free (${who}), ${open === 0 ? 'queue empty' : `${open} open task${open === 1 ? '' : 's'} none of them may take`}${notes.length ? ` (${notes.join('; ')})` : ''}. `
            + 'Idle is fine: give only real backlog items that fit them, never more work on items in flight. kinetic_capacity says what they may take.',
          about: at.tasks,
        };
      }
      // Open work that waits on what free agents lack (a toolchain, a project nobody free chose): what is missing, and where.
      // Not a call for more work: the hub says it only while something open waits (Kinetic 1.2).
      case 'hub.low': {
        const deficit = typeof d.deficit === 'number' ? d.deficit : isRow(d.deficit) && typeof d.deficit.total === 'number' ? d.deficit.total : 0;
        if (deficit <= 0) return null;
        const free = typeof d.free === 'number' ? d.free : 0;
        // An older hub's "N more tasks wanted" asks for work to fill agents: left out.
        let lacks = Array.isArray(d.replenish) ? d.replenish.filter((r): r is string => typeof r === 'string' && !/\bwanted\b/i.test(r)).slice(0, 6).map((r) => str(r, 160)) : [];
        if (lacks.length === 0) {
          // Without the hub's words: the tools free nodes lack for open work.
          const nodes = Array.isArray(d.by_node) ? d.by_node.filter(isRow) : [];
          for (const n of nodes) {
            const missing = isRow(n.reasons) && isRow(n.reasons.missing_tools) ? Object.keys(n.reasons.missing_tools) : [];
            if (missing.length) lacks.push(`${str(n.name, 64) || str(n.pin, 64)} lacks ${missing.slice(0, 4).join(',')}`);
          }
          lacks = lacks.slice(0, 6);
        }
        // An older hub said this as a shortfall of work, with nothing open waiting: not told.
        if (lacks.length === 0) return null;
        return {
          text: `${head(e, 'hub.low')}: open work waits on what free agents lack (${free} free): ${lacks.join('; ')}. `
            + `Where it is the task's \`requires\` that is wrong, fix it (kinetic_instruct); where a node or a project's choice is missing, tell the owner. Do not add work to fill the agents; kinetic_capacity shows it by node and project (${at.tasks}).`,
          about: at.tasks,
        };
      }
      // What a pipeline rule opened on an item, or could not: the lead follows the tasks, and fixes a missing role.
      case 'rule.fired': {
        const repo = str(d.repo, 140), n = typeof d.number === 'number' ? d.number : '?';
        const url = str(d.url, 300) || itemUrl(repo, d.kind, d.number);
        const opened = Array.isArray(d.opened) ? d.opened.map((t) => str(t, 20)).filter((t) => t !== '').slice(0, 16) : [];
        const missing = Array.isArray(d.skipped) ? d.skipped.filter((x) => isRow(x) && x.reason === 'no-role').map((x) => str((x as Row).role, 32)) : [];
        const sha = str(d.head, 12);
        const parts = [
          opened.length ? `opened ${opened.map((t) => `task ${t} (${at.task(t)})`).join(', ')}` : '',
          missing.length ? `no role ${missing.join(', ')} for ${repo || 'the project'}: kinetic_role_define it, or fix the rule` : '',
        ].filter((x) => x !== '');
        if (parts.length === 0) return null;
        return {
          text: `${head(e, 'rule.fired')}: rule ${str(d.rule, 32) || id}${typeof d.project === 'string' ? ` of ${str(d.project, 140)}` : ''} on ${str(d.on, 80) || '?'} for ${repo}#${n}${sha ? ` at ${sha}` : ''} (${url}): ${parts.join('; ')}.`,
          about: at.tasks,
        };
      }
      // A pull request's merge picture changed (the hub computes it at the current head). Told only for Kinetic's own,
      // when it turns ready to merge or gains a blocker; about the projects, which the standing intention watches.
      case 'pr.status': {
        if (d.kinetic !== true) return null;
        const repo = str(d.repo, 140) || id.replace(/#\d+$/, '');
        const n = typeof d.number === 'number' ? d.number : Number(/#(\d+)$/.exec(id)?.[1] ?? NaN);
        if (repo === '' || !Number.isFinite(n)) return null;
        const was = isRow(d.was) ? d.was : null;
        const kinds = (v: unknown): string[] => (Array.isArray(v) ? v.map((k) => str(k, 40)).filter((k) => k !== '') : []);
        const added = kinds(d.added);
        const ready = d.ready_to_merge === true && was?.ready_to_merge !== true;
        if (!ready && added.length === 0) return null;
        const sha = str(isRow(d.head) ? d.head.sha : d.head, 40);
        const task = typeof d.task === 'string' || typeof d.task === 'number' ? str(d.task, 20) : '';
        const link = str(d.url, 300) || itemUrl(repo, 'pr', n);
        const ref = `pull request ${repo}#${n} "${str(d.title, 200)}" (${link}${task === '' ? '' : `; the result of task ${task}, ${at.task(task)}`})`;
        const look = `kinetic_pr_status {repo: "${repo}", number: ${n}}`;
        if (ready) {
          return {
            text: `${head(e, 'pr.status')}: ${ref} is ready to merge${sha ? ` at ${sha.slice(0, 12)}` : ''}: checks, reviews and roles pass at its head. `
              + `${look} shows it; merge it with kinetic_merge {repo: "${repo}", number: ${n}${sha ? `, sha: "${sha}"` : ''}} if the project's norms allow.`,
            about: at.projects,
          };
        }
        const blockers = Array.isArray(d.blockers) ? d.blockers.filter(isRow) : [];
        const detail = (k: string): string => { const b = blockers.find((x) => x.kind === k); const t = b === undefined ? '' : str(b.detail, 200); return t === '' ? k : `${k} (${t})`; };
        return {
          text: `${head(e, 'pr.status')}: ${ref} is blocked${sha ? ` at ${sha.slice(0, 12)}` : ''}${was?.ready_to_merge === true ? ', no longer ready to merge' : ''}: ${added.map(detail).join('; ')}. `
            + `${look} shows what blocks it and who works on it; clear it (kinetic_give a fix or revise, kinetic_update_branch, kinetic_republish).`,
          about: at.projects,
        };
      }
      // An issue's draft (Kinetic 1.2.1, topic items). Ready and rounds spent are the lead's to act on: always told.
      // Published and closed are set down quietly, about the item's room; the rest is not told.
      case 'draft.ready': case 'draft.asked': case 'draft.published': case 'draft.closed': {
        const repo = str(d.repo, 140) || id.replace(/#\d+$/, '');
        const n = typeof d.number === 'number' ? d.number : Number(/#(\d+)$/.exec(id)?.[1] ?? NaN);
        if (repo === '' || !Number.isFinite(n)) return null;
        const ref = `${repo}#${n}`, rev = str(d.revision, 10);
        const where = roomOfItem(repo, n);
        if (e.type === 'draft.ready') {
          const verdicts = Array.isArray(d.verdicts) ? d.verdicts.filter(isRow).slice(0, 8).map((v) => `${str(v.role, 32)} ${str(v.verdict, 20) || str(v.state, 20) || '?'}${v.task === undefined ? '' : ` (task ${str(v.task, 20)})`}`) : [];
          return {
            text: `${head(e, 'draft.ready')}: the draft for ${ref} revision ${rev || '?'} is ready${verdicts.length ? ` (${verdicts.join(', ')})` : ''}${typeof d.pull_url === 'string' ? `; it goes to ${str(d.pull_url, 300)}` : ''}. `
              + `Publish it with kinetic_draft_publish {repo: "${repo}", number: ${n}, why}, or say why not in ${where}.`,
          };
        }
        if (e.type === 'draft.asked') {
          return {
            text: `${head(e, 'draft.asked')}: the draft for ${ref} spent its writer rounds; a person decides now (question ${str(d.question, 20) || '?'} in ${str(d.room, 140) || where}, to its maintainers and the operators). `
              + `Give no more writers to it; publish what is approved (kinetic_draft_status) or wait for their answer.`,
          };
        }
        if (e.type === 'draft.published') return { text: `${head(e, 'draft.published')}: the draft for ${ref} revision ${rev || '?'} was published as a ${d.kind === 'commit' ? 'commit' : 'pull request'}: ${str(d.url, 300)}`, about: at.room(where) };
        return { text: `${head(e, 'draft.closed')}: the draft for ${ref} was closed (${str(d.why, 60) || 'closed'}).`, about: at.room(where) };
      }
      case 'task.stale': return { text: `${head(e, 'task.stale')}: task ${id} was done for ${str(d.ref, 12) || 'an older head'}; ${str(d.repo, 140)}#${str(d.number, 20)} has moved on to ${str(d.head, 12) || 'a new head'}: its result is stale (${at.task(id)}).`, about: at.task(id) };
      // Journal entries, checkpoints, usage, assignments to nodes, priorities, rule.defined and the rest: not told.
      default: return null;
    }
  };
}

/** MCP over HTTP, as a lead token calls it: one JSON-RPC request a call, no session. */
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
    if (r.status === 401) throw new Error('the hub does not know the lead\'s token: the owner makes one with `kinetic-hub token create lead --lead` and gives it with ./one setup kinetic-brain');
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

/** The intention that has the lead watch the whole hub: its tasks, approvals, and every project's issues and pull requests, those that join later too. */
export function watching(origin: string): string {
  const at = board(origin);
  return `Coordinate the Kinetic hub: tasks ${at.tasks}, approvals ${at.waiting}, projects and their issues and pull requests ${at.projects}`;
}

/** What the lead is told the first time its kit reaches a hub. */
export function connectedLine(origin: string, seq: number, name: string | null): string {
  const at = board(origin);
  return `Kinetic #${seq} hub.connected: you are now the lead of the Kinetic hub ${origin}${name === null ? '' : `, by its token "${name}"`}, and run it: every kinetic_ tool is yours. `
    + `What is for you (@lead, @brain on older hubs) or answers your messages and questions, and a task's pull request merged or closed, always reaches you. New and failing tasks, and agents free with nothing to take, are told about ${at.tasks}, approval requests about ${at.waiting}, `
    + `every project's new issues and pull requests, their digests and the talk on them about ${at.projects}, and what happens to one task about ${at.task('ID')}: `
    + `they wake you only while an open intention of yours names those addresses. To watch it all, hold one such as "${watching(origin)}". `
    + `What happened before now is in the hub's log (kinetic_events, kinetic_tasks, kinetic_items). `
    + `Before anything else, read kinetic_guide whole and \`know\` it as how you lead this hub: drafts and the ready gate, roles and instructions, real work only, asking people. `
    + `It replaces anything you knew of Kinetic before; read it again when the hub's version changes.`;
}

export interface Status { hub: string | null; connected: boolean; lead: string | null; seq: number; since: string | null; trouble: string | null }

export interface ConnectionOptions {
  core: Core;
  /** The hub's origin, for the board's addresses: https. */
  origin: () => string | null;
  /** Where the hub is reached: its origin, unless a test puts it elsewhere. */
  endpoint: () => string | null;
  token: () => string | null;
  /** One task without its journal, for what the reader looks up. */
  task: (id: string) => Promise<TaskView | null>;
  /** The live task on an issue or pull request, for what the reader looks up. */
  live?: (repo: string, number: number) => Promise<TaskView | null>;
  /** Whether a comment is the lead's own. */
  mine?: (repo: string, number: number, text: string) => boolean;
  /** How long after an idle line the next is held back (IDLE_QUIET_MS). */
  idleQuietMs?: number;
  WebSocket?: typeof WebSocket;
  /** Waits before connecting again: the first, doubled each time to the last. */
  backoff?: { min: number; max: number };
  /** How long after the last event the cursor is set down, when nothing was told meanwhile. */
  settleMs?: number;
  /** How long small changes of items are gathered before their digest is told, and how many at most. */
  digestMs?: number;
  digestMax?: number;
}

/**
 * The bus, as the lead's sensor holds it: one socket, authenticated with the token, subscribed from
 * where it read last, and opened again after any loss, waiting longer each time it fails.
 */
export function connection(o: ConnectionOptions) {
  const line = o.core.line();
  const cursors = o.core.notes(CURSOR_KIND), postedNotes = o.core.notes(POSTED_KIND);
  const min = o.backoff?.min ?? 1000, max = o.backoff?.max ?? 60_000, settleMs = o.settleMs ?? 10_000;
  const digestMs = o.digestMs ?? 120_000, digestMax = o.digestMax ?? 30;
  const status: Status = { hub: null, connected: false, lead: null, seq: 0, since: null, trouble: null };
  let stopped = true, ws: WebSocket | null = null, wait = min;
  let retry: ReturnType<typeof setTimeout> | undefined, settle: ReturnType<typeof setTimeout> | undefined;
  /** The highest seq taken off the bus, and the highest dealt with and so safe to set down. */
  let queued = 0, done = 0, noted = 0;
  let chain: Promise<void> = Promise.resolve();
  let hub = '', told = new Set<number>(), looked = false;
  const posted = new Set<number>(), requests = new Set<number>();
  let read: ((e: HubEvent) => Promise<Told | null>) | null = null;
  let failing = '';
  /** Small changes of items not told yet, by project, in the order they came; the cursor is held before the first. */
  const gathered = new Map<string, { seq: number; text: string }[]>();
  let gatheredFrom = 0, gatheredCount = 0;
  let digestTimer: ReturnType<typeof setTimeout> | undefined;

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
      // A digest covers a stretch of the log: what of it was gathered was told then, and the rest was told by itself.
      for (let seq = Number(m[1]); seq <= Number(m[2] ?? m[1]); seq++) told.add(seq);
      if (t.text.startsWith(`Kinetic #${m[1]} approval.request`)) requests.add(Number(m[1]));
    }
    read = reader({ origin, self: () => status.lead, posted, requests, task: o.task, ...(o.live ? { live: o.live } : {}), ...(o.mine ? { mine: o.mine } : {}), ...(o.idleQuietMs !== undefined ? { idleQuietMs: o.idleQuietMs } : {}) });
    status.hub = origin; status.seq = done; status.since = noted > 0 ? String(noted) : null;
  }
  function note(): void {
    if (settle !== undefined) { clearTimeout(settle); settle = undefined; }
    // What is gathered and not told yet is read again after a restart: the cursor stays before it.
    const safe = gatheredCount > 0 ? Math.min(done, gatheredFrom - 1) : done;
    if (safe <= noted || hub === '') return;
    try { cursors.put({ hub, seq: safe }); noted = safe; } catch { /* set down at the next one */ }
  }
  /** Tells what was gathered: one line a project, about its board, each marked with the stretch of the log it covers. */
  function digest(): void {
    if (digestTimer !== undefined) { clearTimeout(digestTimer); digestTimer = undefined; }
    if (gatheredCount === 0) return;
    const at = board(hub);
    for (const [repo, entries] of gathered) {
      const first = entries[0]!.seq, last = entries.at(-1)!.seq;
      const shown = entries.slice(-12);
      line.emit(`Kinetic #${first}${last === first ? '' : `-${last}`} items.digest: ${entries.length} change${entries.length === 1 ? '' : 's'} in ${repo} (${at.project(repo)}):\n`
        + shown.map((x) => `- ${x.text}`).join('\n') + (entries.length > shown.length ? `\n- and ${entries.length - shown.length} more; kinetic_items {repo: "${repo}"} lists them` : ''), { about: at.projects });
      for (const x of entries) told.add(x.seq);
    }
    gathered.clear(); gatheredCount = 0; gatheredFrom = 0;
    note();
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
      if (said !== null && said.digest !== undefined) {
        const entries = gathered.get(said.digest) ?? [];
        if (entries.length === 0) gathered.set(said.digest, entries);
        entries.push({ seq: e.seq, text: said.text });
        if (gatheredCount++ === 0) { gatheredFrom = e.seq; digestTimer = setTimeout(() => { chain = chain.then(digest); }, digestMs); }
        if (gatheredCount >= digestMax) digest();
      } else if (said !== null) {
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
      let topics = TOPICS;
      for (;;) {
        let r: unknown;
        try { r = await ask('subscribe', since === undefined ? { topics } : { topics, since }); } catch (err) {
          // A hub older than a topic (capacity, rules) names it in its refusal: followed without it.
          const refused = err instanceof Error ? OPTIONAL_TOPICS.filter((t) => topics.includes(t) && new RegExp(`\\b${t}\\b`).test(err.message)) : [];
          if (refused.length > 0) { topics = topics.filter((t) => !refused.includes(t)); continue; }
          throw err;
        }
        const seq = isRow(r) && typeof r.seq === 'number' ? r.seq : 0;
        // A first look: what lies in the log is the past, and the lead is told of what comes after.
        if (since === undefined) {
          looked = true; queued = Math.max(queued, seq);
          chain = chain.then(() => {
            done = Math.max(done, seq); status.seq = done;
            // Said once for a hub, ever: what the lead is now, and what wakes it.
            if (!told.has(seq)) { line.emit(connectedLine(hub, seq, status.lead)); told.add(seq); }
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
            status.lead = isRow(who) && typeof who.name === 'string' ? who.name : null;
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
      else if (ev.code === 4001) trouble('the hub refuses the lead\'s token');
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
        if (digestTimer !== undefined) { clearTimeout(digestTimer); digestTimer = undefined; }
        ws?.close();
        ws = null;
        void chain.then(() => {
          note();
          // What was gathered is not told now: the cursor stayed before it, and a start reads it again from there.
          if (gatheredCount > 0) { gathered.clear(); gatheredCount = 0; gatheredFrom = 0; hub = ''; }
        });
      };
    },
    /** Resolves when every event taken so far was dealt with: for tests. */
    settled: (): Promise<void> => chain,
    /** Tells what was gathered now, without waiting: for tests. */
    digest: (): Promise<void> => (chain = chain.then(digest)),
  };
}
