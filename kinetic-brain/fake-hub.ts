import type { Server, ServerWebSocket } from 'bun';

// A Kinetic hub for the kit's tests: the subset of the bus (hello, auth {token}, subscribe {topics,
// since} with replay, `event` notifications, the topics `items` (pr.status too), `results`, `capacity` and `rules` among them) and of MCP
// over HTTP (tools/call, tools/list, resources/read with a bearer token) that the brain uses, over an
// event log the test writes to and the projects' issues and pull requests it sets. Tasks keep their
// private instructions (item_give's, pending until the task opens; task_instruct's), context and scope as the hub does, and
// what a task requires on a node (item_give's, task_instruct's, a role's default). Pull requests' merge pictures
// (pr_status, prs_status) are canned, or the test's own in `prs`; task_republish and metrics answer as the hub would, and so do
// Kinetic 1.2's guide, draft_status, draft_publish and ask, 1.3's draft_round, 1.5.2's pr_hold and pr_release and 1.6's
// backlog (an older hub answers Unknown tool; `lacks` names tools a hub of the test does not have).

type Row = Record<string, unknown>;
export interface Ev { seq: number; ts: number; type: string; subject: string; data: Row }
interface Peer { authed: string | null; topics: Set<string> | null }

/** A plausible merge picture of a pull request Kinetic opened, as pr_status gives it: open, reviewed and checked, one role missing. */
export function prStatus(repo: string, number: number): Row {
  const sha = 'abcdef01'.repeat(5);
  return {
    repo, number, url: `https://github.com/${repo}/pull/${number}`, title: 'Fix the crash on ARM', state: 'open', draft: false, author: 'kinetic-hub[bot]', kinetic: true,
    result_of: { task: '7', number: 3, kind: 'issue', role: 'fix' }, head: { sha, ref: 'kinetic/task-7' }, base: { ref: 'main' }, labels: [], linked_issues: [3], depends_on: [],
    mergeable: true, mergeable_state: 'clean', checks: { state: 'success', failing: [], pending: [] }, reviews: { state: 'none', reviews: [] },
    roles: [{ role: 'review', task: '8', state: 'done', verdict: 'approve', by: 'alice', ref: sha, current: true, stale: false }], running: [], stale: [],
    required_roles: ['review', 'audit'], missing_roles: ['audit'], blockers: [{ kind: 'missing-role', detail: 'no audit at the current head' }], ready_to_merge: false, computed_at: Date.now(),
  };
}

const family = (type: string): string => {
  const f = type.split('.')[0]!;
  return f === 'task' ? 'tasks' : f === 'node' ? 'nodes' : f === 'room' ? 'rooms' : f === 'role' ? 'roles' : f === 'project' ? 'projects' : f === 'item' ? 'items' : f === 'result' ? 'results' : f === 'hub' ? 'capacity' : f === 'rule' ? 'rules' : f === 'pr' || f === 'draft' ? 'items' : f;
};

/** Kinetic 1.5's notes on instructions, in short: bare references the context does not cover, and SCOPE: lines. */
function notesOn(text: unknown, context: unknown): string[] {
  if (typeof text !== 'string') return [];
  const covered = new Set((Array.isArray(context) ? context : []).flatMap((c) => Object.values(c as Row).map(String)));
  const bare = [...text.matchAll(/\b(?:task|design|decision)\s+(\d+)\b/gi)].filter((m) => !covered.has(m[1]!)).map((m) => `"${m[0]}"`);
  const notes: string[] = [];
  if (bare.length) notes.push(`The instructions refer to ${bare.join(', ')}: the agent sees only its own item's room, so a bare number means nothing to it. Attach the work with context.`);
  if (/^\s*SCOPE:/m.test(text)) notes.push('The instructions contain SCOPE:, which is a line agents write in their final report, not instructions. Give scope as a field (item_give scope: "partial" or "fix").');
  return notes;
}

/** The tools Kinetic 1.2 and later brought for its lead: a hub before them answers Unknown tool. */
const V12 = new Set(['guide', 'draft_status', 'draft_publish', 'ask', 'draft_round', 'pr_hold', 'pr_release', 'backlog', 'backlog_decide']);

/** A backlog as Kinetic 1.6 gives it: one entry a person waits on, one fix after triage, a round. */
export function backlogOf(): Row {
  return {
    total: 3, takeable: 3, fillable: 2, free: 2, computed_at: Date.now(), excluded: { in_flight: 4, held: 1, asked: 0, out_of_rounds: 0 },
    projects: [{ repo: 'octo/proj', entries: 3, source: 'github', fetched_at: Date.now(), truncated: false }],
    entries: [
      { repo: 'octo/proj', number: 9, kind: 'pr', title: 'Speed up', url: 'https://github.com/octo/proj/pull/9', author: 'bob', next_role: 'review', step: 'triage', why: "@bob's pull request, no Kinetic task yet", since: 0, age_ms: 7_200_000, people: true, requires: [], overlaps: [], takers: [{ pin: 'p1', name: 'atlas' }], assign: { pin: 'p1', name: 'atlas' } },
      { repo: 'octo/proj', number: 4, kind: 'issue', title: 'Docs typo', url: 'https://github.com/octo/proj/issues/4', author: 'dave', next_role: 'fix', step: 'fix', why: 'triage (task 6) finished with PATHS docs/, 1 ACCEPT; no writer since', since: 0, age_ms: 600_000, people: false, requires: ['make'], overlaps: [{ number: 3, paths: ['docs/'] }], paths: ['docs/'], accept: 1, takers: [{ pin: 'p1', name: 'atlas' }] },
      { repo: 'octo/proj', number: 3, kind: 'issue', title: 'Crash on start', url: 'https://github.com/octo/proj/issues/3', author: 'carol', next_role: 'fix', step: 'round', why: 'checks fail at Kinetic\'s head of #40', since: 0, age_ms: 60_000, people: false, requires: [], overlaps: [], round: { from: 'checks', pull: 40 }, takers: [{ pin: 'p2', name: 'borealis' }], assign: { pin: 'p2', name: 'borealis' } },
    ],
  };
}

/** older: a hub from before the topic capacity (and rules), which refuses both and has none of 1.2's tools; 'rules': one from before pipeline rules only. */
export function fakeHub(o: { tokens: Record<string, string>; older?: boolean | 'rules'; lacks?: string[] }) {
  const events: Ev[] = [];
  const sockets = new Set<ServerWebSocket<Peer>>();
  const calls: { tool: string; args: Row; auth: string | null }[] = [];
  const update: Row = { running: null, automatic: false, phase: 'idle', target: null, detail: '', at: 100 };
  const auths: string[] = [];
  const subscribes: { topics: string[]; since?: number }[] = [];
  /** What the lead's kit told of its model (lead.status, Kinetic 1.11.5). */
  const statuses: Row[] = [];
  const tasks = new Map<string, Row>();
  const waiting: Row[] = [];
  /** The projects, and their issues and pull requests by OWNER/REPO, as GitHub has them. */
  const projects: Row[] = [];
  const items = new Map<string, Row[]>();
  const roles: Row[] = [{ name: 'review', prompt: 'Review it.', version: 1 }];
  /** What a tool answers, when the test says; otherwise what the hub would. */
  const answers = new Map<string, (args: Row, name: string) => unknown>();
  /** What capacity answers, and the nodes. */
  const leadActions: Row[] = [];
  const capacity: Row = { free: 0, running: 0, queue: { open: 0, takeable: 0 }, idle: false };
  const nodes: Row[] = [];
  const previews = new Map<Row, string>();
  let plan = 0;
  /** Pipeline rules, as rule_define keeps them. */
  const rules: Row[] = [];
  /** Instructions item_give asked for, by `OWNER/REPO#N ROLE`, until the task opens. */
  const pending = new Map<string, string>();
  /** The id of the next task item_give opens. */
  let nextTask = 100;
  /** What item_give said the task requires on a node, likewise. */
  const requires = new Map<string, string[]>();
  /** Pull requests' merge pictures by `OWNER/REPO#N`, as pr_status answers them; one not set is a plausible canned one. */
  const prs = new Map<string, Row>();
  /** Holds on merges by `OWNER/REPO#N`, as pr_hold keeps them. */
  const holds = new Map<string, Row>();
  let connections = 0;

  const send = (ws: ServerWebSocket<Peer>, m: Row): void => { ws.send(JSON.stringify({ jsonrpc: '2.0', ...m })); };
  const matches = (p: Peer, e: Ev): boolean => p.topics !== null && (p.topics.has('all') || p.topics.has(family(e.type)));
  function push(type: string, subject: string, data: Row = {}): Ev {
    const e: Ev = { seq: events.length + 1, ts: Date.now(), type, subject, data };
    events.push(e);
    for (const ws of sockets) if (matches(ws.data, e)) send(ws, { method: 'event', params: e });
    return e;
  }
  const brainOf = (req: Request): string | null => {
    const bearer = /^Bearer (\S+)$/.exec(req.headers.get('authorization') ?? '')?.[1];
    return bearer === undefined ? null : o.tokens[bearer] ?? null;
  };
  class Refusal extends Error {}
  function tool(name: string, a: Row, brain: string): unknown {
    const answer = answers.get(name);
    if (answer !== undefined) return answer(a, name);
    switch (name) {
      case 'task_get': { const t = tasks.get(String(a.id)); if (!t) throw new Refusal('No such task'); return a.journal === false ? { ...t, journal: undefined } : t; }
      case 'tasks_list': return [...tasks.values()].filter((t) => a.repo === undefined || t.repo === a.repo);
      case 'project_items': {
        if (!projects.some((p) => p.repo === a.repo)) throw new Refusal(`No project ${a.repo}`);
        const live = (i: Row): boolean => [...tasks.values()].some((t) => t.repo === a.repo && t.number === i.number && ['open', 'assigned', 'waiting'].includes(String(t.state)));
        return (items.get(String(a.repo)) ?? []).filter((i) => (a.state === undefined || a.state === 'all' || i.state === a.state) && (a.kind === undefined || i.kind === a.kind)
          && (a.live === undefined || live(i) === a.live));
      }
      case 'item_get': {
        const i = (items.get(String(a.repo)) ?? []).find((x) => x.number === a.number);
        if (!i) throw new Refusal(`No item ${a.repo}#${a.number}`);
        return i;
      }
      case 'item_give': {
        // As Kinetic 1.5 gives: the hub opens the task itself, writes nothing on GitHub (no label), and notes what an agent will find hard to use.
        const i = (items.get(String(a.repo)) ?? []).find((x) => x.number === a.number);
        if (!i) throw new Refusal(`No item ${a.repo}#${a.number}`);
        if (!roles.some((r) => r.name === a.role && (r.project === undefined || r.project === a.repo))) throw new Refusal(`No role ${a.role} for ${a.repo}`);
        if (a.scope !== undefined && a.scope !== 'partial' && a.scope !== 'fix') throw new Refusal('scope is partial or fix');
        if (a.context !== undefined && (!Array.isArray(a.context) || a.context.length > 10 || !a.context.every((c) => typeof c === 'object' && c !== null && ['task', 'message', 'item'].some((k) => k in c))))
          throw new Refusal('context is up to 10 of {task}, {message} or {item}');
        const id = String(nextTask++);
        tasks.set(id, { id: Number(id), repo: a.repo, kind: i.kind, number: a.number, role: a.role, title: i.title, state: 'open', attempts: [],
          ...(a.context !== undefined ? { context: a.context } : {}), ...(a.scope !== undefined ? { scope: a.scope } : {}) });
        push('task.opened', id, { repo: a.repo, number: a.number, role: a.role, origin: 'lead' });
        // As the hub keeps them: pending until the task opens (never on GitHub, unlike the note).
        if (typeof a.instructions === 'string') pending.set(`${a.repo}#${a.number} ${a.role}`, a.instructions);
        // And what it requires on a node, likewise until the task opens.
        if (Array.isArray(a.requires)) requires.set(`${a.repo}#${a.number} ${a.role}`, a.requires as string[]);
        const notes = notesOn(a.instructions, a.context);
        return { repo: a.repo, number: a.number, kind: i.kind, role: a.role, task: id, opened: true, ...(typeof a.instructions === 'string' ? { instructions: { pending: true } } : {}),
          ...(Array.isArray(a.requires) ? { requires: { value: a.requires, pending: true } } : {}), ...(Array.isArray(a.context) ? { context: a.context } : {}),
          ...(a.scope !== undefined ? { scope: a.scope } : {}), ...(notes.length ? { notes } : {}) };
      }
      case 'item_withdraw': {
        const i = (items.get(String(a.repo)) ?? []).find((x) => x.number === a.number);
        if (!i) throw new Refusal(`No item ${a.repo}#${a.number}`);
        const cancelled: string[] = [];
        for (const t of tasks.values()) {
          if (t.repo !== a.repo || t.number !== a.number || !['open', 'assigned', 'waiting'].includes(String(t.state)) || (a.role !== undefined && t.role !== a.role)) continue;
          t.state = 'cancelled';
          cancelled.push(String(t.id));
          push('task.cancelled', String(t.id), { reason: 'withdrawn by the lead' });
        }
        return { repo: a.repo, number: a.number, cancelled };
      }
      case 'item_comment': {
        const i = (items.get(String(a.repo)) ?? []).find((x) => x.number === a.number);
        if (!i) throw new Refusal(`No item ${a.repo}#${a.number}`);
        // As GitHub tells it back: by the App, with the beginning of the text.
        const text = String(a.text);
        push('item.commented', `${a.repo}#${a.number}`, { repo: a.repo, number: a.number, kind: i.kind, title: i.title, author: 'kinetic-hub[bot]', excerpt: text.length > 40 ? `${text.slice(0, 40)}...` : text });
        return { repo: a.repo, number: a.number, url: `https://github.com/${a.repo}/issues/${a.number}#issuecomment-1` };
      }
      // What changes GitHub for good, as the hub does it through the App: refused with the reason, else done.
      case 'item_merge': case 'item_close': case 'item_reopen': case 'item_review': case 'item_labels': case 'item_update_branch': {
        const i = (items.get(String(a.repo)) ?? []).find((x) => x.number === a.number);
        if (!i) throw new Refusal(`No item #${a.number} in ${a.repo}`);
        const at = `${a.repo}#${a.number}`;
        if (name === 'item_merge') {
          if (i.kind !== 'pr') throw new Refusal(`${at} is an issue, not a pull request`);
          const h = holds.get(at);
          if (h !== undefined) throw new Refusal(`${at} is held on the hub by ${h.by} (${h.by_kind}): ${h.why}. Settle that, then release it with pr_release (a lead releases only what a lead held; force does not go past a hold)`);
          if (i.state !== 'open') throw new Refusal(`${at} is closed`);
          if (i.checks === 'pending' && a.force !== true) throw new Refusal(`${at} is not ready: checks pending: test. Wait for them, or pass force: true if the owner said to merge anyway`);
          i.state = 'closed'; i.merged = true;
          push('item.closed', at, { repo: a.repo, number: a.number, kind: 'pr', title: i.title, state: 'closed', merged: true, by: 'kinetic-hub[bot]' });
          return { repo: a.repo, number: a.number, merged: true, sha: 'f'.repeat(40), message: 'Pull Request successfully merged', method: a.method ?? 'squash' };
        }
        if (name === 'item_close' || name === 'item_reopen') {
          const to = name === 'item_close' ? 'closed' : 'open';
          if (i.state === to) throw new Refusal(`${at} is already ${to}`);
          if (typeof a.comment === 'string') push('item.commented', at, { repo: a.repo, number: a.number, kind: i.kind, title: i.title, author: 'kinetic-hub[bot]', excerpt: a.comment.length > 40 ? `${a.comment.slice(0, 40)}...` : a.comment });
          i.state = to;
          return { repo: a.repo, number: a.number, kind: i.kind, state: to };
        }
        if (name === 'item_review') {
          if (a.event !== 'APPROVE' && !a.body) throw new Refusal('body says why: GitHub requires it to request changes');
          if (a.event === 'APPROVE' && i.author === 'kinetic-hub[bot]') throw new Refusal(`The review on ${at} was not posted: GitHub answered 422: Unprocessable Entity (Can not approve your own pull request)`);
          return { repo: a.repo, number: a.number, event: a.event, id: 1, state: String(a.event).toLowerCase(), url: `https://github.com/${a.repo}/pull/${a.number}#pullrequestreview-1` };
        }
        if (name === 'item_labels') {
          const have = Array.isArray(i.labels) ? i.labels as string[] : [];
          const remove = Array.isArray(a.remove) ? a.remove as string[] : [], add = (Array.isArray(a.add) ? a.add as string[] : []).filter((l) => !have.includes(l));
          i.labels = [...have.filter((l) => !remove.includes(l)), ...add];
          return { repo: a.repo, number: a.number, labels: i.labels, added: add, removed: have.filter((l) => remove.includes(l)) };
        }
        return { repo: a.repo, number: a.number, updated: true, message: 'Updating pull request branch.' };
      }
      case 'role_define': {
        const at = roles.findIndex((r) => r.name === a.name && r.project === a.project);
        const had = at === -1 ? undefined : roles[at]!.requires;
        const req = Array.isArray(a.requires) ? (a.requires.length ? a.requires : undefined) : had;
        const role = { name: a.name, prompt: a.prompt, version: at === -1 ? 1 : Number(roles[at]!.version) + 1, ...(a.project ? { project: a.project } : {}), ...(req ? { requires: req } : {}) };
        if (at === -1) roles.push(role); else roles[at] = role;
        return { name: a.name, version: role.version, ...(a.project ? { project: a.project } : {}), ...(req ? { requires: req } : {}) };
      }
      case 'rule_define': {
        if (!Array.isArray(a.roles) || a.roles.length === 0) throw new Refusal('roles is a list of 1 to 16 {role, requires?, instructions?, priority?}');
        const on = Array.isArray(a.on) ? a.on : [a.on];
        const at = rules.findIndex((r) => r.name === a.name && (r.project ?? null) === (a.project ?? null));
        const rule = { name: a.name, project: a.project ?? null, on, roles: a.roles, when: a.when ?? {}, version: at === -1 ? 1 : Number(rules[at]!.version) + 1, updated_at: Date.now(), fired: 0, last_fired_at: null };
        if (at === -1) rules.push(rule); else rules[at] = rule;
        push('rule.defined', String(a.name), { ...(a.project ? { project: a.project } : {}), on, roles: a.roles, when: rule.when, version: rule.version, by: { token: brain, scope: 'brain' } });
        return { name: a.name, ...(a.project ? { project: a.project } : {}), version: rule.version, rule };
      }
      case 'rule_list': return { rules: rules.filter((r) => a.project === undefined || r.project === null || r.project === a.project) };
      case 'rule_remove': {
        const at = rules.findIndex((r) => r.name === a.name && (r.project ?? null) === (a.project ?? null));
        if (at === -1) throw new Refusal(`No rule ${a.name}${a.project ? ` in ${a.project}` : ''}`);
        rules.splice(at, 1);
        push('rule.removed', String(a.name), { ...(a.project ? { project: a.project } : {}), by: { token: brain, scope: 'brain' } });
        return { removed: a.name, ...(a.project ? { project: a.project } : {}) };
      }
      case 'pr_status': {
        const set = prs.get(`${a.repo}#${a.number}`);
        if (set !== undefined) return set;
        if (typeof a.repo !== 'string' || typeof a.number !== 'number') throw new Refusal('repo is OWNER/NAME and number an integer');
        const p = prStatus(a.repo, a.number), h = holds.get(`${a.repo}#${a.number}`) ?? null;
        return h === null ? p : { ...p, held: h, blockers: [{ kind: 'held', detail: `held by ${h.by} (${h.by_kind}): ${h.why}` }, ...(p.blockers as Row[])] };
      }
      // Kinetic 1.5.2: holds on the hub, never on GitHub.
      case 'pr_hold': {
        if (typeof a.why !== 'string' || a.why.trim() === '' || a.why.length > 500) throw new Refusal('why is 1 to 500 characters saying what has to be settled before it may be merged');
        const h = { by: brain, by_kind: 'lead', why: a.why.trim(), at: Date.now() };
        holds.set(`${a.repo}#${a.number}`, h);
        push('pr.held', `${a.repo}#${a.number}`, { repo: a.repo, number: a.number, ...h });
        return { repo: a.repo, number: a.number, held: h };
      }
      // Kinetic 1.11.4: from the lead, a proposal the operators decide.
      case 'task_scope_correct':
        return { proposed: true, request: 900, room: '#operators' };
      case 'pr_release': {
        const h = holds.get(`${a.repo}#${a.number}`);
        if (h === undefined) throw new Refusal(`${a.repo}#${a.number} is not held`);
        if (h.by_kind !== 'lead') throw new Refusal(`${a.repo}#${a.number} is held by ${h.by} (${h.by_kind}): only an operator or a maintainer of ${a.repo} releases it`);
        holds.delete(`${a.repo}#${a.number}`);
        push('pr.released', `${a.repo}#${a.number}`, { repo: a.repo, number: a.number, by: brain, by_kind: 'lead', held: h });
        return { repo: a.repo, number: a.number, released: h };
      }
      // Kinetic 1.6: the real backlog.
      case 'backlog': {
        const b = backlogOf(), entries = (b.entries as Row[]).filter((e) => a.repo === undefined || e.repo === a.repo);
        return { ...b, entries: entries.slice(0, typeof a.limit === 'number' ? a.limit : 50) };
      }
      // Kinetic 1.8: the lead's answers, each on its own.
      case 'backlog_decide': return { decisions: (a.decisions as Row[]).map((d) => (d.decision === 'defer' && d.until === undefined ? { repo: d.repo, number: d.number, error: 'defer needs until' }
        : { repo: d.repo, number: d.number, next_role: 'fix', decision: d.decision, ...(d.until ? { until: d.until } : {}) })) };
      case 'draft_round': {
        if (a.from !== 'review' && a.from !== 'checks') throw new Refusal('from is review or checks');
        if (typeof a.why !== 'string' || a.why.trim() === '') throw new Refusal('why is 1 to 500 characters: what the round answers');
        if (a.number !== 3 && a.number !== 40) throw new Refusal(`${a.repo}#${a.number} has no draft with a pull request`);
        return { repo: a.repo, number: 3, pull: 40, round: 1, task: String(nextTask++), findings: ['C1'] };
      }
      case 'prs_status': {
        const all = prs.size > 0 ? [...prs.values()] : [prStatus('octo/proj', 12)];
        return { prs: all.filter((p) => (a.repo === undefined || p.repo === a.repo) && (a.state === 'all' || p.state === 'open')) };
      }
      case 'task_republish': {
        const t = tasks.get(String(a.task));
        if (!t) throw new Refusal('No such task');
        if (t.state !== 'done') throw new Refusal(`Task ${a.task} is ${t.state}; only a done task's result is published again`);
        if (t.parent !== undefined) throw new Refusal(`Task ${a.task} is a subtask; its parent publishes`);
        return { task: String(a.task), pull_url: `https://github.com/${t.repo}/pull/${Number(t.number) + 100}`, comment_url: null, published: true };
      }
      case 'metrics': {
        const since = typeof a.since === 'number' ? a.since : Date.now() - 7 * 86_400_000;
        const lead = (median: number) => ({ count: 3, median_ms: median, p90_ms: median * 3 });
        const per = { merged_to_default: { count: 3, prs: [{ repo: 'octo/proj', number: 12 }] }, merged_intermediate: { count: 1, prs: [] }, issues_closed_by_merge: 2, lead_times: { issue_to_assigned: lead(60_000), assigned_to_pr: lead(1_800_000), pr_to_reviewed: lead(900_000), reviewed_to_merged: lead(7_200_000), issue_to_merged: lead(10_000_000) },
          queue_wait: lead(120_000), rework: { revise_tasks: 2, per_merged: 0.67 }, wasted: { stale: 1, superseded: 0, cancelled: 1, abandoned: 0 }, tokens: { total: 900_000, per_merged: 300_000 }, cost_usd: { total: 9, per_merged: 3 } };
        // As 1.2 gives them: activity before outcomes in the hub's own order.
        const activity = { queue_wait: lead(120_000), tasks: { opened: 12, done: 9 } };
        const outcomes = { drafts: { merged: 2, merged_as_published: 1, closed_unmerged: 0 }, per_merged_fix: { tasks: 4, tokens: 300_000, writer_rounds: 1.5 }, discarded: { tasks: 2, share: 0.17, duplicates_refused: 1 } };
        return { since, until: Date.now(), repo: a.repo ?? null, activity, ...per, outcomes, projects: a.repo === undefined ? [{ repo: 'octo/proj', activity, ...per, outcomes }] : [] };
      }
      case 'token_create': return { name: a.name, scope: a.scope === 'brain' ? 'lead' : a.scope ?? 'operator', token: 'kht_made-by-the-fake-hub-0000000000' };
      // Kinetic 1.2: the lead's playbook, drafts, and asking a person.
      case 'guide': return { guide: 'You are the lead of this Kinetic hub.', roles: [{ name: 'triage', kind: 'read', use: 'first, for any issue that is not trivial' }, { name: 'fix', kind: 'write', use: 'the one writer of an item' }] };
      case 'draft_status': {
        if (a.number !== 3) throw new Refusal(`${a.repo}#${a.number} has no draft`);
        return { repo: a.repo, number: 3, current: 2, revisions: [{ n: 1, task: '7' }, { n: 2, task: '9' }], required: ['review'], verdicts: [{ role: 'review', verdict: 'approve', revision: 2 }], blockers: [], ready: true, rounds: { budget: 3, granted: 0, used: 2, left: 1 }, overlaps: [] };
      }
      case 'draft_breaking':
        if (a.revision !== 2) throw new Refusal('stale draft revision');
        return { corrected: true, revision: a.revision, replaces: a.replaces };
      case 'draft_publish': {
        if (typeof a.why !== 'string' || a.why.trim() === '') throw new Refusal('why is 1 to 500 characters: why the draft is ready to go out');
        return { repo: a.repo, number: a.number, revision: 2, published: true, pull_url: `https://github.com/${a.repo}/pull/40` };
      }
      case 'ask': {
        if (typeof a.who !== 'string' || typeof a.text !== 'string') throw new Refusal('Give who and text, or question');
        if (typeof a.room !== 'string') throw new Refusal('Give room, or task');
        const e = push('room.message', a.room, { from: { kind: 'brain', name: brain }, kind: 'question', text: a.text, mentions: [a.who], ...(Array.isArray(a.options) ? { options: a.options } : {}) });
        return { question: e.seq, room: a.room, answer: null };
      }
      case 'waiting_list': return waiting;
      case 'capacity': return capacity;
      case 'lead_actions': {
        for (const row of leadActions) if (row.id === a.ack) row.acknowledged = true;
        return { actions: leadActions };
      }
      case 'hub_update_status': return update;
      case 'hub_update': return Object.assign(update, { running: '1.0', phase: 'updating', target: '1.1', detail: 'Requested', at: 200 });
      case 'nodes_list': return { nodes };
      case 'node_get': { const n = nodes.find((x) => x.pin === a.pin); if (!n) throw new Refusal('No such node'); return { node: n, attempts: [], history: [] }; }
      case 'node_hold':
      case 'node_resources':
      case 'node_cleanup': {
        const n = nodes.find((x) => x.pin === a.pin);
        if (!n) throw new Refusal('No such node');
        if (name === 'node_hold') {
          n.held = a.hold;
          return { pin: n.pin, hold: n.held };
        }
        if (name === 'node_resources') return { pin: n.pin, resources: n.resources };
        if (!('preview' in a)) {
          const preview = `Plan:${++plan}/X+y=`;
          previews.set(n, preview);
          return { preview, applied: false };
        }
        if (a.preview !== previews.get(n)) throw new Refusal('Invalid cleanup preview');
        previews.delete(n);
        return { applied: true };
      }
      case 'events_since': return events.filter((e) => e.seq > Number(a.since ?? 0));
      case 'room_post': {
        const e = push('room.message', String(a.room), {
          from: { kind: 'brain', name: brain }, kind: a.kind ?? 'message', text: a.text,
          mentions: Array.isArray(a.mentions) ? a.mentions : [], ...(a.reply_to !== undefined ? { reply_to: a.reply_to } : {}), ...(a.decision ? { decision: a.decision } : {}),
        });
        return { seq: e.seq, room: a.room };
      }
      case 'role_remove': {
        const at = roles.findIndex((r) => r.name === a.name && r.project === a.project);
        if (at === -1) throw new Refusal(`No role ${a.name}${a.project ? ` in ${a.project}` : ''}`);
        if ([...tasks.values()].some((t) => t.role === a.name && ['open', 'assigned', 'waiting'].includes(String(t.state)))) throw new Refusal(`Role ${a.name} has open tasks; cancel them first`);
        roles.splice(at, 1);
        return { removed: a.name, ...(a.project ? { project: a.project } : {}) };
      }
      case 'task_instruct': {
        const t = tasks.get(String(a.task));
        if (!t) throw new Refusal('No such task');
        if (a.instructions === undefined && a.requires === undefined && a.context === undefined) throw new Refusal('Give instructions, requires, context or some of them');
        if (a.context !== undefined) t.context = a.context;
        if (a.instructions === undefined && a.requires === undefined) return { task: String(a.task), context: a.context, delivered: t.state !== 'open' };
        if (a.instructions === undefined) { t.requires = a.requires; push('task.required', String(a.task), { requires: a.requires }); return { task: String(a.task), requires: a.requires }; }
        if (!['open', 'assigned', 'waiting'].includes(String(t.state))) throw new Refusal(`Task ${a.task} is ${t.state}; instructions are for live tasks`);
        const text = String(a.instructions).trim();
        if (a.append === true && !text) throw new Refusal('Give the instructions to add');
        const next = a.append === true && t.instructions ? `${t.instructions}\n\n${text}` : text;
        if (Buffer.byteLength(next) > 16 * 1024) throw new Refusal('Instructions are at most 16384 bytes');
        t.instructions = next || null;
        push('task.instructed', String(a.task), { instructions: next, length: Buffer.byteLength(next), append: a.append === true, by: { token: brain, scope: 'brain' } });
        const notes = notesOn(next, t.context);
        return { task: String(a.task), length: Buffer.byteLength(next), delivered: t.state !== 'open', ...(a.context !== undefined ? { context: a.context } : {}), ...(notes.length ? { notes } : {}) };
      }
      default: return { ok: true };
    }
  }

  const server: Server<Peer> = Bun.serve<Peer>({
    port: 0,
    async fetch(req, srv) {
      const url = new URL(req.url);
      if (url.pathname === '/bus/v1') return srv.upgrade(req, { data: { authed: null, topics: null } }) ? undefined : new Response('upgrade', { status: 400 });
      if (url.pathname !== '/mcp' || req.method !== 'POST') return new Response('not found', { status: 404 });
      const brain = brainOf(req);
      if (brain === null) return Response.json({ error: 'unauthorized' }, { status: 401 });
      const m = await req.json() as Row;
      const ok = (result: unknown) => Response.json({ jsonrpc: '2.0', id: m.id, result });
      const params = (m.params ?? {}) as Row;
      if (m.method === 'tools/list') {
        calls.push({ tool: 'tools/list', args: {}, auth: brain });
        const list = answers.get('tools/list');
        if (list) return ok(list({}, 'tools/list'));
        const pins = { revision: { type: 'integer' }, index: { type: 'integer' }, digest: { type: 'string' } };
        const correction = { revision: pins.revision, replaces: { type: 'array', items: { type: 'object', properties: { ...pins, superseded_by: { type: 'object', properties: pins } } } } };
        const legacy = o.lacks?.includes('correction');
        if (o.lacks?.includes('superseded_by')) Reflect.deleteProperty(correction.replaces.items.properties, 'superseded_by');
        const sha = { type: 'string', pattern: '^[0-9a-f]{40}$' };
        const breaking = { name: 'draft_breaking', inputSchema: { type: 'object', required: ['repo', 'number', 'why', ...(legacy ? ['text'] : [])],
          properties: { text: { type: 'string' }, ...(!legacy && correction),
            ...(!legacy && !o.lacks?.includes('head') && { head: sha }), ...(!legacy && !o.lacks?.includes('tree') && { tree: sha }) } } };
        const tools: Row[] = ['tasks_list', 'task_get', 'role_define', 'task_prioritize', 'room_post', 'project_items', 'item_get', 'item_give', 'item_withdraw', 'item_comment', 'item_merge', 'item_close', 'item_reopen', 'item_review', 'item_labels', 'item_update_branch', 'task_instruct', 'role_remove', 'token_create', 'token_revoke', 'mute', 'unmute', 'capacity', 'hub_update_status', 'hub_update', 'nodes_list', 'node_get', 'node_hold', 'node_resources', 'node_cleanup', 'rule_define', 'rule_list', 'rule_remove', 'pr_status', 'prs_status', 'task_republish', 'metrics'].map((n) => ({ name: n }));
        if (o.lacks?.includes('outcomes')) tools.push(
          { name: 'link', inputSchema: { properties: { from: { type: 'string' }, to: { type: 'string' } } } },
          { name: 'item_plan', inputSchema: { properties: { after: { items: { type: 'string' } } } } });
        if (!o.older && !o.lacks?.includes('outcomes')) {
          const fields = { condition: { type: 'string', enum: ['task_success', 'pr_merged'] }, base: { type: 'string' } };
          const entry = { type: 'object', properties: { ref: { type: 'string' }, ...fields } };
          tools.push({ name: 'link', inputSchema: { properties: fields } },
            { name: 'item_plan', inputSchema: { properties: { after: { items: { anyOf: [{ type: 'string' }, entry] } } } } });
        }
        if (!o.older && !o.lacks?.includes('task_scope_correct')) {
          const properties = Object.fromEntries(['task', 'pull_url', 'scope', 'why', 'head', 'review']
            .filter(k => !o.lacks?.includes(k)).map(k => [k, { type: 'string' }]));
          tools.push({ name: 'task_scope_correct', inputSchema: { properties } });
        }
        return ok({ tools: o.older || o.lacks?.includes('draft_breaking') ? tools : [...tools, breaking] });
      }
      if (m.method === 'resources/read') {
        calls.push({ tool: `read ${params.uri}`, args: {}, auth: brain });
        const value = params.uri === 'kinetic://projects' ? projects : params.uri === 'kinetic://roles' ? roles : null;
        if (value === null) return Response.json({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: 'Unknown resource' } });
        return ok({ contents: [{ uri: params.uri, mimeType: 'application/json', text: JSON.stringify(value) }] });
      }
      if (m.method !== 'tools/call') return Response.json({ jsonrpc: '2.0', id: m.id, error: { code: -32601, message: 'Method not found' } });
      const name = String(params.name), args = (params.arguments ?? {}) as Row;
      calls.push({ tool: name, args, auth: brain });
      if ((o.older === true && V12.has(name)) || o.lacks?.includes(name)) return Response.json({ jsonrpc: '2.0', id: m.id, error: { code: -32602, message: `Unknown tool ${name}` } });
      try {
        const value = tool(name, args, brain);
        return ok({ content: [{ type: 'text', text: JSON.stringify(value) }] });
      } catch (err) {
        if (err instanceof Refusal) return ok({ content: [{ type: 'text', text: err.message }], isError: true });
        throw err;
      }
    },
    websocket: {
      open(ws) { sockets.add(ws); connections++; send(ws, { method: 'hello', params: { protocol: 'kinetic.bus.v1', nonce: 'n', now: Date.now() } }); },
      close(ws) { sockets.delete(ws); },
      message(ws, raw) {
        const m = JSON.parse(String(raw)) as Row;
        const p = (m.params ?? {}) as Row;
        if (m.method === 'auth') {
          const name = o.tokens[String(p.token)];
          auths.push(String(p.token));
          // As the hub does: the refusal, then the socket closed.
          if (name === undefined) { send(ws, { id: m.id, error: { code: 4003, message: 'Unknown token' } }); ws.close(4001, 'unauthorized'); return; }
          ws.data.authed = name;
          send(ws, { id: m.id, result: { kind: 'token', name } });
          return;
        }
        if (m.method === 'subscribe') {
          if (ws.data.authed === null) { send(ws, { id: m.id, error: { code: 4003, message: 'Topics not open to this client' } }); return; }
          const topics = (p.topics as string[]) ?? [];
          // As the hub refuses topics it does not know: naming each.
          const unknown = topics.filter((t) => (o.older === true && (t === 'capacity' || t === 'rules')) || (o.older === 'rules' && t === 'rules'));
          if (unknown.length) { send(ws, { id: m.id, error: { code: 4003, message: `Topics not open to this client: ${unknown.join(', ')}` } }); return; }
          subscribes.push({ topics, ...(typeof p.since === 'number' ? { since: p.since } : {}) });
          const peer: Peer = { ...ws.data, topics: new Set(topics) };
          let last = typeof p.since === 'number' ? p.since : events.length;
          if (typeof p.since === 'number') for (const e of events) if (e.seq > p.since) { if (matches(peer, e)) send(ws, { method: 'event', params: e }); last = e.seq; }
          ws.data.topics = peer.topics;
          send(ws, { id: m.id, result: { seq: last, replayed: 0, more: false } });
        }
        if (m.method === 'lead.status') {
          statuses.push(p);
          send(ws, { id: m.id, result: { ok: true } });
        }
      },
    },
  });

  return {
    origin: `http://127.0.0.1:${server.port}`,
    Refusal, events, calls, auths, subscribes, statuses, tasks, waiting, answers, push, projects, items, roles, pending, requires, capacity, leadActions, nodes, rules, prs, holds,
    connections: () => connections,
    live: () => [...sockets].filter((ws) => ws.data.topics !== null).length,
    /** Every socket closed from the hub's side, as when it restarts. */
    drop: () => { for (const ws of sockets) ws.close(1012, 'restart'); },
    stop: () => { server.stop(true); },
  };
}
