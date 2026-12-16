import { board, connection, mcp, originOf, watching, type Core, type TaskView } from './hub';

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
const REQUIRES = { type: 'array', items: S, description: 'What the task needs on a node: python, cc, cxx, make, cmake, ninja, meson, gdb, valgrind, rust, go, node, npm, bun, java, zig, uv, sqlite, mise, or pkg:NAME (a Debian package agents added there). Only a node with all of them takes it.' };
const room = { type: 'string', description: 'The room: #lobby, #OWNER/REPO, #task/ID or one made with kinetic_room_create' };
const repo = { type: 'string', description: 'The project, OWNER/REPO' };
const number = { type: 'integer', description: 'The issue\'s or pull request\'s number' };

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
    if (type === 'array' && typeof v === 'string') v = v.split(/[\s,]+/).filter((x) => x !== '');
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
  digestMs?: number;
  idleQuietMs?: number;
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
  /** The live task on an issue or pull request: the newest of the project's tasks for that number that is not over. */
  const liveOf = async (repo: string, number: number): Promise<TaskView | null> => {
    try {
      const list = await hub.call('tasks_list', { repo, limit: 200 });
      const found = Array.isArray(list) ? list.find((t) => isRow(t) && t.number === number && typeof t.state === 'string' && ['open', 'assigned', 'waiting'].includes(t.state)) : undefined;
      return isRow(found) ? found as unknown as TaskView : null;
    } catch { return null; }
  };
  /** Comments the brain wrote on GitHub lately, so that they are not told back to it. */
  const commented: { key: string; text: string; at: number }[] = [];
  const squash = (t: string): string => t.replace(/\s+/g, ' ').trim();
  const remember = (repo: unknown, number: unknown, text: unknown): void => {
    const at = Date.now();
    commented.push({ key: `${String(repo).toLowerCase()}#${number}`, text: squash(String(text)), at });
    while (commented.length > 50 || (commented.length > 0 && commented[0]!.at < at - 3_600_000)) commented.shift();
  };
  const mine = (repo: string, number: number, text: string): boolean => {
    const key = `${repo.toLowerCase()}#${number}`, said = squash(text);
    const i = commented.findIndex((c) => c.key === key && said !== '' && (c.text.startsWith(said.replace(/\s*\[?\.\.\.\]?$|…$/, '')) || said.startsWith(c.text)));
    if (i === -1) return false;
    commented.splice(i, 1);
    return true;
  };
  const bus = connection({ core, origin, endpoint, token, task: taskOf, live: liveOf, mine, ...(o.WebSocket ? { WebSocket: o.WebSocket } : {}), ...(o.backoff ? { backoff: o.backoff } : {}), ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}), ...(o.digestMs !== undefined ? { digestMs: o.digestMs } : {}), ...(o.idleQuietMs !== undefined ? { idleQuietMs: o.idleQuietMs } : {}) });

  /** A tool that is one of the hub's: the arguments it takes go to it as they are. */
  const passing = (name: string, hubTool: string, description: string, parameters: Row, o2: { reads?: boolean; shape?: (v: unknown) => unknown } = {}): Tool => ({
    spec: { name, description, parameters },
    ...(o2.reads ? { idempotent: true, scripted: true } : {}),
    run: async (args, _ctx, signal) => json((o2.shape ?? ((v) => v))(await hub.call(hubTool, picked(args, parameters), signal))),
  });

  // Unlike picked(), never coerce or silently drop a node argument, especially preview.
  const pin = { ...S, pattern: '^[0-9a-f]{64}$', description: 'Full node pin from kinetic_nodes (64 lowercase hex digits)' };
  const nodeTool = (name: 'node_hold' | 'node_resources' | 'node_cleanup', description: string, fields: Row = {}): Tool => {
    const properties = { pin, ...fields };
    return {
      spec: { name: `kinetic_${name}`, description, parameters: obj(properties, name === 'node_hold' ? ['pin', 'hold'] : ['pin']) },
      ...(name === 'node_resources' ? { idempotent: true, scripted: true } : {}),
      run: async (args, _ctx, signal) => {
        if (!isRow(args) || Object.keys(args).some((k) => !Object.hasOwn(properties, k))) throw new Error(`unexpected arguments for ${name}`);
        const a = { ...args };
        if (typeof a.pin !== 'string' || !/^[0-9a-f]{64}$/.test(a.pin)) throw new Error('pin must be 64 lowercase hex digits');
        if (name === 'node_hold' && typeof a.hold !== 'boolean') throw new Error('hold must be a boolean');
        if ('preview' in a && (typeof a.preview !== 'string' || !a.preview.trim())) throw new Error('preview must be a nonblank string or omitted');
        return json(await hub.call(name, a, signal));
      },
    };
  };

  const updateTool = (name: 'hub_update_status' | 'hub_update', description: string): Tool => ({
    spec: { name: `kinetic_${name}`, description, parameters: obj({}) },
    ...(name === 'hub_update_status' ? { idempotent: true, scripted: true } : {}),
    run: async (args, _ctx, signal) => {
      if (!isRow(args) || Object.keys(args).length) throw new Error(`${name} takes no arguments`);
      try {
        const state = await hub.call(name, {}, signal);
        if (!isRow(state) || (state.running !== null && typeof state.running !== 'string') || typeof state.automatic !== 'boolean'
          || typeof state.phase !== 'string' || (state.target !== null && typeof state.target !== 'string')
          || typeof state.detail !== 'string' || typeof state.at !== 'number') throw new Error('invalid hub update status');
        return json(state);
      } catch (err) {
        if (name === 'hub_update_status') throw err;
        throw new Error("Hub update outcome unknown. Do not retry the update; check kinetic_hub_update_status.");
      }
    },
  });

  const tools: Tool[] = [
    updateTool('hub_update_status', 'Read the hub update state: running version, automatic updates, phase, target version, detail and timestamp (at).'),
    updateTool('hub_update', 'Request a manual hub update only when the owner asks. The hub may restart. Check kinetic_hub_update_status for completion; never retry an uncertain request.'),
    {
      spec: { name: 'kinetic_status', description: 'Whether the Kinetic hub\'s bus is connected, as which brain token, how far its event log was read, the board addresses events are told about, and the intention that watches the whole hub (`watch`).', parameters: obj({}) },
      idempotent: true, scripted: true,
      run: async () => {
        const s = bus.status(), at = origin();
        return json({
          ...s,
          addresses: at === null ? null : { approvals: board(at).waiting, tasks: board(at).tasks, projects: board(at).projects, project: board(at).project('OWNER/REPO'), task: board(at).task('ID'), room: board(at).room('#ROOM') },
          ...(at === null ? {} : { watch: watching(at) }),
        });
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
    passing('kinetic_capacity', 'capacity', 'What the agents online can take now: `free` and `running` agents, nodes online and held, tasks waiting on a person, the queue (`open`, `takeable` by a free agent now, by project and role, `requirements` open tasks have with the nodes and free nodes that meet each, and `notes` such as "2 open tasks need python; no free node has it"), each coding-agent CLI (`by_agent`: nodes it is ready on, free agents there, the earliest end of a quota, `models` chosen for it and actually run), each project (nodes choosing it, their `free` agents, its open and takeable tasks), each node, each node with its `tools` (toolchains and versions; null: too old to say, takes no task that requires any) and what they `provide`, and `idle`: agents free with nothing theirs to take. Look before giving work.',
      obj({}), { reads: true }),
    {
      spec: { name: 'kinetic_nodes', description: 'The hub\'s nodes, as the board\'s Nodes view shows them: owner, name, online, held, agents offered and the limit, paused and why, chosen projects, each coding-agent CLI with its state and model (chosen, and `last_model` actually run), running tasks with their models, its `tools` and what they `provide`, and usage. With `pin`, one node with its last attempts and its history.', parameters: obj({ pin: { type: 'string', description: 'One node\'s pin, as kinetic_nodes or kinetic_capacity gives it' } }) },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ pin: S }));
        return json(typeof a.pin === 'string' ? await hub.call('node_get', { pin: a.pin }, signal) : await hub.call('nodes_list', {}, signal));
      },
    },
    nodeTool('node_hold', 'Hold a node (true) or resume it (false, not node.release). If the outcome is unclear, inspect kinetic_nodes; do not retry.', { hold: B }),
    nodeTool('node_resources', 'Read resource usage for one node.'),
    nodeTool('node_cleanup', 'Omit preview for a dry run. Review the plan before applying it with the exact opaque preview id for this pin. Never retry an uncertain outcome.',
      { preview: { ...S, pattern: '\\S', description: 'Exact preview id returned by the dry run; supplying it applies cleanup' } }),
    passing('kinetic_contributors', 'contributors_list', 'The hub\'s contributors: what each did, their credits and usage.', obj({}), { reads: true }),
    passing('kinetic_usage', 'usage_summary', 'Tokens and cost summed by task, contributor, project or role.', obj({ by: { type: 'string', enum: ['task', 'contributor', 'project', 'role'] } }, ['by']), { reads: true }),
    passing('kinetic_waiting', 'waiting_list', 'The approval requests that wait on a person: what the agent asked, on which task and in which room, with the request\'s number for kinetic_decide.', obj({}), { reads: true }),
    {
      spec: { name: 'kinetic_roles', description: 'The hub\'s roles, each with its prompt and version: what an agent is told for a task of that role (label kinetic:ROLE).', parameters: obj({}) },
      idempotent: true, scripted: true,
      run: async (_args, _ctx, signal) => json(await hub.read('kinetic://roles', signal)),
    },
    passing('kinetic_role_define', 'role_define', 'Create a role or replace its prompt: a name (small letters, digits, hyphens) and the prompt agents get for tasks with it. With `project` the role is that project\'s alone, and may hold what is known of its codebase. A label kinetic:NAME then opens tasks with it; a changed prompt reaches the next assignment.',
      obj({ name: { type: 'string', description: 'The role, such as triage' }, prompt: { type: 'string', description: 'What an agent working a task of this role is told' }, project: { type: 'string', description: 'OWNER/REPO, for a role of that project only; left out for the whole hub' },
        requires: { ...REQUIRES, description: 'What its tasks need on a node by default, from the project\'s language and build (a task\'s own `requires` wins); left out keeps it, [] clears it. ' + REQUIRES.description } }, ['name', 'prompt'])),
    passing('kinetic_role_remove', 'role_remove', 'Remove a role (with `project`, that project\'s own): to fold a one-off role into a general one, or drop one no longer used. The hub refuses while it has live tasks. It cannot be taken back except by defining it again.', obj({ name: S, project: { type: 'string', description: 'OWNER/REPO, for that project\'s role' } }, ['name'])),
    // Pipeline rules: routine follow-ups the hub opens itself, deterministically, instead of assignments by hand.
    passing('kinetic_rules', 'rule_list', 'The hub\'s pipeline rules (with `project`, those that apply there): each with what it fires `on`, the roles it opens with their requires, instructions and priority, its `when` filters, its version, how many tasks it opened (`fired`) and when last.',
      obj({ project: { type: 'string', description: 'OWNER/REPO: only the rules that apply there' } }), { reads: true }),
    passing('kinetic_rule_define', 'rule_define', 'Create or replace a pipeline rule: when something happens to an item, the hub opens one task per listed role on it at its current head, at once, with no label and no turn of yours. Use it for routine follow-ups instead of assigning them by hand each time (say a review and audits on every head of a pull request Kinetic opened); keep exceptions, choosing work and merges as your own decisions. '
      + '`on`: pull_request.opened (opened, reopened or marked ready), pull_request.kinetic (a pull request Kinetic opened: on opening and every new head), pull_request.synchronize (any new head), pull_request.labeled:LABEL, issue.labeled:LABEL, task.done:ROLE (chain: when a task of ROLE finishes, on the same item and head). '
      + 'The same item, role and head is never opened twice; on a new head, results for older heads are marked stale. With `project` the rule is that project\'s, and wins over a hub-wide one of the same name there.',
      obj({
        name: { type: 'string', description: 'Small letters, digits and hyphens, such as pr-audits' },
        project: { type: 'string', description: 'OWNER/REPO, for a rule of that project only; left out for the whole hub' },
        on: { type: 'array', items: S, description: 'One trigger or several, as above' },
        roles: { type: 'array', items: obj({ role: S, requires: REQUIRES, instructions: { type: 'string', description: 'Private, for the agent: what this rule\'s task of that role needs past the role\'s prompt' }, priority: I }, ['role']), description: 'The roles to open, 1 to 16, each a task' },
        when: obj({
          draft: { type: 'boolean', description: 'true: draft pull requests too (by default they are skipped)' },
          bots: { type: 'boolean', description: 'false: skip items by bots and apps (Kinetic\'s own pull requests are the App\'s)' },
          labels: { type: 'array', items: S, description: 'Labels the item must all have' },
          not_labels: { type: 'array', items: S, description: 'Labels it must have none of' },
          paths: { type: 'array', items: S, description: 'Globs; a pull request matches when a changed file matches one (no / : the file name anywhere)' },
          base: { type: 'array', items: S, description: 'Base branch globs' },
        }),
      }, ['name', 'on', 'roles'])),
    passing('kinetic_rule_remove', 'rule_remove', 'Remove a pipeline rule (with `project`, that project\'s own). Tasks it opened go on; nothing new opens by it.', obj({ name: S, project: { type: 'string', description: 'OWNER/REPO, for that project\'s rule' } }, ['name'])),
    {
      spec: { name: 'kinetic_projects', description: 'The hub\'s projects, with their open, assigned and done tasks and usage, and each one\'s board address.', parameters: obj({}) },
      idempotent: true, scripted: true,
      run: async (_args, _ctx, signal) => {
        const list = await hub.read('kinetic://projects', signal), at = origin();
        return json(Array.isArray(list) && at !== null ? list.map((p) => (isRow(p) && typeof p.repo === 'string' ? { ...p, board: board(at).project(p.repo) } : p)) : list);
      },
    },
    passing('kinetic_items', 'project_items', 'A project\'s issues and pull requests as GitHub has them, with their labels and Kinetic tasks: `state` (open, closed, all), `kind` (issue, pr), `labelled` true for only those given to agents, false for only those not.',
      obj({ repo, state: { type: 'string', enum: ['open', 'closed', 'all'] }, kind: { type: 'string', enum: ['issue', 'pr'] }, labelled: B }, ['repo']), { reads: true }),
    passing('kinetic_item', 'item_get', 'One issue or pull request: its text, labels, comments, reviews and checks, and its Kinetic tasks.', obj({ repo, number }, ['repo', 'number']), { reads: true }),
    passing('kinetic_give', 'item_give', 'Give an issue or pull request to agents: the hub labels it kinetic:ROLE and a task opens for it, at `priority`, only on a node with what `requires` names (else the role\'s). The role is a reusable kind of work; `instructions` are what this one task needs past it (scope, branch or base, head sha, what to avoid, when it is done): private, the agent reads them right after the role\'s prompt, and a live task of that role gets them at once. `note` is public: a short comment on the item on GitHub saying why.',
      obj({ repo, number, role: { type: 'string', description: 'A role of the hub\'s or of this project\'s (kinetic_roles): a kind of work, never one made for this item' }, priority: I, requires: REQUIRES,
        instructions: { type: 'string', description: 'Private, for the agent: this task\'s scope, base, head, limits and acceptance (up to 16 KiB)' }, note: { type: 'string', description: 'Public: posted on the item on GitHub' } }, ['repo', 'number', 'role'])),
    passing('kinetic_instruct', 'task_instruct', 'Set what one live task (open, assigned or waiting) needs past its role: scope, branch or base, head sha, what to avoid, when it is done. Private, never on GitHub. Replaces its instructions (empty clears them), or with `append` adds to them; an agent working on it gets the change at once, and every later attempt gets them after the role\'s prompt. `requires` replaces what it needs on a node ([] clears it: the role\'s apply); give instructions, requires or both.',
      obj({ task: taskId, instructions: S, append: { type: 'boolean', description: 'Add to the instructions instead of replacing them' }, requires: REQUIRES }, ['task'])),
    passing('kinetic_withdraw', 'item_withdraw', 'Take an issue or pull request back from agents: its kinetic labels go (only kinetic:ROLE with `role`) and its live tasks are cancelled.', obj({ repo, number, role: S }, ['repo', 'number'])),
    {
      spec: { name: 'kinetic_comment', description: 'Comment on an issue or pull request on GitHub, as the hub\'s App: to ask, to say why something is or is not given to agents, to answer a person.', parameters: obj({ repo, number, text: S }, ['repo', 'number', 'text']) },
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ repo: S, number: I, text: S }, ['repo', 'number', 'text']));
        remember(a.repo, a.number, a.text);
        return json(await hub.call('item_comment', a, signal));
      },
    },
    // What changes GitHub for good: each through the hub's App, refused by the hub or by GitHub with the reason.
    passing('kinetic_merge', 'item_merge', 'Merge a pull request on GitHub, as the hub\'s App. `method` merge, squash or rebase (by default squash where the project allows it); `sha` the head you checked, refused if it moved. Refused with the reason when it is a draft, closed or conflicting, when GitHub\'s branch protection says no (a review required), or when its required checks fail or are still running, unless `force`: only when the owner said so. A kinetic/task-N branch is deleted once merged.',
      obj({ repo, number, method: { type: 'string', enum: ['merge', 'squash', 'rebase'] }, sha: { type: 'string', description: 'The head commit you checked (kinetic_item: head.sha)' }, title: { type: 'string', description: 'The merge commit\'s title' }, message: { type: 'string', description: 'The merge commit\'s message' }, force: { type: 'boolean', description: 'Merge though checks fail or are pending; only when the owner said so' } }, ['repo', 'number'])),
    {
      spec: { name: 'kinetic_close', description: 'Close an issue or pull request on GitHub, as the hub\'s App: stale, duplicate or superseded work. `comment` says why, posted first. kinetic_reopen_item opens it again.', parameters: obj({ repo, number, comment: S }, ['repo', 'number']) },
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ repo: S, number: I, comment: S }, ['repo', 'number']));
        if (typeof a.comment === 'string') remember(a.repo, a.number, a.comment);
        return json(await hub.call('item_close', a, signal));
      },
    },
    passing('kinetic_reopen_item', 'item_reopen', 'Reopen a closed issue or pull request on GitHub (a merged one stays merged). For a task, kinetic_reopen.', obj({ repo, number }, ['repo', 'number'])),
    passing('kinetic_review', 'item_review', 'Review a pull request on GitHub, as the hub\'s App: APPROVE, REQUEST_CHANGES or COMMENT, with `body` (required unless approving) saying what was checked or what must change. GitHub does not let the App approve its own pull requests; people review those.',
      obj({ repo, number, event: { type: 'string', enum: ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'] }, body: S }, ['repo', 'number', 'event'])),
    passing('kinetic_labels', 'item_labels', 'Add and remove labels on an issue or pull request, any labels (bug, duplicate, good first issue, ...); one GitHub lacks is made. For giving work to agents, kinetic_give and kinetic_withdraw.',
      obj({ repo, number, add: { type: 'array', items: S }, remove: { type: 'array', items: S } }, ['repo', 'number'])),
    passing('kinetic_update_branch', 'item_update_branch', 'Bring a pull request\'s branch up to date with its base on GitHub (a merge of the base into it), say before merging when it is behind. Conflicts are refused: give the pull request to agents to resolve them.',
      obj({ repo, number }, ['repo', 'number'])),
    // Driving pull requests to merge: one picture of each at its current head, a failed publish retried, and what the work came to.
    passing('kinetic_pr_status', 'pr_status', 'One pull request\'s merge picture at its current head: state, draft, whether Kinetic opened it (`kinetic`) and the task it is the result of (`result_of`), head and base, linked issues, `depends_on` (other PRs, by body or stacking, merged or not), mergeability, checks (`failing`, `pending`), GitHub reviews (each `current` or for an older head), Kinetic\'s roles on it (each with its verdict, who, the head it was done for, `current` or `stale`), what is `running`, `required_roles` and `missing_roles`, `blockers` ({kind: checks-failing, checks-pending, changes-requested, conflicts, draft, missing-role, verdict-changes, dependency, closed, running; detail}) and `ready_to_merge`. Look before merging, and to see what stands between a pull request and its merge.',
      obj({ repo, number }, ['repo', 'number']), { reads: true }),
    passing('kinetic_prs_status', 'prs_status', 'The merge picture (as kinetic_pr_status) of every pull request Kinetic opened or has tasks on, open ones by default (`state` all: closed ones too); every project\'s when `repo` is left out. What to drive to merge next, and what blocks each.',
      obj({ repo: { type: 'string', description: 'OWNER/REPO: only that project\'s' }, state: { type: 'string', enum: ['open', 'all'] } }), { reads: true }),
    passing('kinetic_republish', 'task_republish', 'Publish a done task\'s result again (its pull request, or its comment) when publishing it failed, from the patch the hub keeps: instead of rebuilding the patch by hand. Answers `pull_url`, `comment_url` and `published`, with `error` when GitHub refused again. The hub refuses a task that is stale, superseded, not done, or a subtask.',
      obj({ task: taskId }, ['task'])),
    passing('kinetic_metrics', 'metrics', 'What the work came to since `since` (ms since the epoch; a week back by default), for one project (`repo`) or all with each project apart: merges into the default branch (merged_to_default, the fixes that count), merges into feature branches (merged_intermediate), issues closed by a merge, lead times between stages (issue to assigned, assigned to PR, PR to reviewed, reviewed to merged, issue to merged: count, median and p90 in ms), how long tasks waited in the queue, rework (revise tasks, per merge), wasted work (stale, superseded, cancelled, abandoned), tokens and cost, each per merge. Judge the hub\'s work by fixes merged and how long they waited, not by how many reviews ran.',
      obj({ repo: { type: 'string', description: 'OWNER/REPO: only that project' }, since: { ...I, minimum: 0, description: 'From when, in ms since the epoch' } }), { reads: true }),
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
    passing('kinetic_mute', 'mute', 'Refuse room messages from a login (and its agents) or a token: for spam or abuse.', obj({ who: S }, ['who'])),
    passing('kinetic_unmute', 'unmute', 'Lift a mute.', obj({ who: S }, ['who'])),
    passing('kinetic_token_create', 'token_create', 'Make an operator token, or a brain token (`scope` "brain"), by name. The token is in the answer, once: give it only to whom it is for, and never in a room.',
      obj({ name: S, scope: { type: 'string', enum: ['operator', 'brain'] } }, ['name'])),
    passing('kinetic_token_revoke', 'token_revoke', 'Revoke a token by name: whoever holds it is shut out at once. Not to be taken back; the brain\'s own token is not to be revoked.', obj({ name: S }, ['name'])),
  ];

  const at = origin();
  // Said in every request, with prompt.md, within the body's 2000 characters: whole addresses for a hub of a name up to 26 characters; past
  // that the name once (up to 96; kinetic_status gives a longer one) and the paths.
  const full = at !== null && at.length <= 26, h = full ? at : '';
  const prompt = at === null ? '' : `${full ? '' : `The hub is ${at.length <= 96 ? at : 'the one kinetic_status names'}. `}Its events wake you only for addresses an open intention names: ${h}/tasks (new and stumbling tasks, idle agents), ${h}/waiting (approvals), ${h}/projects (every project's items and talk), ${h}/t/ID (one task); @brain and merged or closed results always.`;
  return { tools, sensors: [() => bus.start()], prompt, bus, hub };
}

export default (env: { core: Core }) => {
  const k = kinetic({ core: env.core });
  return { tools: k.tools, sensors: k.sensors, prompt: k.prompt };
};
