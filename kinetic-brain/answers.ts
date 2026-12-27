// Kinetic HUB.md, Exact steps (15ead743). A projection for one hub's pending window;
// the original notices and the hub's decision/dispatch history are never changed.
import { createHash } from 'node:crypto';

type Row = Record<string, unknown>;
type Event = { seq: number; type: string; data: Row };
const row = (x: unknown): x is Row => x !== null && typeof x === 'object' && !Array.isArray(x);
const positive = (x: unknown): x is number => typeof x === 'number' && Number.isSafeInteger(x) && x > 0;
const taskId = (x: unknown) => typeof x === 'string' && positive(Number(x)) && String(Number(x)) === x;
const only = (x: Row, fields: string[]) => Object.keys(x).every(k => fields.includes(k));
const sameTasks = (a: unknown, b: unknown) => a === b || (Array.isArray(a) && Array.isArray(b)
  && a.length === b.length && a.every((t, i) => t === b[i]));

// Validate the proof before hashing: e.g. a missing completion must not be
// treated as a different, but still usable, episode of the same review.
function trigger(t: Row, id: Row): boolean {
  const { task, tasks, event, runs, completions } = t;
  if (!only(t, ['kind', 'task', 'tasks', 'event', 'runs', 'completions', 'at', 'by'])) return false;
  if (event !== undefined && !positive(event)) return false;
  if (task !== undefined && !positive(task)) return false;
  if (tasks !== undefined && (task !== undefined || !Array.isArray(tasks) || !tasks.length || !tasks.every(taskId))) return false;
  const n = Array.isArray(tasks) ? tasks.length : task === undefined ? 0 : 1;
  if (n ? !Array.isArray(completions) || completions.length !== n || !completions.every(positive) : completions !== undefined) return false;
  if (t.kind !== 'checks' && runs !== undefined) return false;
  if (t.kind !== 'person' && t.kind !== 'change-request' && (t.at !== undefined || t.by !== undefined)) return false;
  switch (t.kind) {
    case 'no-task': return !n && id.step === 'triage';
    case 'untriaged': case 'triage': return positive(task) && id.step === (t.kind === 'triage' ? 'fix' : 'triage');
    case 'missing-role': return !n && id.step === 'review' && !!(id.draft || id.pull);
    case 'unreviewed-head': return !tasks && id.step === 'review' && !!id.pull;
    case 'changes': return !!tasks && id.step === 'fix' && !!id.draft;
    case 'findings': case 'carried-findings': return !!tasks && !!id.pull && id.step === (t.kind === 'findings' ? 'round' : 'review');
    case 'checks': return !n && id.step === 'round' && !!id.pull && (!id.draft || !!event)
      && Array.isArray(runs) && runs.length > 0 && runs.every(positive);
    case 'person': case 'change-request': return !!event && Number.isSafeInteger(t.at) && typeof t.by === 'string' && !!t.by.trim()
      && (t.kind === 'person' ? id.step === 'relook' && !!task : id.step === 'round' && !!id.pull && !n);
    default: return false;
  }
}

function exact(x: unknown): x is Row & { id: string; trigger: Row; draft?: Row } {
  if (!row(x) || !only(x, ['v', 'id', 'repo', 'number', 'kind', 'step', 'role', 'head', 'pull', 'draft', 'trigger'])) return false;
  const { repo, number, kind, step, role, head, pull, draft, trigger: t } = x;
  if (x.v !== 1 || typeof x.id !== 'string' || typeof repo !== 'string' || !/^[a-z0-9-]{1,39}\/[a-z0-9._-]{1,100}$/.test(repo)
    || !positive(number) || typeof role !== 'string' || !role.trim() || !row(t) || !trigger(t, x)) return false;
  if (draft !== undefined && (!row(draft) || !only(draft, ['id', 'revision']) || !positive(draft.id) || !positive(draft.revision))) return false;
  if (kind === 'pr' ? pull !== number : kind !== 'issue' || (pull !== undefined && !draft)) return false;
  if (pull === undefined ? head !== undefined : !positive(pull) || typeof head !== 'string' || !/^[0-9a-f]{40}(?:[0-9a-f]{24})?$/.test(head)) return false;
  // V1 uses fixed null slots followed by optional arrays, not JSON object order.
  const episode = [t.kind, t.task, t.tasks, t.event, t.at, t.by];
  if (t.runs) episode.push(t.runs);
  if (t.completions) episode.push(t.completions);
  const tuple = [1, repo, number, kind, step, role, head, pull, draft ? [draft.id, draft.revision] : null, episode];
  return createHash('sha256').update(JSON.stringify(tuple)).digest('hex') === x.id;
}

function covered(x: Row, seq: number, top: Row[], answered: Map<string, number>): boolean {
  const id = x.identity;
  if (!exact(id) || (answered.get(id.id) ?? 0) < seq) return false;
  // Count even malformed siblings, in the unfiltered batch.
  const candidate = (y: Row) => typeof y.repo === 'string' && y.repo.toLowerCase() === id.repo && y.number === id.number && y.next_role === id.role;
  if (!candidate(x) || top.filter(candidate).length !== 1 || x.step !== id.step || x.kind !== id.kind) return false;
  if (x.draft !== undefined || id.draft) {
    if (!row(x.draft) || !id.draft || x.draft.id !== id.draft.id || x.draft.revision !== id.draft.revision
      || (x.draft.issue !== undefined && x.draft.issue !== id.number)) return false;
  }
  if (('pull' in x && x.pull !== id.pull) || ('head' in x && x.head !== id.head) || ('revision' in x && x.revision !== id.draft?.revision)) return false;
  const t = id.trigger, r = x.round, k = x.kinetic;
  if (id.step === 'round') {
    if (!row(r) || r.pull !== id.pull || r.from !== (t.kind === 'change-request' ? 'review' : t.kind)
      || ('head' in r && r.head !== id.head) || !sameTasks(r.tasks, t.tasks)) return false;
  } else if (r !== undefined) return false;
  const blocker = t.kind === 'checks' ? 'checks-failing' : t.kind === 'carried-findings' ? 'findings-unresolved' : t.kind;
  return k === undefined || (row(k) && !!id.pull && k.pull === id.pull && k.legacy === !id.draft && k.blocker === blocker
    && sameTasks(k.tasks, t.kind === 'carried-findings' ? t.tasks : undefined));
}

function proof(a: unknown, question: number, seq: number): boolean {
  if (!row(a)) return false;
  const between = (n: unknown): n is number => positive(n) && question < n && n < seq;
  switch (a.kind) {
    case 'give': return taskId(a.task) && positive(a.attempt) && between(a.opened) && between(a.started) && a.opened < a.started;
    case 'ask': return between(a.message);
    case 'defer': case 'skip': return between(a.decided);
    default: return false;
  }
}

/** Index receipts independently of arrival order. Only pending asks are passed
 * as listings. Absence from the result means no change, [] means fully answered. */
export function delivery(events: Iterable<Event>): Map<number, Row[]> {
  const answered = new Map<string, number>(), listings = new Map<number, Row>();
  for (const { seq, type, data } of events) {
    if (!positive(seq) || !row(data)) continue;
    if (type === 'hub.underused') listings.set(seq, data);
    if (type !== 'hub.answered') continue;
    const { identity, question, answer } = data;
    if (data.v !== 1 || !positive(question) || !proof(answer, question, seq) || !exact(identity)) continue;
    answered.set(identity.id, Math.max(question, answered.get(identity.id) ?? 0));
  }
  const changes = new Map<number, Row[]>();
  if (answered.size) for (const [seq, { as_of, top }] of listings) {
    if (!(as_of === 0 || positive(as_of)) || as_of >= seq || !Array.isArray(top) || !top.every(row)) continue;
    const remaining = top.filter(x => !covered(x, seq, top, answered));
    if (remaining.length !== top.length) changes.set(seq, remaining);
  }
  return changes;
}
