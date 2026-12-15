import { board, connection, mcp, originOf, type Core, type TaskView } from './hub';

// The brain of a Kinetic hub, as a teneral agent holds it: a sensor on the hub's bus that tells what
// the brain should hear (hub.ts says what, and with which address), and tools over the hub's MCP for
// what the brain reads and does. The hub's address and the brain's token are what the owner gave at
// `./one setup kinetic-brain`, read with core.setting; the token is never shown to the agent.

type Row = Record<string, unknown>;
interface ToolSpec { name: string; description: string; parameters: Row }
interface Tool { spec: ToolSpec; idempotent?: boolean; scripted?: boolean; run: (args: unknown, ctx?: unknown, signal?: AbortSignal) => Promise<string> }

const OUTPUT_CAP = 20_000;
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const clip = (s: string, max = OUTPUT_CAP): string => (s.length > max ? `${s.slice(0, max)}\n[... ${s.length - max} more characters]` : s);
const json = (v: unknown): string => clip(typeof v === 'string' ? v : JSON.stringify(v, null, 1));
const obj = (properties: Row, required: string[] = []): Row => ({ type: 'object', properties, required, additionalProperties: false });
const S = { type: 'string' }, I = { type: 'integer' }, B = { type: 'boolean' };
const taskId = { type: 'string', description: 'The task id, as in https://HUB/t/ID' };
const room = { type: 'string', description: 'The room: #lobby, #OWNER/REPO, #task/ID or one made with kinetic_room_create' };

/** Only the arguments a tool takes, each of its type: nothing else goes to the hub. */
function picked(args: unknown, spec: Row): Row {
  const given = isRow(args) ? args : {};
  const props = isRow(spec.properties) ? spec.properties : {};
  const out: Row = {};
  for (const [k, p] of Object.entries(props)) {
    let v = given[k];
    if (v === undefined || v === null) continue;
    const type = isRow(p) ? p.type : undefined;
    if (type === 'integer' && typeof v === 'string' && /^-?\d{1,15}$/.test(v)) v = Number(v);
    if (type === 'string' && typeof v === 'number') v = String(v);
    out[k] = v;
  }
  for (const k of Array.isArray(spec.required) ? spec.required : []) if (out[k as string] === undefined) throw new Error(`missing argument: ${k}`);
  return out;
}

/** Text worth reading out of one stream-json journal entry, whatever coding agent wrote it. */
function said(entry: unknown, depth = 0): string[] {
  if (depth > 4) return [];
  if (typeof entry === 'string') return entry.trim() === '' ? [] : [entry];
  if (Array.isArray(entry)) return entry.flatMap((e) => said(e, depth + 1));
  if (!isRow(entry)) return [];
  const out: string[] = [];
  if (entry.type === 'tool_use' && typeof entry.name === 'string') out.push(`[tool ${entry.name}]`);
  for (const k of ['text', 'result', 'message', 'content', 'item']) if (k in entry) out.push(...said(entry[k], depth + 1));
  return out;
}

/**
 * A task's journal and thread, as the brain reads it: the whole thread (people, agents and the brain),
 * how many journal entries each kind, and the last of what its agents said and did.
 */
export function summary(journal: unknown[], last = 30): Row {
  const thread: string[] = [], kinds: Record<string, number> = {}, tail: string[] = [];
  for (const e of journal) {
    if (!isRow(e)) continue;
    if (e.type === 'room.message') {
      const from = isRow(e.from) ? e.from : {};
      const who = from.kind === 'person' ? `@${from.login}` : from.kind === 'agent' ? `agent of @${from.login ?? '?'} (task ${from.task})` : `brain ${from.name ?? ''}`;
      const text = typeof e.text === 'string' ? e.text : '';
      thread.push(`#${e.seq} ${who} ${e.kind}${typeof e.reply_to === 'number' ? ` to #${e.reply_to}` : ''}${typeof e.decision === 'string' ? ` (${e.decision})` : ''}: ${text.length > 800 ? `${text.slice(0, 800)} [...]` : text}`);
      continue;
    }
    const kind = typeof e.type === 'string' ? e.type : '?';
    kinds[kind] = (kinds[kind] ?? 0) + 1;
    const words = said(e).join(' ').replace(/\s+/g, ' ').trim();
    if (words !== '') tail.push(`${kind}: ${words.length > 400 ? `${words.slice(0, 400)} [...]` : words}`);
  }
  return { thread, journal: { entries: Object.values(kinds).reduce((a, b) => a + b, 0), kinds, last: tail.slice(-last) } };
}

export interface KitOptions {
  core: Core;
  /** Where the hub is reached, in place of its origin: for a test's own hub. */
  endpoint?: string;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  backoff?: { min: number; max: number };
  settleMs?: number;
}

export function kinetic(o: KitOptions) {
  const { core } = o;
  const origin = (): string | null => originOf(core.setting('hub'));
  const endpoint = (): string | null => (origin() === null ? null : o.endpoint ?? origin());
  const token = (): string | null => core.setting('token')?.trim() || null;
  const hub = mcp({ endpoint, token, ...(o.fetch ? { fetch: o.fetch } : {}) });
  const taskOf = async (id: string): Promise<TaskView | null> => {
    try { const t = await hub.call('task_get', { id, journal: false }); return isRow(t) ? t as unknown as TaskView : null; } catch { return null; }
  };
  const bus = connection({ core, origin, endpoint, token, task: taskOf, ...(o.WebSocket ? { WebSocket: o.WebSocket } : {}), ...(o.backoff ? { backoff: o.backoff } : {}), ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}) });

  /** A tool that is one of the hub's: the arguments it takes go to it as they are. */
  const passing = (name: string, hubTool: string, description: string, parameters: Row, o2: { reads?: boolean; shape?: (v: unknown) => unknown } = {}): Tool => ({
    spec: { name, description, parameters },
    ...(o2.reads ? { idempotent: true, scripted: true } : {}),
    run: async (args, _ctx, signal) => json((o2.shape ?? ((v) => v))(await hub.call(hubTool, picked(args, parameters), signal))),
  });

  const tools: Tool[] = [
    {
      spec: { name: 'kinetic_status', description: 'Whether the Kinetic hub\'s bus is connected, as which brain token, how far its event log was read, and the board addresses events are told about.', parameters: obj({}) },
      idempotent: true, scripted: true,
      run: async () => {
        const s = bus.status(), at = origin();
        return json({ ...s, addresses: at === null ? null : { approvals: board(at).waiting, tasks: board(at).tasks, projects: board(at).projects, task: board(at).task('ID'), room: board(at).room('#ROOM') } });
      },
    },
    passing('kinetic_tasks', 'tasks_list', 'List the hub\'s tasks, newest first, with role, state, priority, attempts, failures, tokens and cost. Filter by state (open, assigned, waiting, done, superseded, abandoned, cancelled) and repository (OWNER/REPO); `before` pages back by id.',
      obj({ state: S, repo: S, limit: { ...I, minimum: 1, maximum: 500 }, before: I }), { reads: true }),
    {
      spec: {
        name: 'kinetic_task',
        description: 'One task: its card, attempts (who, outcome, reason, usage), subtasks, contributors, and its thread and journal. The journal is summarised (counts and the last of what its agents said and did) unless `full` is true; the patch is left out unless `patch` is true.',
        parameters: obj({ id: taskId, full: B, patch: B }, ['id']),
      },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ id: S, full: B, patch: B }, ['id']));
        const t = await hub.call('task_get', { id: a.id, journal: true }, signal);
        if (!isRow(t)) return json(t);
        const { journal, patch, ...card } = t;
        const out: Row = { ...card, ...(a.patch === true ? { patch } : { patch_chars: typeof patch === 'string' ? patch.length : 0 }) };
        return json(a.full === true ? { ...out, journal } : { ...out, ...summary(Array.isArray(journal) ? journal : []) });
      },
    },
    passing('kinetic_events', 'events_since', 'The hub\'s event log after a sequence number, oldest first (at most 1000). Name `types` (task.opened, task.released, room.message, role.defined, ...) to read only those; the journal entries of agents are left out of what is shown unless asked for by type.',
      obj({ since: { ...I, minimum: 0 }, limit: { ...I, minimum: 1, maximum: 1000 }, types: { type: 'array', items: S } }),
      { reads: true, shape: (v) => (Array.isArray(v) ? v.map((e) => (isRow(e) && e.type === 'task.journal' && isRow(e.data) ? { ...e, data: { attempt: e.data.attempt, n: e.data.n, entries: Array.isArray(e.data.entries) ? e.data.entries.length : 0 } } : e)) : v) }),
    passing('kinetic_contributors', 'contributors_list', 'The hub\'s contributors: what each did, their credits and usage.', obj({}), { reads: true }),
    passing('kinetic_usage', 'usage_summary', 'Tokens and cost summed by task, contributor, project or role.', obj({ by: { type: 'string', enum: ['task', 'contributor', 'project', 'role'] } }, ['by']), { reads: true }),
    passing('kinetic_waiting', 'waiting_list', 'The approval requests that wait on a person: what the agent asked, on which task and in which room, with the request\'s number for kinetic_decide.', obj({}), { reads: true }),
    {
      spec: { name: 'kinetic_roles', description: 'The hub\'s roles, each with its prompt and version: what an agent is told for a task of that role (label kinetic:ROLE).', parameters: obj({}) },
      idempotent: true, scripted: true,
      run: async (_args, _ctx, signal) => json(await hub.read('kinetic://roles', signal)),
    },
    passing('kinetic_role_define', 'role_define', 'Create a role or replace its prompt: a name (small letters, digits, hyphens) and the prompt agents get for tasks with it. A label kinetic:NAME then opens tasks with it; a changed prompt reaches the next assignment.',
      obj({ name: { type: 'string', description: 'The role, such as triage' }, prompt: { type: 'string', description: 'What an agent working a task of this role is told' } }, ['name', 'prompt'])),
    passing('kinetic_role_remove', 'role_remove', 'Remove a role. The hub refuses while it has live tasks. It cannot be taken back except by defining it again.', obj({ name: S }, ['name'])),
    passing('kinetic_prioritize', 'task_prioritize', 'Set a task\'s priority: higher goes to a free agent first; 0 is the default, and a negative one waits behind the rest.', obj({ id: taskId, priority: I }, ['id', 'priority'])),
    passing('kinetic_cancel', 'task_cancel', 'Cancel a live task: its agent is told to stop and its subtasks are cancelled. kinetic_reopen brings it back, with its journal and patch.', obj({ id: taskId, reason: S }, ['id'])),
    passing('kinetic_reopen', 'task_reopen', 'Reopen an ended task (done, abandoned, cancelled), keeping its journal and patch: it goes back to the queue.', obj({ id: taskId }, ['id'])),
    passing('kinetic_rooms', 'rooms_list', 'The hub\'s rooms, with how many messages each holds and the last one\'s number.', obj({}), { reads: true }),
    passing('kinetic_room_read', 'room_read', 'Messages in a room after a message number, oldest first: who said what, its kind, mentions, what it answers and, for approvals, the decision.',
      obj({ room, since: { ...I, minimum: 0 }, limit: { ...I, minimum: 1, maximum: 1000 } }, ['room']), { reads: true }),
    {
      spec: {
        name: 'kinetic_post',
        description: 'Say something in a room of the hub, as the brain. Mention @brain, @LOGIN (a person) or @agent:TASK (the agent working on TASK) in the text or in `mentions` to reach them: an agent outside its own thread hears only what mentions it. `reply_to` is the message answered; an `answer` needs one.',
        parameters: obj({ room, text: S, kind: { type: 'string', enum: ['message', 'question', 'answer', 'note'] }, mentions: { type: 'array', items: S }, reply_to: I }, ['room', 'text']),
      },
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ room: S, text: S, kind: S, mentions: { type: 'array' }, reply_to: I }, ['room', 'text']));
        if (Array.isArray(a.mentions)) a.mentions = a.mentions.map((m) => String(m).replace(/^@/, ''));
        return json(await hub.call('room_post', a, signal));
      },
    },
    {
      spec: {
        name: 'kinetic_decide',
        description: 'Decide an approval request an agent is waiting on: approve or deny, with a line the agent reads as the reason or the condition. The agent goes on the moment it is in the log. A request is decided once; kinetic_waiting lists what waits.',
        parameters: obj({ request: { ...I, description: 'The request\'s message number' }, decision: { type: 'string', enum: ['approve', 'deny'] }, text: S, room: { type: 'string', description: 'The task thread it is in, #task/ID; found from the waiting list when left out' } }, ['request', 'decision', 'text']),
      },
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ request: I, decision: S, text: S, room: S }, ['request', 'decision', 'text']));
        if (a.decision !== 'approve' && a.decision !== 'deny') throw new Error('decision is approve or deny');
        let where = typeof a.room === 'string' ? a.room : null;
        if (where === null) {
          const waiting = await hub.call('waiting_list', {}, signal);
          const found = Array.isArray(waiting) ? waiting.find((w) => isRow(w) && w.request === a.request) : undefined;
          if (!isRow(found) || typeof found.room !== 'string') throw new Error(`request ${a.request} is not waiting: kinetic_waiting lists what is`);
          where = found.room;
        }
        return json(await hub.call('room_post', { room: where, text: a.text, kind: 'approval.reply', reply_to: a.request, decision: a.decision }, signal));
      },
    },
    passing('kinetic_room_create', 'room_create', 'Make a room, #name. A public one is readable by anyone, on the board and the site; a private one by operators and the brain.', obj({ room: S, public: B }, ['room'])),
  ];

  const at = origin();
  const prompt = at === null ? '' : `This individual is the brain of the Kinetic hub ${at}: it is told of the hub on the kinetic line and steers it with the kinetic_ tools. Hub-wide events are told about ${board(at).tasks} (new and stumbling tasks), ${board(at).waiting} (approvals) and ${board(at).projects}; one task's about ${board(at).task('ID')}, a room's about ${board(at).room('#ROOM')}. Each wakes it only while an open intention names that address; what mentions @brain or answers the brain always does.`;
  return { tools, sensors: [() => bus.start()], prompt, bus, hub };
}

export default (env: { core: Core }) => {
  const k = kinetic({ core: env.core });
  return { tools: k.tools, sensors: k.sensors, prompt: k.prompt };
};
