// A Kinetic hub, as its lead reaches it: the bus (wss://HUB/bus/v1, JSON-RPC over one WebSocket) for
// what happens, and MCP (https://HUB/mcp, JSON-RPC over HTTP) for what the lead asks and does. Both
// with the lead's token, which goes to the hub and nowhere else and is never told to the agent. The lead
// was called the brain before Kinetic 1.2: on the wire its messages still carry from.kind "brain" and
// messages for it for: "brain" in 1.2, so both "brain" and "lead" are read everywhere.
//
// What happens is told on the kit's plain line (teneral's body/kit-core.ts). The hub watches every event and
// does the routine itself (auto-fill from the backlog, pipeline rules, rounds); the lead is woken only for
// what needs its judgement, and every wake costs a whole request. So:
//
//   - woken (no address, so whatever the lead's intentions name), gathered for a short while after the first
//     (wakeMs: the setting wake_seconds, 90 s by default) and told as one line, so a burst is one turn:
//     a message for the lead (data.for, @lead or @brain, an answer to its message or its kinetic_ask), a
//     GitHub comment or review that calls @lead, an approval request an agent waits on, a draft out of
//     writer rounds (draft.asked), the default branch red (project.ci_failed), a pull request of Kinetic's
//     turning ready to merge (pr.status), a task abandoned or stumbling again and again (two failures, or
//     three releases), and hub.underused when it asks (Kinetic 1.8: ask): what free agents could do next,
//     asked again by the hub until the lead has answered each entry. A hub before 1.8 does not ask: the entries
//     it left to the lead (not_autofilled lead-decides, overlaps or failed) wake it, each told once;
//   - other ready pull requests concern their GitHub URL. Routine events are logged under https://HUB/log/...
//     (the board address it concerns, below /log), which nothing names unless the lead writes it out. New
//     issues and pull requests (the hub triages them), checks, blockers, draft.ready on a hub that publishes it itself, tasks opened, done or
//     released once, results, idle and low capacity, hub.underused that does not ask, hub.used, action.autofill, rules
//     that fired, holds. Updates, closings and checks no task waits on are gathered into one digest a project.
//
// Journal entries, checkpoints, usage, nodes and the lead's own messages and comments are not told at all.

import { delivery } from './answers';
import { entryLine } from './brief';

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
/** MARK at the beginning of any line, with the kind of event after it. */
const MARKS = /^Kinetic #(\d+)(?:-(\d+))? ([\w.]+)(?:: \[seq (\d+(?:,\d+)*)\])?/gm;
/** The bus topics the lead follows: tasks, rooms, projects, the projects' issues and pull requests, what became of tasks' pull requests, what agents are free for, and what its pipeline rules opened. Not nodes, roles or the rest. */
export const TOPICS = ['tasks', 'rooms', 'projects', 'items', 'results', 'capacity', 'rules'];
/** Topics an older hub refuses (capacity before hub.idle, rules before pipeline rules): the rest is followed without them. */
const OPTIONAL_TOPICS = ['capacity', 'rules'];
/** How long what wakes the lead is gathered after the first of it: a burst is one turn, not one each. */
export const WAKE_MS = 90_000;
/** How soon a person who wrote to the lead has it woken: they wait in a conversation, so not the whole window. */
export const SOON_MS = 5_000;
/** How long after an idle line the next is held back, by the events' time. */
export const IDLE_QUIET_MS = 10 * 60_000;
/** How long after the lead was told of open follow-ups beside free agents it is told of the same ones again, by the events' time: as the hub asks again about its backlog. */
export const FOLLOW_UPS_MS = 60 * 60_000;

type Row = Record<string, unknown>;
export interface HubEvent { seq: number; ts: number; type: string; subject: string; data: Row }
/** Woken: a line for the lead, gathered with the others of a short while (`wake`). Set down: a line and its quiet address (`about`, normally below /log); or, with `digest` (a project, OWNER/REPO), one entry of that project's digest, told later with the rest. */
export interface Told { text: string; wake?: boolean; soon?: boolean; about?: string; digest?: string; ask?: CapacityAsk; loss?: string }

const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown, max = 200): string => (typeof v === 'string' ? v : typeof v === 'number' ? String(v) : '').slice(0, max);
/** Someone else's words, clipped and set apart so that they are not taken for the kit's own. */
const quoted = (text: unknown, max = 2000): string => {
  const s = typeof text === 'string' ? text : '';
  const clipped = s.length > max ? `${s.slice(0, max)} [...]` : s;
  return clipped.split('\n').map((l) => `> ${l}`).join('\n');
};

// lead-actions.ts emits an opening, optionally creates the item room, then posts
// the note in the same write. Never infer the episode from wording or task alone.
interface NodeOpening { id: number; noteSeq: number; key: string; room: string; text: string }
function nodeOpening(e: HubEvent): NodeOpening | undefined {
  const { reason, owner, key, repo, number, next, task } = e.data;
  if (e.type !== 'hub.actionable' || (reason !== 'update-stalled' && reason !== 'no-eligible-node')
    || owner !== 'lead' || typeof key !== 'string' || !key || typeof next !== 'string' || !next
    || !Number.isSafeInteger(e.seq) || e.seq <= 0 || typeof repo !== 'string'
    || typeof task !== 'number' || !Number.isSafeInteger(task) || task <= 0
    || typeof number !== 'number' || !Number.isSafeInteger(number) || number <= 0
    || e.subject !== `item:${repo.toLowerCase()}#${number}`) return;
  // [item, reason, head, draft, revision, task, plan, stamp] in lead-actions.ts.
  let parts: unknown;
  try { parts = JSON.parse(key); } catch { return; }
  if (!Array.isArray(parts) || parts.length !== 8 || parts[0] !== e.subject || parts[1] !== reason || parts[5] !== task) return;
  const room = roomOfItem(repo, number);
  if (!itemOfRoom(room)) return;
  return { id: e.seq, noteSeq: e.seq + 1, key, room, text: `@lead ${repo}#${number}: ${reason}. ${next} See lead_actions #${e.seq}.` };
}

function nodeNote(e: HubEvent, opening: NodeOpening): boolean {
  const d = e.data;
  return e.seq === opening.noteSeq && e.type === 'room.message' && e.subject === opening.room && d.action === opening.id
    && isRow(d.from) && d.from.kind === 'brain' && d.from.name === 'hub' && Object.keys(d.from).length === 2
    && d.kind === 'note' && d.for === 'brain' && d.text === opening.text
    && Array.isArray(d.mentions) && d.mentions.length === 1 && d.mentions[0] === 'lead'
    && Object.keys(d).every(k => ['from', 'kind', 'mentions', 'for', 'action', 'text'].includes(k));
}

interface CapacityAsk { free: number; top: Row[]; again: number }

function capacityText(seq: number, { free, top, again }: CapacityAsk): string {
  return `Kinetic #${seq} hub.underused: ${free} free agent${free === 1 ? '' : 's'} wait on you. ${top.length} backlog entr${top.length === 1 ? 'y has' : 'ies have'} no answer from you${again > 0 ? ` (${again} asked before)` : ''}:\n${top.slice(0, 30).map((x) => `- ${entryLine(x)}`).join('\n')}\n`
    + 'Answer each now; the hub asks again until you have. Give it: kinetic_give {repo, number, role: next_role, why} with instructions and context (step round: kinetic_draft_round {repo, number, from, why}). '
    + 'Not yet: kinetic_backlog_decide, defer, until what it waits for ("#12" that it overlaps, or a time); the hub brings it back then. Not at all: skip, with why. A person\'s to decide: kinetic_ask. '
    + 'Choose by what matters most; several at once if they are independent. Never more work on items in flight.';
}

/** An opening names a role, not a backlog step. Require one candidate in this ask,
 * and only direct steps whose role identifies the work (not rounds or relooks). */
function openedEntry(top: Row[], d: Row): number {
  if (d.parent != null || d.round != null || d.draft != null || d.revision != null || (d.role !== 'triage' && d.role !== 'fix')
    || typeof d.repo !== 'string' || !/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(d.repo)
    || typeof d.number !== 'number' || !Number.isSafeInteger(d.number) || d.number <= 0) return -1;
  const repo = d.repo.toLowerCase();
  let found = -1;
  for (const [i, x] of top.entries()) {
    if (typeof x.repo !== 'string' || x.repo.toLowerCase() !== repo || x.number !== d.number || x.next_role !== d.role) continue;
    if (found !== -1 || x.step !== d.role || x.parent != null || x.round != null || x.draft != null || x.revision != null) return -1;
    if (x.kind != null && d.kind != null && x.kind !== d.kind) return -1;
    found = i;
  }
  return found;
}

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
    /** Where what is set down quietly is told about: the board address below /log, which no intention names by itself. */
    log: (address: string) => (address.startsWith(origin) ? `${origin}/log${address.slice(origin.length)}` : `${origin}/log`),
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

/** hub.underused entries the hub leaves to the lead: what it may not decide, paths that touch live work, a give that failed. */
export const EXCEPTIONS = new Set(['lead-decides', 'overlaps', 'failed']);

/**
 * How a check ended, as `item.checks` and `result.checks` carry it: the hub puts the check in a row of its own (`check`: its name and
 * conclusion) and says beside it how all the checks of that head stand (`checks`). One that passed is not a head that passed, so both
 * are told. Read at the top level alone, every outcome was "?": all 312 a lead was told by 17 Dec 2026.
 */
export function checked(d: Row): { result: string; text: string } {
  const check = isRow(d.check) ? d.check : d;
  const name = str(check.name, 100), all = str(d.checks, 40);
  const result = str(check.conclusion, 40) || str(check.state, 40) || 'unknown';
  return { result, text: `${name === '' ? 'checks' : `check ${name}`} ended ${result}${all === '' ? '' : `; all its checks: ${all}`}` };
}

/**
 * What one hub event is to the lead: woken (`wake`), set down quietly (a PR URL, an address below /log, or a digest
 * entry), or null for what is not told at all. A pure reading of the event, but for the task it looks up
 * when a task stumbles, and what it remembers so as not to say one thing twice.
 */
export function reader(o: ReaderOptions): (e: HubEvent) => Promise<Told | null> {
  // Reader-local routing metadata only. Eviction or restart leaves the history unknown.
  const handoffs = new Map<string, { seq: number; attempt: number; to: string }>();
  const at = board(o.origin);
  const head = (e: HubEvent, what: string): string => `Kinetic #${e.seq} ${what}`;
  const wake = (text: string): Told => ({ text, wake: true });
  const quiet = (text: string, about: string): Told => ({ text, about: at.log(about) });
  /** Whether agents sit idle as last told (until hub.busy), and when that was last told. */
  let idle = false, idleTold = -Infinity, followUpsTold = -Infinity;
  const idleQuietMs = o.idleQuietMs ?? IDLE_QUIET_MS;
  /** hub.underused entries the lead was woken for, by OWNER/REPO#N step: each once. */
  const woken = new Set<string>();
  const taskLine = (t: TaskView | null, id: string): string => {
    if (t === null) return `task ${id} (${at.task(id)})`;
    const item = itemUrl(t.repo, t.kind, t.number);
    return `task ${id}, ${t.role ?? '?'} of ${t.repo ?? '?'}#${t.number ?? '?'} "${str(t.title, 200)}" (${at.task(id)}${item ? `; ${item}` : ''})`;
  };
  const repoNumber = (d: Row, subject: string): { repo: string; n: number } | null => {
    const repo = str(d.repo, 140) || subject.replace(/#\d+$/, '');
    const n = typeof d.number === 'number' ? d.number : Number(/#(\d+)$/.exec(subject)?.[1] ?? NaN);
    return repo === '' || !Number.isFinite(n) ? null : { repo, n };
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
          // An agent stands still until someone decides: the lead's to judge.
          o.requests.add(e.seq);
          const t = task === null ? null : await o.task(task);
          return wake(`${head(e, 'approval.request')}: ${speaker(from)} asks a person to approve before it goes on, request ${e.seq} in ${room}; ${task === null ? '' : taskLine(t, task)}.\n${quoted(d.text, 1000)}\n`
            + `Decide it with kinetic_decide {request: ${e.seq}, decision: "approve" | "deny", text} if you can judge it; a maintainer or an operator may decide it on the board (${at.waiting}).`);
        }
        const replied = seqReplied !== null && o.posted.has(seqReplied);
        const where = `${room} (${at.room(room)})`;
        // The hub says whom a message is for (data.for, src/hub/rooms.ts); a hub without it, by the mentions.
        const named = mentionsLead(mentions);
        // A question to @operators or @maintainers that comes to the lead first (Kinetic 1.9): people get it when the time is over.
        if (typeof d.lead_until === 'number') {
          const t = task === null ? null : await o.task(task);
          const choices = Array.isArray(d.options) ? d.options.map((x) => str(isRow(x) ? x.label : x, 200)).filter((x) => x !== '') : [];
          return wake(`${head(e, 'room.message')}: ${speaker(from)} asks ${mentions.map((m) => `@${str(m, 40)}`).join(' and ')} in ${where}; it is yours first, message ${e.seq}${task === null ? '' : `, ${taskLine(t, task)}`}:\n${quoted(d.text)}\n`
            + (choices.length ? `Options: ${choices.map((c) => `"${c}"`).join(', ')}. ` : '')
            + `Answer what is decided, written or technical with kinetic_post {room: "${room}", reply_to: ${e.seq}, kind: "answer"${choices.length ? ', choice' : ''}}. What is a person's to decide, put to them with kinetic_ask {who, text, room: "${room}", passes: ${e.seq}}: short, with options and the one you recommend; their answer answers both. Unanswered, it reaches them as it is at ${new Date(d.lead_until).toISOString().slice(11, 16)} UTC.`);
        }
        if (isLead(d.for) || named || replied) {
          const how = replied ? `answers your message ${seqReplied}` : named ? 'mentions @lead' : 'writes to you (no agent or person is there to answer)';
          const t = task === null ? null : await o.task(task);
          const over = t !== null && typeof t.state === 'string' && !LIVE.has(t.state);
          const told = wake(`${head(e, 'room.message')}: ${speaker(from)} ${how} in ${where}, a ${kind}, message ${e.seq}:\n${quoted(d.text)}\n`
            + (over ? `This is the thread of task ${task}, which is ${t.state}: answer about its result (kinetic_task ${task}: attempts, outcome, its pull request). ` : '')
            + `Answer in the room with kinetic_post {room: "${room}", reply_to: ${e.seq}${kind === 'question' ? ', kind: "answer"' : ''}}.`);
          // A person waits for the answer, on the board (Kinetic 1.11 shows them the lead at work): woken soon.
          return from.kind === 'person' ? { ...told, soon: true } : told;
        }
        const about = task === null ? at.room(room) : at.task(task);
        if (kind === 'approval.reply') return quiet(`${head(e, 'approval.reply')}: ${speaker(from)} ${d.decision === 'approve' ? 'approved' : 'denied'} request ${str(d.reply_to, 20)} in ${where}.\n${quoted(d.text, 500)}`, about);
        return quiet(`${head(e, 'room.message')}: ${speaker(from)} in ${where}, a ${kind}, message ${e.seq}${seqReplied === null ? '' : `, answering ${seqReplied}`}:\n${quoted(d.text, 1000)}`, about);
      }
      case 'task.opened': {
        const item = itemUrl(d.repo, d.kind, d.number);
        const what = `${str(d.role, 32)} of ${str(d.repo)}#${str(d.number, 20)} "${str(d.title, 300)}"`;
        if (typeof d.parent === 'string') return quiet(`${head(e, 'task.opened')}: task ${id}, ${what}, split off task ${d.parent} by its agent (${at.task(id)}).`, at.task(d.parent));
        return quiet(`${head(e, 'task.opened')}: new task ${id}, ${what}${typeof d.origin === 'string' ? `, given by ${str(d.origin, 40)}` : ''} (${at.task(id)}; ${item}).`, at.tasks);
      }
      case 'task.released': {
        const reason = str(d.reason, 32);
        const detail = typeof d.detail === 'string' && d.detail !== '' ? `\n${quoted(d.detail, 500)}` : '';
        if (reason === 'cancelled' || reason === 'handoff') return quiet(`${head(e, 'task.released')}: task ${id} attempt ${str(d.attempt, 10)} ended: ${reason}.${detail}`, at.task(id));
        // A task that stumbles again and again is the lead's to look at: by the attempts up to this one.
        const t = await o.task(id);
        const upTo = (t?.attempts ?? []).filter((a) => typeof d.attempt !== 'number' || a.n <= d.attempt);
        const failed = upTo.filter((a) => a.outcome === 'failed').length;
        const released = upTo.filter((a) => a.outcome === 'failed' || a.outcome === 'lost' || a.outcome === 'yield').length;
        const repeated = failed >= 2 || released >= 3;
        const count = t === null ? '' : ` (${failed} failed, ${released} released of ${upTo.length} attempts so far)`;
        let recovery = '';
        if (reason === 'lost') {
          const h = handoffs.get(id);
          const route = h && h.seq < e.seq && typeof d.attempt === 'number' && h.attempt < d.attempt
            ? `Last observed handoff (#${h.seq}, attempt ${h.attempt}): to ${h.to}.`
            : 'Prior handoff unknown.';
          recovery = `\nThe hub released the task after losing contact; the attempt may still finish. ${route} Journal and checkpoint availability are unverified. Recovery of prior evidence in the next agent's first prompt is also unverified, even on reassignment.`;
        }
        const text = `${head(e, 'task.released')}: ${taskLine(t, id)}, attempt ${str(d.attempt, 10)} ${reason === 'failed' ? 'failed' : `was released: ${reason}`}${count}.${detail}${recovery}`;
        return repeated
          ? { ...wake(`${text}\nIt keeps stumbling: kinetic_task shows its journal and thread; clearer instructions with context (kinetic_instruct), what it requires on a node, or cancelling it may serve.`), ...(reason === 'lost' ? { loss: text } : {}) }
          : quiet(text, at.task(id));
      }
      case 'task.abandoned': {
        const t = await o.task(id);
        return wake(`${head(e, 'task.abandoned')}: ${taskLine(t, id)} was abandoned after ${str(d.failures, 10)} failures. kinetic_task shows why; kinetic_reopen puts it back in the queue once what failed is fixed (instructions, requires, the role), or leave it and say why in its room.`);
      }
      case 'task.waiting': {
        const request = typeof d.request === 'number' ? d.request : null;
        if (request !== null && o.requests.has(request)) return null;
        return quiet(`${head(e, 'task.waiting')}: task ${id} waits again on approval request ${request ?? '?'} (${at.task(id)}); kinetic_waiting lists what waits.`, at.waiting);
      }
      case 'task.resumed': return quiet(`${head(e, 'task.resumed')}: task ${id} goes on: request ${str(d.request, 20)} was ${d.decision === 'approve' ? 'approved' : d.decision === 'deny' ? 'denied' : 'decided'}.`, at.task(id));
      case 'task.done': return quiet(`${head(e, 'task.done')}: task ${id} is done${typeof d.verdict === 'string' ? `, verdict ${str(d.verdict, 20)}` : ''}${Array.isArray(d.contributors) && d.contributors.length > 0 ? `, by ${d.contributors.map((c) => `@${str(c, 39)}`).join(', ')}` : ''} (${at.task(id)}).`, at.task(id));
      case 'task.published': return quiet(`${head(e, 'task.published')}: task ${id} published a ${str(d.kind, 32) === 'pull_request' ? 'pull request' : 'comment'}: ${str(d.url, 300)}`, at.task(id));
      case 'task.cancelled': return quiet(`${head(e, 'task.cancelled')}: task ${id} was cancelled: ${str(d.reason, 300)}.`, at.task(id));
      case 'task.superseded': return quiet(`${head(e, 'task.superseded')}: task ${id} was superseded by task ${str(d.by, 20)} (a new push).`, at.task(id));
      case 'task.reopened': return quiet(`${head(e, 'task.reopened')}: task ${id} was reopened (it was ${str(d.from, 32)}).`, at.task(id));
      case 'task.handoff': {
        handoffs.delete(id);
        if (typeof d.attempt === 'number' && Number.isSafeInteger(d.attempt) && d.attempt > 0
          && typeof d.to === 'string' && /^(queue|agent:[A-Za-z0-9._-]{1,128})$/.test(d.to)) {
          handoffs.set(id, { seq: e.seq, attempt: d.attempt, to: d.to });
          if (handoffs.size > 256) handoffs.delete(handoffs.keys().next().value!);
        }
        return quiet(`${head(e, 'task.handoff')}: task ${id} was handed on by @${str(d.from, 39)} to ${str(d.to, 140)}.${typeof d.note === 'string' ? `\n${quoted(d.note, 500)}` : ''}`, at.task(id));
      }
      case 'task.started': return quiet(`${head(e, 'task.started')}: task ${id} was taken by @${str(d.login, 39) || '?'}'s agent, attempt ${str(d.attempt, 10)}.`, at.task(id));
      case 'task.stale': return quiet(`${head(e, 'task.stale')}: task ${id} was done for ${str(d.ref, 12) || 'an older head'}; ${str(d.repo, 140)}#${str(d.number, 20)} has moved on to ${str(d.head, 12) || 'a new head'}: its result is stale (${at.task(id)}).`, at.task(id));
      case 'project.added': return quiet(`${head(e, 'project.added')}: ${id} joined the hub (https://github.com/${id}; ${at.room(`#${id}`)}).`, at.projects);
      case 'project.removed': return quiet(`${head(e, 'project.removed')}: ${id} left the hub; its live tasks were cancelled.`, at.projects);
      // The default branch went red at a commit (Kinetic 1.4, projects that watch their CI): nothing opens by itself.
      case 'project.ci_failed': {
        const repo = str(d.repo, 140) || id;
        const failing = Array.isArray(d.failing) ? d.failing.map((f) => str(f, 80)).filter((f) => f !== '').slice(0, 6) : [];
        return wake(`${head(e, 'project.ci_failed')}: the default branch${typeof d.branch === 'string' ? ` ${str(d.branch, 100)}` : ''} of ${repo} is red at ${str(d.sha, 12) || '?'}${failing.length ? ` (${failing.join(', ')})` : ''}; `
          + `the hub asked its maintainers and the operators${typeof d.question === 'number' ? ` (question ${d.question} in #${repo.toLowerCase()})` : ''}. `
          + `Find what broke it (kinetic_prs_status, kinetic_events: a recent merge). If Kinetic's work did, give a fix on its issue (kinetic_give, why: the red commit) and kinetic_hold what would land on top; otherwise leave it to the people asked. Never fix it yourself.`);
      }
      case 'item.opened': case 'item.updated': case 'item.closed': case 'item.commented': case 'item.reviewed': case 'item.checks': {
        const rn = repoNumber(d, id);
        if (rn === null) return null;
        const { repo, n } = rn;
        const pr = d.kind === 'pr' || d.kind === 'pull_request';
        const link = str(d.url, 300) || itemUrl(repo, pr ? 'pr' : 'issue', n);
        const ref = `${pr ? 'pull request' : 'issue'} ${repo}#${n} "${str(d.title, 200)}" (${link})`;
        const labels = labelsOf(d.labels);
        const author = str(d.author, 39) || str(d.login, 39);
        const by = author === '' ? 'someone' : `@${author}`;
        const what = e.type.slice('item.'.length);
        const text = typeof d.excerpt === 'string' ? d.excerpt : typeof d.text === 'string' ? d.text : typeof d.body === 'string' ? d.body : '';
        if (what === 'opened' && (typeof d.task === 'number' || typeof d.task === 'string')) {
          // A pull request a task published: its task tells of it.
          return quiet(`${head(e, 'item.opened')}: ${ref} was opened for task ${str(d.task, 20)} (${at.task(str(d.task, 20))}).`, at.task(str(d.task, 20)));
        }
        // New issues and pull requests are the hub's to triage (auto-fill): set down, for the lead to read when it looks.
        if (what === 'opened') {
          return quiet(`${head(e, 'item.opened')}: ${by} opened ${ref}${labels.length > 0 ? `, labelled ${labels.join(', ')}` : ''}.${text === '' ? '' : `\n${quoted(text, 1000)}`}`, at.projects);
        }
        if (what === 'commented' && (d.brain === true || d.lead === true || o.mine?.(repo, n, text) === true)) return null;
        const calls = (what === 'commented' || what === 'reviewed') && /(^|[^\w-])@(lead|brain|coordinator)\b/i.test(text);
        const t = typeof d.task === 'number' || typeof d.task === 'string' ? await o.task(String(d.task)) : calls ? await (o.live?.(repo, n) ?? Promise.resolve(null)) : null;
        const live = t !== null && (t.state === undefined || LIVE.has(t.state)) ? t : null;
        const on = live === null ? '' : `, which task ${live.id}${live.role ? ` (${live.role})` : ''} works on (${at.task(live.id)})`;
        if (what === 'commented' || what === 'reviewed') {
          const verdict = what === 'reviewed' ? ` (${str(d.state, 40).toLowerCase().replace(/_/g, ' ') || 'reviewed'})` : '';
          const line = `${head(e, `item.${what}`)}: ${by} ${what === 'reviewed' ? 'reviewed' : 'commented on'} ${ref}${verdict}${on}:\n${quoted(text, 1500)}`;
          // Someone on GitHub calls the lead: woken. Other talk is set down, by its task, or gathered.
          if (calls) return wake(`${line}\nkinetic_comment {repo: "${repo}", number: ${n}, text} answers on GitHub${live === null ? '' : `; kinetic_post {room: "#task/${live.id}"} tells its agent`}.`);
          if (live !== null) return quiet(line, at.task(live.id));
          const said = text.replace(/\s+/g, ' ').trim();
          return { text: `#${n} "${str(d.title, 80)}" ${what === 'reviewed' ? `reviewed${verdict}` : 'commented'} by ${by}${said === '' ? '' : `: ${said.length > 160 ? `${said.slice(0, 160)} [...]` : said}`}`, digest: repo };
        }
        if (what === 'checks') {
          const c = checked(d);
          if (live !== null && /fail|error|timed_out|cancel|action_required/i.test(c.result)) return quiet(`${head(e, 'item.checks')}: ${ref}${on}: ${c.text}.`, at.task(live.id));
          return { text: `#${n} ${c.text}${live === null ? '' : ` (task ${live.id})`}`, digest: repo };
        }
        if (what === 'closed') {
          const how = d.merged === true ? 'merged' : 'closed';
          // Who closed or merged it, which is seldom who wrote it; left out where the hub does not say.
          const actor = str(d.by, 39);
          const whom = actor === '' ? '' : ` by @${actor}`;
          if (live !== null) return quiet(`${head(e, 'item.closed')}: ${ref} was ${how}${whom}${on}.`, at.task(live.id));
          return { text: `#${n} "${str(d.title, 80)}" ${how}${whom}`, digest: repo };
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
          return quiet(`${head(e, e.type)}: ${whose} was ${merged ? 'merged' : 'closed without merging'}${author === '' ? '' : ` by @${author}`}.${text === '' ? '' : `\n${quoted(text, 800)}`}`, at.task(task));
        }
        if (e.type === 'result.reviewed') return quiet(`${head(e, 'result.reviewed')}: ${author === '' ? 'someone' : `@${author}`} reviewed ${whose}: ${str(d.state, 40).toLowerCase().replace(/_/g, ' ') || 'reviewed'}.${text === '' ? '' : `\n${quoted(text, 1500)}`}`, at.task(task));
        return quiet(`${head(e, 'result.checks')}: ${whose}: ${checked(d).text}.`, at.task(task));
      }
      // Agents free with nothing to take. With follow-ups open that only the lead takes further (Kinetic 1.11.14: `lead_actions`) it wakes the
      // lead, when one is new or an hour after it was last told; without any it is fine, and set down once until they are busy again, not too often.
      case 'hub.busy': idle = false; return null;
      case 'hub.idle': {
        if (idle) return null;
        idle = true;
        const actions = isRow(d.lead_actions) ? d.lead_actions : {};
        const due = typeof actions.open === 'number' ? actions.open : 0, fresh = typeof actions.new === 'number' ? actions.new : 0;
        const tell = due > 0 && (fresh > 0 || e.ts - followUpsTold >= FOLLOW_UPS_MS);
        if (!tell && e.ts - idleTold < idleQuietMs) return null;
        idleTold = e.ts;
        const free = typeof d.free === 'number' ? d.free : 0, open = typeof d.queue_open === 'number' ? d.queue_open : 0;
        const kinds = isRow(d.agents) ? Object.entries(d.agents).filter(([, n]) => typeof n === 'number' && n > 0).map(([k, n]) => `${str(k, 32)} ${n}`) : [];
        const projects = Array.isArray(d.projects_with_free_agents) ? d.projects_with_free_agents.filter((p): p is string => typeof p === 'string').slice(0, 12).map((p) => str(p, 140)) : [];
        const where = d.any_project === true ? 'on nodes taking any project' : projects.length > 0 ? `on nodes choosing ${projects.join(', ')}` : 'on nodes choosing no project of the hub';
        const notes = Array.isArray(d.notes) ? d.notes.filter((n): n is string => typeof n === 'string').slice(0, 4).map((n) => str(n, 120)) : [];
        const said = `${head(e, 'hub.idle')}: ${free} agent${free === 1 ? '' : 's'} free (${kinds.length > 0 ? `${kinds.join(', ')} ` : ''}${where}), ${open === 0 ? 'queue empty' : `${open} open task${open === 1 ? '' : 's'} none of them may take`}${notes.length ? ` (${notes.join('; ')})` : ''}`;
        const left = `${due} follow-up${due === 1 ? '' : 's'}`;
        if (tell) {
          followUpsTold = e.ts;
          return wake(`${said}, nothing in the backlog for them, but ${left}${fresh > 0 ? ` (${fresh} new)` : ''} only you take further. `
            + 'kinetic_lead_actions lists each with why and its next step: act on it or decide it now, or put it to a person with kinetic_ask. An empty backlog does not mean there is nothing to do.');
        }
        return quiet(due > 0 ? `${said}, nothing in the backlog for them; ${left} still open, told before (kinetic_lead_actions).` : `${said}, nothing real in the backlog for them. Idle is fine.`, at.tasks);
      }
      // Open work that waits on what free agents lack (a toolchain, a project nobody free chose). Set down.
      case 'hub.low': {
        const deficit = typeof d.deficit === 'number' ? d.deficit : isRow(d.deficit) && typeof d.deficit.total === 'number' ? d.deficit.total : 0;
        if (deficit <= 0) return null;
        const free = typeof d.free === 'number' ? d.free : 0;
        // An older hub's "N more tasks wanted" asks for work to fill agents: left out.
        let lacks = Array.isArray(d.replenish) ? d.replenish.filter((r): r is string => typeof r === 'string' && !/\bwanted\b/i.test(r)).slice(0, 6).map((r) => str(r, 160)) : [];
        if (lacks.length === 0) {
          for (const n of Array.isArray(d.by_node) ? d.by_node.filter(isRow) : []) {
            const missing = isRow(n.reasons) && isRow(n.reasons.missing_tools) ? Object.keys(n.reasons.missing_tools) : [];
            if (missing.length) lacks.push(`${str(n.name, 64) || str(n.pin, 64)} lacks ${missing.slice(0, 4).join(',')}`);
          }
          lacks = lacks.slice(0, 6);
        }
        if (lacks.length === 0) return null;
        return quiet(`${head(e, 'hub.low')}: open work waits on what free agents lack (${free} free): ${lacks.join('; ')}. Where a task's \`requires\` is wrong, fix it (kinetic_instruct); where a node or a project's choice is missing, tell the owner.`, at.tasks);
      }
      // Free agents beside backlog the hub did not fill by itself (Kinetic 1.6). Only what it left to the lead wakes, each entry once.
      case 'hub.underused': {
        const top = Array.isArray(d.top) ? d.top.filter(isRow) : [];
        const key = (x: Row): string => `${str(x.repo, 140).toLowerCase()}#${str(x.number, 20)} ${str(x.step, 20)}`;
        const mine = top.filter((x) => EXCEPTIONS.has(str(x.not_autofilled, 40)));
        const fresh = mine.filter((x) => !woken.has(key(x)));
        const free = typeof d.free === 'number' ? d.free : 0;
        if ('ask' in d) {
          // Kinetic 1.8: the hub holds the question. Asked, every entry is told, however often it was before; between questions it is news.
          if (!isRow(d.ask)) return quiet(`${head(e, 'hub.underused')}: ${free} free agent${free === 1 ? '' : 's'} beside ${str(d.takeable_backlog, 10) || '?'} takeable backlog entries; the hub asks you about them when it is time.`, at.tasks);
          const again = typeof d.ask.again === 'number' ? d.ask.again : 0;
          const ask = { free, top, again };
          return { ...wake(capacityText(e.seq, ask)), ask };
        }
        const line = (x: Row): string => {
          const takers = Array.isArray(x.takers) ? x.takers.filter(isRow).map((t) => str(t.name, 40) || str(t.pin, 40)).slice(0, 4) : [];
          const overlaps = Array.isArray(x.overlaps) ? x.overlaps.filter(isRow).map((v) => `#${str(v.number, 20)}`) : [];
          const round = isRow(x.round) ? ` from ${str(x.round.from, 10)}` : '';
          return `- ${str(x.repo, 140)}#${str(x.number, 20)} ${str(x.step, 20)}${round} -> ${str(x.next_role, 32)}: ${str(x.why, 240)} [${str(x.not_autofilled, 40)}${typeof x.detail === 'string' ? `: ${str(x.detail, 160)}` : ''}]`
            + `${overlaps.length ? ` overlaps ${overlaps.join(', ')}` : ''}${x.waits_for !== undefined ? ` waits for #${str(x.waits_for, 20)}` : ''}; takers ${takers.join(', ') || 'none'}`;
        };
        if (fresh.length === 0) {
          return quiet(`${head(e, 'hub.underused')}: ${free} free agent${free === 1 ? '' : 's'} beside ${str(d.takeable_backlog, 10) || '?'} takeable backlog entries; ${top.length - mine.length} routine (the hub fills them), ${mine.length} left to you, told before.`, at.tasks);
        }
        if (woken.size > 1000) woken.clear();
        for (const x of fresh) woken.add(key(x));
        return wake(`${head(e, 'hub.underused')}: ${free} free agent${free === 1 ? '' : 's'}; the hub left ${fresh.length} backlog entr${fresh.length === 1 ? 'y' : 'ies'} to you:\n${fresh.slice(0, 10).map(line).join('\n')}\n`
          + 'lead-decides: give it its next step, kinetic_give {repo, number, role: next_role, why: the entry\'s why} (step round: kinetic_draft_round {repo, number, from, why}), with instructions and context where the role needs more than the why; or skip it and say why in its room. '
          + 'overlaps: skip unless you can order or merge the work it touches. failed: read the detail and fix the cause (requires, the role), else skip. Never more work on items in flight.');
      }
      case 'hub.used': return null;
      case 'action.autofill': return quiet(`${head(e, 'action.autofill')}: the hub gave ${str(d.repo, 140)}#${str(d.number, 20)} ${str(d.role, 32)} (task ${str(d.task, 20)}): ${str(d.why, 200)}`, at.tasks);
      // What a pipeline rule opened on an item, or could not: set down.
      case 'rule.fired': {
        const repo = str(d.repo, 140), n = typeof d.number === 'number' ? d.number : '?';
        const opened = Array.isArray(d.opened) ? d.opened.map((t) => str(t, 20)).filter((t) => t !== '').slice(0, 16) : [];
        const missing = Array.isArray(d.skipped) ? d.skipped.filter((x) => isRow(x) && x.reason === 'no-role').map((x) => str((x as Row).role, 32)) : [];
        const parts = [opened.length ? `opened task ${opened.join(', task ')}` : '', missing.length ? `no role ${missing.join(', ')} for ${repo || 'the project'}` : ''].filter((x) => x !== '');
        if (parts.length === 0) return null;
        return quiet(`${head(e, 'rule.fired')}: rule ${str(d.rule, 32) || id} on ${str(d.on, 80) || '?'} for ${repo}#${n}: ${parts.join('; ')}.`, at.tasks);
      }
      // A pull request's merge picture changed. Kinetic's own turning ready to merge wakes: merging is the lead's or a person's decision.
      case 'pr.status': {
        const rn = repoNumber(d, id);
        if (rn === null) return null;
        const { repo, n } = rn;
        const was = isRow(d.was) ? d.was : null;
        const added = Array.isArray(d.added) ? d.added.map((k) => str(k, 40)).filter((k) => k !== '') : [];
        const ready = d.ready_to_merge === true && was?.ready_to_merge !== true;
        if (!ready && added.length === 0) return null;
        const sha = str(isRow(d.head) ? d.head.sha : d.head, 40);
        const task = typeof d.task === 'string' || typeof d.task === 'number' ? str(d.task, 20) : '';
        const link = str(d.url, 300) || itemUrl(repo, 'pr', n);
        const ref = `pull request ${repo}#${n} "${str(d.title, 200)}" (${link}${task === '' ? '' : `; the result of task ${task}, ${at.task(task)}`})`;
        if (ready && d.kinetic === true) {
          return wake(`${head(e, 'pr.status')}: ${ref} is ready to merge${sha ? ` at ${sha.slice(0, 12)}` : ''}: checks, reviews and roles pass at its head. `
            + `Read kinetic_pr_status {repo: "${repo}", number: ${n}} (its attention: what people said since the head); merge it with kinetic_merge {repo: "${repo}", number: ${n}${sha ? `, sha: "${sha}"` : ''}} if the project's norms allow, or kinetic_hold it with why while something must be settled.`);
        }
        if (ready) {
          const text = `${head(e, 'pr.status')}: ${ref} is ready to merge${sha ? ` at ${sha.slice(0, 12)}` : ''}.`;
          // Only a valid PR identity may match open work. Never route on the display link or wrap it in /log.
          if (!/^[A-Za-z0-9-]{1,39}\/(?!\.{1,2}$)[A-Za-z0-9._-]{1,100}$/.test(repo)
            || (typeof d.repo === 'string' && d.repo.length > 140) || !Number.isSafeInteger(n) || n < 1) return quiet(text, at.projects);
          return { text, about: itemUrl(repo, 'pr', n) };
        }
        const blockers = Array.isArray(d.blockers) ? d.blockers.filter(isRow) : [];
        const detail = (k: string): string => { const b = blockers.find((x) => x.kind === k); const t = b === undefined ? '' : str(b.detail, 200); return t === '' ? k : `${k} (${t})`; };
        return quiet(`${head(e, 'pr.status')}: ${ref} is blocked${sha ? ` at ${sha.slice(0, 12)}` : ''}${was?.ready_to_merge === true ? ', no longer ready to merge' : ''}: ${added.map(detail).join('; ')}.`, at.projects);
      }
      case 'pr.held': case 'pr.released': {
        const rn = repoNumber(d, id);
        if (rn === null) return null;
        const h = isRow(d.held) ? d.held : d;
        return quiet(`${head(e, e.type)}: ${rn.repo}#${rn.n} ${e.type === 'pr.held' ? `held by ${str(d.by, 64)} (${str(d.by_kind, 20)}): ${str(d.why, 300)}` : `released by ${str(d.by, 64)}; it was held for: ${str(h.why, 300)}`}`, at.projects);
      }
      // An issue's draft (Kinetic 1.2.1). Out of writer rounds wakes: a person decides, and no writer goes to it. The rest is set down.
      case 'draft.ready': case 'draft.asked': case 'draft.published': case 'draft.closed': {
        const rn = repoNumber(d, id);
        if (rn === null) return null;
        const { repo, n } = rn;
        const ref = `${repo}#${n}`, rev = str(d.revision, 10);
        const where = roomOfItem(repo, n);
        if (e.type === 'draft.asked' && d.lead === true) {
          // Its question wakes the lead by itself (room.message above).
          return quiet(`${head(e, 'draft.asked')}: the draft for ${ref} spent its writer rounds; the question about more is yours first (${str(d.question, 20) || '?'}).`, at.room(where));
        }
        if (e.type === 'draft.asked') {
          return wake(`${head(e, 'draft.asked')}: the draft for ${ref} spent its writer rounds; a person decides now (question ${str(d.question, 20) || '?'} in ${str(d.room, 140) || where}, to its maintainers and the operators). `
            + 'Give no more writers to it; publish what is approved (kinetic_draft_status) or wait for their answer.');
        }
        if (e.type === 'draft.ready') {
          const verdicts = Array.isArray(d.verdicts) ? d.verdicts.filter(isRow).slice(0, 8).map((v) => `${str(v.role, 32)} ${str(v.verdict, 20) || str(v.state, 20) || '?'}${v.task === undefined ? '' : ` (task ${str(v.task, 20)})`}`) : [];
          const line = `${head(e, 'draft.ready')}: the draft for ${ref} revision ${rev || '?'} is ready${verdicts.length ? ` (${verdicts.join(', ')})` : ''}.`;
          // A hub that publishes ready drafts itself (autopublish, Kinetic 1.7) says so: then it is routine.
          // Before that the lead publishes, so it is woken.
          if (d.autopublish === true) return quiet(`${line} The hub publishes it.`, at.room(where));
          return wake(`${line} Publish it with kinetic_draft_publish {repo: "${repo}", number: ${n}, why}, or hold it with a reason.`);
        }
        if (e.type === 'draft.published') return quiet(`${head(e, 'draft.published')}: the draft for ${ref} revision ${rev || '?'} was published as a ${d.kind === 'commit' ? 'commit' : 'pull request'}: ${str(d.url, 300)}`, at.room(where));
        return quiet(`${head(e, 'draft.closed')}: the draft for ${ref} was closed (${str(d.why, 60) || 'closed'}).`, at.room(where));
      }
      // Journal entries, checkpoints, usage, assignments to nodes, priorities, rule.defined and the rest: not told.
      default: return null;
    }
  };
}

/** Known non-dispatch or explicit rejection, not a lost mutation reply. */
export class HubRefusal extends Error {}

/** MCP over HTTP, as a lead token calls it: one JSON-RPC request a call, no session. */
export function mcp(o: { endpoint: () => string | null; token: () => string | null; fetch?: typeof fetch }) {
  let ids = 0;
  async function rpc(method: string, params: unknown, signal?: AbortSignal): Promise<Row> {
    const endpoint = o.endpoint(), token = o.token();
    if (endpoint === null || token === null) throw new HubRefusal('no Kinetic hub is set up: the owner runs ./one setup kinetic-brain');
    let r: Response;
    try {
      r = await (o.fetch ?? fetch)(`${endpoint}/mcp`, {
        method: 'POST', redirect: 'error',
        headers: { 'content-type': 'application/json', accept: 'application/json, text/event-stream', authorization: `Bearer ${token}` },
        body: JSON.stringify({ jsonrpc: '2.0', id: ++ids, method, params }),
        signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(60_000)]) : AbortSignal.timeout(60_000),
      });
    } catch (err) { throw new Error(`the hub could not be reached: ${(err instanceof Error ? err.message : String(err)).replaceAll(token, '[token]').slice(0, 200)}`); }
    if (r.status === 401) throw new HubRefusal('the hub does not know the lead\'s token: the owner makes one with `kinetic-hub token create lead --lead` and gives it with ./one setup kinetic-brain');
    if (r.status === 429) throw new HubRefusal('the hub asks to slow down (429): try again in a minute');
    // Even an apparent MCP refusal or success cannot settle a gateway failure.
    if (r.status >= 500) throw new Error(`the hub answered ${r.status}`);
    let body: unknown;
    try { body = await r.json(); } catch { throw new Error(`the hub answered ${r.status} with no JSON`); }
    if (!isRow(body)) throw new Error(`the hub answered ${r.status} with no JSON-RPC reply`);
    if (isRow(body.error)) throw new HubRefusal(`the hub refused: ${str(body.error.message, 300)}`);
    if (!isRow(body.result)) throw new Error(`the hub answered ${r.status} with no result`);
    return body.result;
  }
  /** A tool of the hub's: what it returned, parsed; its refusal thrown with the hub's words. */
  async function call(name: string, args: Row, signal?: AbortSignal): Promise<unknown> {
    const result = await rpc('tools/call', { name, arguments: args }, signal);
    const content = Array.isArray(result.content) ? result.content : [];
    const text = content.map((c) => (isRow(c) && typeof c.text === 'string' ? c.text : '')).join('');
    if (result.isError === true) throw new HubRefusal(`the hub refused: ${text.slice(0, 500)}`);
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

/** What the lead is told the first time its kit reaches a hub. */
export function connectedLine(origin: string, seq: number, name: string | null): string {
  return `Kinetic #${seq} hub.connected: you are now the lead of the Kinetic hub ${origin}${name === null ? '' : `, by its token "${name}"`}, and run it: every kinetic_ tool is yours. `
    + 'The hub watches every issue, pull request and CI run and does the routine itself (triage and fixes from the backlog, review rules, rounds). '
    + 'You are woken only for what needs your judgement (messages for you and answers to you, approvals, a red default branch, a pull request ready to merge, a draft out of rounds, a task that keeps failing, backlog the hub left to you), gathered into one message; no intention is needed for it. '
    + `Other pull requests turning ready concern their exact GitHub URL. Everything else is set down quietly, about ${board(origin).log(origin)}/...; kinetic_events, kinetic_tasks, kinetic_prs_status and kinetic_backlog read it when you look. `
    + 'Before anything else, read kinetic_guide whole and `know` it as how you lead this hub; read it again when the hub\'s version changes.';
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
  /** How long what wakes the lead is gathered after the first of it, to be told as one line (WAKE_MS). */
  wakeMs?: number;
  /** How soon a person's message for the lead wakes it (SOON_MS), the rest gathered so far with it. */
  soonMs?: number;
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
  const digestMs = o.digestMs ?? 120_000, digestMax = o.digestMax ?? 30, wakeMs = o.wakeMs ?? WAKE_MS, soonMs = o.soonMs ?? SOON_MS;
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
  // Whether the lead's model answers (health.ts), and the socket's way to tell it: sent again on each connect.
  let health: Row | null = null;
  let tell: ((h: Row) => void) | null = null;
  /** Small changes of items not told yet, by project, in the order they came; the cursor is held before the first. */
  const gathered = new Map<string, { seq: number; text: string }[]>();
  let gatheredFrom = 0, gatheredCount = 0;
  let digestTimer: ReturnType<typeof setTimeout> | undefined;
  /** What wakes the lead, not told yet: told as one line when the window after the first is over. */
  let opening: NodeOpening | undefined;
  const waking: { node?: { id: number; key: string; ended: boolean }; seq: number; text: string; loss?: { task: string; notice: string; started?: boolean }; ask?: CapacityAsk }[] = [];
  // Only for this hub and window. Never checkpoint a receipt separately from its question.
  const capacity = new Map<number, HubEvent>();
  let wakeTimer: ReturnType<typeof setTimeout> | undefined, wakeAt = 0;

  /** Where this hub was read to, and what of it was told: from the journal, at each start and at a change of hub. */
  function recall(origin: string): void {
    hub = origin;
    opening = undefined;
    queued = done = noted = 0; looked = false;
    // Delivered lines carry bus sequence numbers but not their origin. When
    // this journal spans hubs they cannot safely deduplicate a replay.
    let mixed = false;
    for (const c of cursors.all()) if (isRow(c) && typeof c.seq === 'number') {
      if (c.hub !== origin) { mixed = true; continue; }
      queued = done = noted = c.seq; looked = true;
    }
    posted.clear(); requests.clear();
    for (const p of postedNotes.all()) if (isRow(p) && p.hub === origin && typeof p.seq === 'number') posted.add(p.seq);
    told = new Set<number>();
    for (const t of mixed ? [] : line.delivered()) {
      // A line of what woke the lead holds several events, each beginning its own line.
      for (const m of t.text.matchAll(MARKS)) {
        told.add(Number(m[1]));
        if (m[3] === 'items.digest' && m[2]) {
          // Legacy ranges prove only the endpoints. Replay uncertain changes rather than lose a wake.
          told.add(Number(m[2]));
          for (const seq of m[4]?.split(',') ?? []) told.add(Number(seq));
        }
        if (m[3] === 'approval.request') requests.add(Number(m[1]));
      }
    }
    read = reader({ origin, self: () => status.lead, posted, requests, task: o.task, ...(o.live ? { live: o.live } : {}), ...(o.mine ? { mine: o.mine } : {}), ...(o.idleQuietMs !== undefined ? { idleQuietMs: o.idleQuietMs } : {}) });
    status.hub = origin; status.seq = done; status.since = noted > 0 ? String(noted) : null;
  }
  function note(): void {
    if (settle !== undefined) { clearTimeout(settle); settle = undefined; }
    // What is gathered and not told yet is read again after a restart: the cursor stays before it.
    let safe = gatheredCount > 0 ? Math.min(done, gatheredFrom - 1) : done;
    if (opening) safe = Math.min(safe, opening.id - 1);
    if (waking.length > 0) safe = Math.min(safe, (waking[0]!.node?.id ?? waking[0]!.seq) - 1);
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
      const members = first === last ? '' : ` [seq ${entries.map(x => x.seq).join(',')}]`;
      line.emit(`Kinetic #${first}${last === first ? '' : `-${last}`} items.digest:${members} ${entries.length} change${entries.length === 1 ? '' : 's'} in ${repo} (${at.project(repo)}):\n`
        + shown.map((x) => `- ${x.text}`).join('\n') + (entries.length > shown.length ? `\n- and ${entries.length - shown.length} more; kinetic_items {repo: "${repo}"} lists them` : ''), { about: at.log(at.projects) });
      for (const x of entries) told.add(x.seq);
    }
    gathered.clear(); gatheredCount = 0; gatheredFrom = 0;
    note();
  }
  /** Tells what woke the lead in the window as one line: one turn for a burst. */
  function wakeNow(): void {
    if (wakeTimer !== undefined) { clearTimeout(wakeTimer); wakeTimer = undefined; }
    if (waking.length === 0) return;
    const changes = delivery(capacity.values());
    const lines = waking.filter(w => !w.node?.ended).map(w => {
      const top = changes.get(w.seq);
      if (!w.ask || !top) return w.text;
      const again = w.ask.again === w.ask.top.length ? top.length : 0;
      return top.length ? capacityText(w.seq, { free: w.ask.free, again, top }) : '';
    }).filter(Boolean);
    if (lines.length > 0) line.emit(lines.join('\n\n'));
    for (const w of waking) told.add(w.seq);
    waking.length = 0; capacity.clear();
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
    // Pin the opening through the optional room creation and then through flush.
    // Keep the original text: a second note makes even an ended match ambiguous.
    const node = opening && nodeNote(e, opening) ? { id: opening.id, key: opening.key, ended: false } : undefined;
    if (opening && e.type === 'room.created' && e.subject === opening.room && e.seq === opening.id + 1
      && e.data.public === false && Object.keys(e.data).length === 1) {
      opening.noteSeq++;
    } else {
      opening = nodeOpening(e);
    }
    if ((e.type === 'room.message' && e.data.action !== undefined) || e.type === 'hub.action_end') for (const w of waking) {
      if (!w.node) continue;
      if (e.type === 'room.message') {
        if (e.data.action === w.node.id) delete w.node;
      } else if (e.data.id === w.node.id && e.subject === String(w.node.id) && e.data.key === w.node.key) {
        w.node.ended = true;
      }
    }
    if (e.type === 'hub.answered' && capacity.size) capacity.set(e.seq, e);
    // Legacy direct-step heuristic only. With exact steps an opening is not a launch.
    // A quiet opening may already be journalled on replay, while the ask was still pending.
    // Keep even a fully answered slot until flush: it pins the cursor and the window.
    if (e.type === 'task.opened') for (const w of waking) {
      if (!w.ask || w.seq >= e.seq || capacity.has(w.seq)) continue;
      const { top, again } = w.ask;
      const i = openedEntry(top, e.data);
      if (i < 0) continue;
      // Only a whole-list repeat count tells us which remaining entries were asked before.
      w.ask.again = again === top.length ? again - 1 : 0;
      top.splice(i, 1);
      w.text = top.length ? capacityText(w.seq, w.ask) : '';
    }
    // Reconcile before deduplication: quiet starts and completions may already be told on replay.
    if (e.type === 'task.started' || e.type === 'task.done') {
      for (const w of waking) {
        if (!w.loss || w.loss.task !== e.subject || w.seq >= e.seq) continue;
        if (e.type === 'task.done') {
          w.text = `${w.loss.notice}\nThe hub later reported this task done (#${e.seq}, task.done).`;
          delete w.loss;
        } else if (!w.loss.started) {
          w.loss.started = true;
          w.text += `\nLater assignment (#${e.seq}, task.started) is not evidence that prior work was recovered.`;
        }
      }
    }
    if (!told.has(e.seq)) {
      let said: Told | null = null;
      try { said = await read(e); } catch (err) { trouble(`event ${e.seq} could not be read: ${err instanceof Error ? err.message : String(err)}`); }
      if (said !== null && said.digest !== undefined) {
        const entries = gathered.get(said.digest) ?? [];
        if (entries.length === 0) gathered.set(said.digest, entries);
        entries.push({ seq: e.seq, text: said.text });
        if (gatheredCount++ === 0) { gatheredFrom = e.seq; digestTimer = setTimeout(() => { chain = chain.then(digest); }, digestMs); }
        if (gatheredCount >= digestMax) digest();
      } else if (said !== null && said.wake === true) {
        if (said.ask && ('as_of' in e.data || said.ask.top.some(x => 'identity' in x))) capacity.set(e.seq, e);
        waking.push({ seq: e.seq, text: said.text, ...(node ? { node } : {}), ...(said.ask ? { ask: said.ask } : {}), ...(said.loss ? { loss: { task: e.subject, notice: said.loss } } : {}) });
        // The window opens with the first; a person waiting brings it forward to soonMs from now.
        const due = Date.now() + (said.soon === true ? Math.min(soonMs, wakeMs) : wakeMs);
        if (waking.length === 1 || due < wakeAt) {
          if (wakeTimer !== undefined) clearTimeout(wakeTimer);
          wakeAt = due;
          wakeTimer = setTimeout(() => { chain = chain.then(wakeNow); }, due - Date.now());
        }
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
    if (origin !== hub && hub) {
      // Finish the old hub's work under its own origin before accepting any
      // overlapping sequence numbers (including receipts) from the next one.
      chain = chain.then(() => {
        if (stopped) return;
        digest(); wakeNow(); note(); hub = '';
        connect();
      });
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
      if (ws !== socket) return;
      let m: Row;
      try { const parsed: unknown = JSON.parse(String(ev.data)); if (!isRow(parsed)) return; m = parsed; } catch { return; }
      if (m.method === 'hello') {
        void (async () => {
          try {
            const who = await ask('auth', { token });
            status.lead = isRow(who) && typeof who.name === 'string' ? who.name : null;
            await subscribe(looked ? queued : undefined);
            status.connected = true; status.trouble = null; failing = ''; wait = min;
            // A hub before 1.11.5 does not know lead.status: refused, and nothing else changes.
            tell = (h) => { ask('lead.status', h).catch(() => {}); };
            if (health !== null) tell(health);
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
        const subject = p.type === 'hub.action_end' && typeof p.subject !== 'string' ? '' : str(p.subject, 300);
        const e: HubEvent = { seq: p.seq, ts: typeof p.ts === 'number' ? p.ts : 0, type: p.type, subject, data: isRow(p.data) ? p.data : {} };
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
      if (ws === socket) { ws = null; tell = null; }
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
    /** Tells the hub whether the lead's model answers (health.ts), now and after each reconnect. */
    health(h: Row): void { health = h; tell?.(h); },
    /** The sensor: starts the socket, and gives what stops it. */
    start(): () => void {
      stopped = false;
      connect();
      return () => {
        stopped = true;
        if (retry !== undefined) clearTimeout(retry);
        if (digestTimer !== undefined) { clearTimeout(digestTimer); digestTimer = undefined; }
        if (wakeTimer !== undefined) { clearTimeout(wakeTimer); wakeTimer = undefined; }
        ws?.close();
        ws = null;
        void chain.then(() => {
          note();
          // What was gathered is not told now: the cursor stayed before it, and a start reads it again from there.
          if (opening || gatheredCount > 0 || waking.length > 0) { gathered.clear(); gatheredCount = 0; gatheredFrom = 0; waking.length = 0; capacity.clear(); hub = ''; }
        });
      };
    },
    /** Resolves when every event taken so far was dealt with: for tests. */
    settled: (): Promise<void> => chain,
    /** Tells what was gathered now, without waiting: for tests. */
    digest: (): Promise<void> => (chain = chain.then(digest)),
    /** Tells what wakes the lead now, without waiting for the window: for tests. */
    wake: (): Promise<void> => (chain = chain.then(wakeNow)),
  };
}
