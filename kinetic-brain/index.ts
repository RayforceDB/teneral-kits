import { patchFile } from './patch';
import { actionsBrief, backlogBrief, brief, decisionsBrief, eventsBrief, findingsBrief, itemsBrief, prBrief, prsBrief, rolesBrief, roomBrief, taskBrief, tasksBrief } from './brief';
import { board, connection, HubRefusal, isLead, mcp, originOf, roomOfItem, WAKE_MS, type Core, type TaskView } from './hub';
import { watchJournal } from './health';

// The lead of a Kinetic hub (its brain before Kinetic 1.2), as a teneral agent holds it: a sensor on the
// hub's bus that tells what the lead should hear (hub.ts says what, and with which address), and tools
// over the hub's MCP for what the lead reads and does. The hub's address and the lead's token are what
// the owner gave at `./one setup kinetic-brain`, read with core.setting; the token is never shown to the
// agent. Tools a hub gained later (1.2: guide, drafts, ask; 1.3: draft rounds; 1.5.2: holds; 1.6: the backlog) say so
// plainly on an older hub instead of failing dark. Each answers in brief (brief.ts) unless asked for `full`.

type Row = Record<string, unknown>;
interface ToolSpec { name: string; description: string; parameters: Row }
interface Tool { spec: ToolSpec; idempotent?: boolean; scripted?: boolean; run: (args: unknown, ctx?: unknown, signal?: AbortSignal) => Promise<string> }

const OUTPUT_CAP = 20_000;
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const str = (v: unknown): string => (typeof v === 'string' ? v : typeof v === 'number' || typeof v === 'boolean' ? String(v) : JSON.stringify(v) ?? '').slice(0, 200);
const clip = (s: string, max = OUTPUT_CAP): string => (s.length > max ? `${s.slice(0, max)}\n[... ${s.length - max} more characters]` : s);
const json = (v: unknown): string => clip(typeof v === 'string' ? v : JSON.stringify(v, null, 1));
const obj = (properties: Row, required: string[] = []): Row => ({ type: 'object', properties, required, additionalProperties: false });
const S = { type: 'string' }, I = { type: 'integer' }, B = { type: 'boolean' };
const taskId = { type: 'string', description: 'The task id, as in https://HUB/t/ID' };
const REQUIRES = { type: 'array', items: S, description: 'What the task needs on a node: python, cc, cxx, make, cmake, ninja, meson, gdb, valgrind, rust, go, node, npm, bun, java, zig, uv, sqlite, mise, or pkg:NAME (a Debian package agents added there). Only a node with all of them takes it.' };
const room = { type: 'string', description: 'The room: #lobby, #OWNER/REPO, an item\'s #OWNER/REPO/N, #task/ID or one made with kinetic_room_create' };
const repo = { type: 'string', description: 'The project, OWNER/REPO' };
const number = { type: 'integer', description: 'The issue\'s or pull request\'s number' };
const why = { type: 'string', description: 'Why, in up to 500 characters: the person\'s request, the event or the draft revision this answers. Free agents are not a reason.' };

/** The version of Kinetic that brought a hub tool, and what it brought, for what an older hub is told it lacks. */
const SINCE: Record<string, [string, string]> = {
  task_patch_read: ['1.11.12', 'whole stored patch reads'],
  draft_hold: ['1.7', 'holding a draft'], draft_release: ['1.7', 'holding a draft'],
  draft_scope: ['1.11.26', 'settling a published draft’s scope'],
  draft_consolidate: ['1.11.8', 'pinning consolidation sources before review'],
  guide: ['1.2', 'the lead\'s playbook, drafts and ask'], draft_status: ['1.2', 'the lead\'s playbook, drafts and ask'], draft_publish: ['1.2', 'the lead\'s playbook, drafts and ask'], ask: ['1.2', 'the lead\'s playbook, drafts and ask'],
  draft_round: ['1.3', 'rounds on a draft\'s pull request'], pr_hold: ['1.5.2', 'holding a merge on the hub'], pr_release: ['1.5.2', 'holding a merge on the hub'], backlog: ['1.6', 'the real backlog and auto-fill'], backlog_decide: ['1.8', 'the lead\'s answers on the backlog'],
  findings_list: ['1.3.1', 'agent findings'],
  node_hold: ['1.1', 'holding nodes from its tools'],
  node_resources: ['1.1', 'a node\'s resources'],
  node_cleanup: ['1.1', 'cleaning a node\'s scratch'],
  hub_update_status: ['1.1', 'updates of the hub'],
  hub_update: ['1.1', 'updates of the hub'],
  lead_actions: ['1.11.11', 'the lead\'s follow-ups'],
  link: ['1.10', 'the work graph'], unlink: ['1.10', 'the work graph'], graph: ['1.10', 'the work graph'],
  item_plan: ['1.11', 'planned steps in the work graph'], plans: ['1.11', 'planned steps in the work graph'], plan_cancel: ['1.11', 'planned steps in the work graph'],
  decisions: ['1.11', 'decisions recorded with people'],
};
/** What a tool says on a hub older than the tool: that it is missing there, and what serves instead. */
const older = (err: unknown, tool: string, instead: string): Error => {
  const [since, brought] = SINCE[tool] ?? ['this kit', 'it'];
  return err instanceof Error && /Unknown tool|Method not found/i.test(err.message)
    ? new Error(`this hub has no ${tool}: it is older than Kinetic ${since}, which brought ${brought}. ${instead}`)
    : err instanceof Error ? err : new Error(String(err));
};
/** `full`, which every tool takes: the hub's answer whole, as JSON, in place of the brief. */
const FULL = { type: 'boolean', description: 'The hub\'s whole answer as JSON instead of the brief; only when the brief lacks what you need' };
/** The answer in brief, or whole when `full` was asked for. */
const shown = (args: unknown, v: unknown, fmt: (v: unknown) => string = brief): string => (isRow(args) && args.full === true ? json(v) : typeof v === 'string' ? clip(v, 4000) : fmt(v));

/** How a task's instructions are written, as Kinetic 1.5 asks. */
const INSTRUCTIONS_HOW = 'Plain sentences in three parts: Goal (what this task is to achieve), Must not change (what has to stay as it is), Done when (how the agent knows it is finished); about 150 words at most. They complement the role\'s prompt, never repeat it. Work they refer to goes in `context`, never as bare numbers ("task 1917" means nothing to the agent); scope is a field, never a SCOPE: line.';
const CONTEXT = {
  type: 'array', maxItems: 10,
  description: 'Work the instructions refer to, which the agent cannot see otherwise (it reads only its own item\'s room), at most 10: {task: ID} (its role, state, verdict and the end of its report), {message: SEQ} (a room message), {item: "OWNER/REPO#N"} (an issue or pull request: its title and body), each with an optional `note` saying why it matters. The hub sends an excerpt of each with the task.',
  items: { type: 'object', properties: { task: S, message: I, item: S, note: S }, additionalProperties: false },
};
const GIVE = obj({ repo, number, role: { type: 'string', description: 'A role of the catalog\'s or of this project\'s (kinetic_roles): a kind of work, never one made for this item' }, why,
  trivial: { type: 'boolean', description: 'A writer on an issue without triage: the issue is trivial, and why says why' }, priority: I, requires: REQUIRES,
  instructions: { type: 'string', description: `Private, for the agent: what this one task needs past its role (up to 16 KiB). ${INSTRUCTIONS_HOW}` }, context: CONTEXT,
  scope: { type: 'string', enum: ['partial', 'fix'], description: 'A writer on an issue: partial (known up front to do part of the issue; its pull request will not close it) or fix (meant to resolve it)' },
  refresh_revision: { ...I, minimum: 1, description: 'Direct give only: current draft revision from kinetic_draft_status. Open a fresh issue writer on that revision merged onto the current target, even if the merge is clean. The hub chooses the commit and refuses a stale revision or live writer.' },
  note: { type: 'string', description: 'Public: posted on the item on GitHub; leave it out unless a person there should hear it now' } }, ['repo', 'number', 'role']);
// A planned step (Kinetic 1.11): kinetic_give's fields, kept until what `after` names is closed or done.
const REF = { type: 'string', description: 'An item (OWNER/REPO#12), a task (task:345) or a planned step (plan:7)' };
const GIVEN = GIVE.properties as Row;
const OUTCOME = {
  condition: { type: 'string', enum: ['task_success', 'pr_merged'], description: 'Require a non-stale completed task or a PR merged into an exact branch.' },
  base: { type: 'string', description: 'Exact target branch, required only for pr_merged.' },
};
const PLAN = obj({ repo, number, role: GIVEN.role, why, after: { type: 'array', items: { anyOf: [REF, obj({ ref: REF, ...OUTCOME }, ['ref', 'condition'])] }, maxItems: 20, description: 'Bare PRs require merge into any base. Otherwise items (until closed), tasks (until they end), planned steps (until the task they opened is done). Left out: given at once, as kinetic_give' },
  trivial: GIVEN.trivial, priority: I, requires: REQUIRES, instructions: GIVEN.instructions, context: CONTEXT, scope: GIVEN.scope }, ['repo', 'number', 'role', 'why']);
const scopeHead = /^[0-9a-f]{40}$/;
const scopeReview = /^[1-9][0-9]{0,14}$/;
const SCOPE_CORRECT = obj({ task: { type: 'string', description: 'The task whose pull request it is (as kinetic_draft_status names it)' }, pull_url: { type: 'string', description: 'https://github.com/OWNER/REPO/pull/N' }, scope: { type: 'string', enum: ['tests', 'docs', 'docs-tests', 'part'] },
  head: { ...S, pattern: scopeHead.source, description: 'With review only: full lowercase head SHA (current if open, merged head if merged)' },
  review: { ...S, pattern: scopeReview.source, description: 'With head only: positive task ID of the completed approving review at that head' },
  why: { type: 'string', description: 'What confirmed it is partial work (up to 500 characters)' } }, ['task', 'pull_url', 'scope', 'why']);
const LINK = obj({ ...OUTCOME, from: REF, to: REF, kind: { type: 'string', enum: ['blocks', 'part-of', 'fixes', 'supersedes', 'duplicates', 'relates'], description: 'blocks: only this kind takes a condition (cycles are refused); the others are for reading' }, why: { type: 'string', description: 'Why, in a sentence (up to 500 characters)' } }, ['from', 'to', 'kind', 'why']);
const MERGE = obj({ repo, number, method: { type: 'string', enum: ['merge', 'squash', 'rebase'] }, sha: { type: 'string', description: 'The head commit you checked (kinetic_pr_status: head)' }, title: { type: 'string', description: 'The merge commit\'s title' }, message: { type: 'string', description: 'The merge commit\'s message' }, force: { type: 'boolean', description: 'Merge though checks fail or are pending; only when the owner said so. It never passes a hold.' } }, ['repo', 'number']);
const FINDINGS = obj({ repo, state: { ...S, enum: ['open', 'filed', 'dismissed', 'merged', 'all'] }, limit: { ...I, minimum: 1, maximum: 500 } });
const POSITIVE = { ...I, minimum: 1 };
const LINE = { revision: POSITIVE, index: POSITIVE, digest: { ...S, pattern: '^[0-9a-f]{64}$' } };
const RETIRED = { ...LINE, superseded_by: obj(LINE, Object.keys(LINE)) };
const BREAKING_REQUIRED = { repo, number: POSITIVE, revision: POSITIVE, why: { ...why, minLength: 1, maxLength: 500 },
  replaces: { type: 'array', minItems: 1, maxItems: 10, items: obj(RETIRED, Object.keys(RETIRED)) } };

const BREAKING = { ...BREAKING_REQUIRED,
  head: { ...S, pattern: scopeHead.source, description: 'Published only, with tree: full live PR and branch head commit SHA' },
  tree: { ...S, pattern: scopeHead.source, description: 'Published only, with head: full Git tree SHA of the reviewed revision' } };

const scopeRepo = /^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/;
const DRAFT_SCOPE = {
  repo: { ...repo, pattern: scopeRepo.source }, number: { ...POSITIVE, description: 'Issue number, not the PR number' },
  scope: { ...S, enum: ['fix', 'partial'] }, why: { ...S, minLength: 1, maxLength: 500, description: 'What you checked of the work and PR text' },
  head: { ...S, pattern: scopeHead.source, description: 'Exact published PR head you checked (kinetic_pr_status, full: true)' },
};

const CONSOLIDATE = {
  repo, number, why: { ...S, maxLength: 500 },
  supersedes: { type: 'array', items: POSITIVE, minItems: 1, maxItems: 20,
    description: 'Kinetic’s own open pull requests in the same repository that the draft consolidates' },
};
const positiveInt = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n > 0;

const reviewTask = { ...taskId, pattern: scopeReview.source };
const reviewId = { ...I, minimum: 1, maximum: Number.MAX_SAFE_INTEGER };
const outcomes = ['addressed', 'obsolete', 'outstanding'];
const disposition = {
  task: { anyOf: [reviewTask, reviewId], description: 'Task of the prior finding' },
  outcome: { ...S, enum: outcomes }, why: { ...S, pattern: '\\S', maxLength: 300 },
};
const claimFields = { task: reviewTask, head: { ...S, pattern: scopeHead.source, description: 'Full lowercase SHA of the task and live PR head' } };
const completeFields = {
  task: reviewTask, review_id: { ...reviewId, description: 'GitHub review id from #pullrequestreview-ID' },
  dispositions: { type: 'array', maxItems: 50, items: obj(disposition, Object.keys(disposition)) },
};

// Never let picked() stringify a task, drop a disposition, or infer one from a finding.
function reviewArgs(args: unknown, claim: boolean): Row {
  const fields = claim ? claimFields : completeFields;
  if (!isRow(args) || Object.keys(args).some(k => k !== 'full' && !Object.hasOwn(fields, k))) throw new Error('unexpected review arguments');
  if ('full' in args && typeof args.full !== 'boolean') throw new Error('full must be a boolean');
  const { task, head, review_id, dispositions } = args;
  if (typeof task !== 'string' || !scopeReview.test(task)) throw new Error('task must be a positive task ID string (1–15 digits)');
  if (claim) {
    if (typeof head !== 'string' || !scopeHead.test(head)) throw new Error('head must be a full lowercase commit SHA');
    return { task, head };
  }
  if (!positiveInt(review_id)) throw new Error('review_id must be a positive safe integer');
  if (!('dispositions' in args)) return { task, review_id };
  if (!Array.isArray(dispositions) || dispositions.length > 50) throw new Error('dispositions must be an array of at most 50 entries');
  const seen = new Set<string>();
  return { task, review_id, dispositions: Array.from(dispositions, d => {
    if (!isRow(d) || Object.keys(d).some(k => !Object.hasOwn(disposition, k))) throw new Error('unexpected disposition fields');
    if (!positiveInt(d.task) && !(typeof d.task === 'string' && scopeReview.test(d.task))) throw new Error('invalid disposition task');
    // The hub indexes these by task. A later entry must not silently overwrite outstanding.
    if (seen.has(String(d.task))) throw new Error('duplicate disposition task');
    seen.add(String(d.task));
    if (typeof d.outcome !== 'string' || !outcomes.includes(d.outcome)) throw new Error('outcome must be addressed, obsolete or outstanding');
    if (typeof d.why !== 'string' || !d.why.trim() || d.why.length > 300) throw new Error('each disposition needs why (1–300 characters)');
    return { task: d.task, outcome: d.outcome, why: d.why };
  }) };
}

function reviewReceipt(v: unknown, sent: Row): boolean {
  if (!isRow(v) || v.task !== sent.task || ('already' in v && v.already !== true)) return false;
  if ('head' in sent) {
    if (v.head !== sent.head || typeof v.login !== 'string' || !v.login.trim()) return false;
    // A repeat claim answers only task, head, login and already, not an empty findings list.
    if (v.already) return !('prior_findings' in v);
    return Array.isArray(v.prior_findings) && v.prior_findings.every(f => isRow(f) && typeof f.task === 'string'
      && scopeReview.test(f.task) && typeof f.role === 'string' && typeof f.where === 'string');
  }
  if (v.state !== 'done' || (v.verdict !== 'approve' && v.verdict !== 'changes')) return false;
  if (v.already) return !('review' in v);
  return isRow(v.review) && v.review.id === sent.review_id && typeof v.review.by === 'string' && !!v.review.by.trim()
    && typeof v.review.url === 'string' && !!v.review.url.trim() && Array.isArray(v.dispositions)
    && v.dispositions.every(d => isRow(d) && typeof d.source === 'string' && scopeReview.test(d.source)
      && typeof d.outcome === 'string' && outcomes.includes(d.outcome) && !(v.verdict === 'approve' && d.outcome === 'outstanding'));
}

// In DraftStatus, revisions (including file lists) precede the mark and review evidence.
// Keep oversized recovery JSON parseable. Never infer approval from a stale verdict.
function draftStatus(args: unknown, status: unknown): string {
  if (!isRow(args) || args.full !== true || !isRow(status) || !isRow(status.consolidation)) return shown(args, status);
  const whole = JSON.stringify(status, null, 1);
  if (whole.length <= OUTPUT_CAP) return whole;
  const { repo, number, draft, state, revision, ready, consolidation, required_roles, verdicts, running, blockers } = status;
  const recovery = { truncated: true, repo, number, draft, state, revision, ready, consolidation,
    consolidation_unreviewed: Array.isArray(blockers) ? blockers.some(b => isRow(b) && b.kind === 'consolidation-unreviewed') : null };
  const review = JSON.stringify({ ...recovery, required_roles, verdicts, running, blockers });
  if (review.length <= OUTPUT_CAP) return review;
  // Even the other blockers can be arbitrarily long. Preserve the hub's review gate and pins first.
  const { sources, revision: marked, after_task } = consolidation;
  const essential = { ...recovery, consolidation: { sources, revision: marked, after_task }, review_details_truncated: true };
  const withVerdicts = JSON.stringify({ ...essential, verdicts });
  return withVerdicts.length <= OUTPUT_CAP ? withVerdicts : json(essential);
}

// The hub pins live heads. Never silently discard a caller-supplied head or revision.
function consolidationArgs(args: unknown) {
  if (!isRow(args) || Object.keys(args).some(k => k !== 'full' && !Object.hasOwn(CONSOLIDATE, k)))
    throw new Error('unexpected arguments for draft_consolidate');
  const { repo, number, supersedes, why } = args;
  if (typeof repo !== 'string' || !/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo)) throw new Error('repo is OWNER/NAME');
  if (!positiveInt(number)) throw new Error('number is the issue number');
  if (!Array.isArray(supersedes) || !supersedes.length || supersedes.length > 20 || ![...supersedes].every(positiveInt))
    throw new Error('supersedes is a list of 1 to 20 pull request numbers');
  if (typeof why !== 'string' || !why.trim() || why.length > 500) throw new Error('why is 1 to 500 characters');
  return { repo, number, supersedes, why };
}

// The hub deduplicates PRs and may return an earlier mark in a different order.
function confirmedMark(r: unknown, a: ReturnType<typeof consolidationArgs>) {
  const pending = new Set(a.supersedes);
  return isRow(r) && typeof r.repo === 'string' && r.repo.toLowerCase() === a.repo.toLowerCase() && r.number === a.number
    && positiveInt(r.draft) && positiveInt(r.revision) && ((r.already === true && r.review_needed === undefined)
      || (r.review_needed === true && r.already === undefined))
    && Array.isArray(r.sources) && r.sources.every(s => isRow(s) && pending.delete(s.number)
      && typeof s.head === 'string' && /^[a-f0-9]{40}$/i.test(s.head)) && !pending.size;
}

// No picked(): dropping a field (especially text) would change which correction was requested.
function breakingArgs(args: unknown): Row {
  const positive = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v > 0;
  function fields(v: unknown, allowed: Row): asserts v is Row {
    if (!isRow(v) || Object.keys(v).some(k => !Object.hasOwn(allowed, k))) throw new Error('unexpected arguments for draft_breaking');
  }
  function pins(v: unknown, allowed: Row) {
    fields(v, allowed);
    if (!positive(v.revision) || !positive(v.index) || typeof v.digest !== 'string' || !/^[0-9a-f]{64}$/.test(v.digest))
      throw new Error('replaces and superseded_by need positive revision and index and a 64-digit lowercase hex digest');
    return { revision: v.revision, index: v.index, digest: v.digest };
  }
  fields(args, { ...BREAKING, full: FULL });
  if ('full' in args && typeof args.full !== 'boolean') throw new Error('full must be a boolean');
  const { repo, number, revision, why, replaces } = args;
  if (typeof repo !== 'string' || !/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo)) throw new Error('repo is OWNER/NAME');
  if (!positive(number) || !positive(revision)) throw new Error('number and revision must be positive integers');
  if (typeof why !== 'string' || !why.trim() || why.length > 500) throw new Error('why is required (1 to 500 characters)');
  if (!Array.isArray(replaces) || !replaces.length || replaces.length > 10) throw new Error('replaces needs 1 to 10 lines');
  const lines = Array.from(replaces, line => ({
    ...pins(line, RETIRED), superseded_by: pins(line.superseded_by, LINE),
  }));
  const correction = { repo, number, revision, why, replaces: lines };
  if (!('head' in args || 'tree' in args)) return correction;
  const { head, tree } = args;
  if (typeof head !== 'string' || !scopeHead.test(head) || typeof tree !== 'string' || !scopeHead.test(tree))
    throw new Error('published correction needs both head and tree as full 40-digit lowercase hex SHAs');
  const survivor = lines[0].superseded_by;
  const key = (line: typeof survivor) => `${line.revision}:${line.index}`;
  const retired = new Set(lines.map(key));
  if (retired.size !== lines.length || retired.has(key(survivor)) || survivor.revision > revision || lines.some(line =>
    line.revision > revision || key(line.superseded_by) !== key(survivor) || line.superseded_by.digest !== survivor.digest))
    throw new Error('published correction needs distinct lines and one shared superseded_by survivor from this or earlier revisions');
  return { ...correction, head, tree };
}

// Older hubs may silently ignore refresh_revision. Require one unambiguous live advertisement.
function supportsRefresh(list: Row): boolean {
  if (!Array.isArray(list.tools) || list.nextCursor !== undefined) return false;
  const matches = list.tools.filter(t => isRow(t) && t.name === 'item_give');
  if (matches.length !== 1) return false;
  const schema = matches[0].inputSchema;
  const pin = schema?.properties?.refresh_revision;
  return schema?.type === 'object' && pin?.type === 'integer' && pin.minimum === 1;
}

// Older hubs have the same tool name for a commit on a published branch. Never probe with a write.
function supportsCorrection(list: Row, published: boolean): boolean {
  if (!Array.isArray(list.tools) || list.nextCursor !== undefined) return false;
  const matches = list.tools.filter(t => isRow(t) && t.name === 'draft_breaking');
  if (matches.length !== 1) return false;
  const schema = matches[0].inputSchema;
  const props = schema?.properties;
  const line = props?.replaces?.items?.properties;
  const successor = line?.superseded_by?.properties;
  if (published && (schema?.type !== 'object' || !['head', 'tree'].every(k =>
    props?.[k]?.type === 'string' && props[k].pattern === scopeHead.source))) return false;
  const allowed = published ? BREAKING : BREAKING_REQUIRED;
  return Array.isArray(schema?.required) && schema.required.every((k: unknown) => typeof k === 'string' && Object.hasOwn(allowed, k))
    && props?.revision?.type === 'integer'
    && props.replaces?.type === 'array' && Object.entries(LINE).every(([k, spec]) => line?.[k]?.type === spec.type && successor?.[k]?.type === spec.type);
}

const DRAFT_ROUND = obj({ repo, number: { type: 'integer', description: 'The issue\'s number, or its draft\'s pull request\'s' }, from: { type: 'string', enum: ['checks', 'review'] }, why: { type: 'string', description: 'What the round answers (up to 500 characters)' },
  threads: { type: 'array', items: S, description: 'With from review: only these threads (id, comment id or URL)' }, role: { type: 'string', description: 'The writer role; fix by default' } }, ['repo', 'number', 'from', 'why']);
const INSTRUCT = obj({ task: taskId, instructions: { type: 'string', description: INSTRUCTIONS_HOW }, append: { type: 'boolean', description: 'Add to the instructions instead of replacing them' }, requires: REQUIRES,
  context: { ...CONTEXT, description: `${CONTEXT.description} Replaces the task's context ([] clears it).` } }, ['task']);

/** context as the hub takes it: a list said as JSON text, and plain references ("owner/repo#5", "task 12", "message 40"), become entries. */
export function contextOf(v: unknown): unknown {
  let list = v;
  if (typeof v === 'string') {
    try { list = JSON.parse(v); } catch { list = v.split(/[\s,;]+(?=[\w.-]+\/[\w.-]+#\d|task\b|message\b)/i).map((x) => x.trim()).filter((x) => x !== ''); }
  }
  if (!Array.isArray(list)) return isRow(list) ? [list] : list;
  return list.map((x) => {
    if (isRow(x)) return typeof x.message === 'string' && /^\d+$/.test(x.message) ? { ...x, message: Number(x.message) } : x;
    if (typeof x !== 'string') return x;
    const t = x.trim();
    if (/^[\w.-]+\/[\w.-]+#\d+$/.test(t)) return { item: t };
    const m = /^(task|message)\s*#?\s*(\d+)$/i.exec(t);
    if (m) return m[1]!.toLowerCase() === 'task' ? { task: m[2] } : { message: Number(m[2]) };
    return x;
  });
}

/** The hub's notes on the instructions (Kinetic 1.5): warnings, never refusals, said before the answer. */
const noted = (v: Row): string[] => (Array.isArray(v.notes) && v.notes.length > 0
  ? [`Taken, with notes on the instructions (an agent will find them hard to use; fix them with kinetic_instruct):\n${v.notes.map((n) => `- ${typeof n === 'string' ? n : json(n)}`).join('\n')}`]
  : []);
const ROLE_DEFINE = obj({ name: { type: 'string', description: 'The role, such as triage' }, prompt: { type: 'string', description: 'What an agent working a task of this role is told' }, project: { type: 'string', description: 'OWNER/REPO, for a role of that project only; left out for the whole hub' },
  requires: { ...REQUIRES, description: 'What its tasks need on a node by default, from the project\'s language and build (a task\'s own `requires` wins); left out keeps it, [] clears it. ' + REQUIRES.description },
  why: { type: 'string', description: 'The lasting need the role serves, for the operators who decide the proposal' } }, ['name', 'prompt']);

/** item_give's answer with what it means said first: nothing opened (already), its paths touch other work (overlaps), notes on the instructions, an older hub. */
export function given(v: unknown, asked: Row = {}, show: (v: unknown) => string = json): string {
  if (!isRow(v)) return show(v);
  const said: string[] = [];
  if (!isRow(v.already) && v.task === undefined) {
    // A hub before Kinetic 1.5 gives with a label, its webhook opens the task, and it takes no context or scope.
    const lost = ['context', 'scope'].filter((k) => asked[k] !== undefined);
    said.push(`Given${typeof v.label === 'string' ? ` with the label ${v.label}` : ''}, but the hub did not name a task: one before Kinetic 1.5 opens it from the label (kinetic_tasks {repo} shows it)${lost.length ? `, and ${lost.join(' and ')} did not reach it: say ${lost.length > 1 ? 'them' : 'it'} in the instructions` : ''}.`);
  }
  if (isRow(v.already)) {
    const a = v.already, t = a.task === undefined ? '' : str(a.task);
    said.push(`Nothing opened: a result of this role already stands for the current revision${t ? ` (task ${t}${a.verdict === undefined ? '' : `, verdict ${str(a.verdict)}`})` : ''}. Read it${t ? ` (kinetic_task ${t})` : ''} rather than give it again; one result per role per revision.`);
  }
  if (isRow(v.overlaps)) {
    const w = Array.isArray(v.overlaps.with) ? v.overlaps.with.map((x) => (isRow(x) ? `#${str(x.number)}${x.task === undefined ? '' : ` (task ${str(x.task)})`}` : str(x))).join(', ') : '';
    said.push(`Opened, but its paths touch other live work in the project${w ? `: ${w}` : ''}. Merge the items or order them (kinetic_draft_status); the hub does not block it.`);
  }
  said.push(...noted(v));
  return said.length === 0 ? show(v) : `${said.join('\n')}\n${show(v)}`;
}

/** task_instruct's answer, its notes said first. */
export function instructed(v: unknown, show: (v: unknown) => string = json): string {
  if (!isRow(v)) return show(v);
  const said = noted(v);
  return said.length === 0 ? show(v) : `${said.join('\n')}\n${show(v)}`;
}

/** item_withdraw's answer in words: which live tasks the hub cancelled (Kinetic 1.5), nothing on GitHub. */
export function withdrawn(v: unknown, show: (v: unknown) => string = json): string {
  if (!isRow(v) || !Array.isArray(v.cancelled)) return show(v);
  const ids = v.cancelled.map((t) => str(t));
  return `${ids.length === 0 ? 'Nothing was live to cancel' : `Cancelled on the hub: task${ids.length > 1 ? 's' : ''} ${ids.join(', ')}`}. Nothing was written on GitHub.\n${show(v)}`;
}

/** project_items' answer, kept to what `live` asks for here too: a hub before Kinetic 1.5 knows no live filter. */
export function liveOnly(v: unknown, live: unknown): unknown {
  if (typeof live !== 'boolean') return v;
  const keep = (list: unknown[]): unknown[] => list.filter((i) => !isRow(i) || !Array.isArray(i.tasks)
    || i.tasks.some((t) => isRow(t) && typeof t.state === 'string' && ['open', 'assigned', 'waiting'].includes(t.state)) === live);
  if (Array.isArray(v)) return keep(v);
  return isRow(v) && Array.isArray(v.items) ? { ...v, items: keep(v.items) } : v;
}

/** The metrics with outcomes first and activity last: what the work came to before how much ran. */
export function outcomesFirst(v: unknown): unknown {
  if (!isRow(v)) return v;
  const { outcomes, activity, projects, ...rest } = v;
  return {
    ...(outcomes === undefined ? {} : { outcomes }), ...rest,
    ...(Array.isArray(projects) ? { projects: projects.map(outcomesFirst) } : projects === undefined ? {} : { projects }),
    ...(activity === undefined ? {} : { activity }),
  };
}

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
    // A list of strings said as text is still a list; a list of objects said as text is left to its tool (contextOf).
    if (type === 'array' && typeof v === 'string' && !(isRow(p) && isRow(p.items) && p.items.type === 'object')) v = v.split(/[\s,]+/).filter((x) => x !== '');
    out[k] = v;
  }
  for (const k of Array.isArray(spec.required) ? spec.required : []) if (out[k as string] === undefined) throw new Error(`missing argument: ${k}`);
  return out;
}

/** Kinetic 1.11.26 node harnesses. Never parse CLI output or pass through journal objects. */
const launchAgents = new Set(['claude', 'codex', 'gemini', 'opencode']);
function launchReceipts(journal: unknown): Row[] {
  const launches: Row[] = [];
  if (!Array.isArray(journal)) return launches;
  for (const entry of journal) {
    if (!isRow(entry) || entry.type !== 'kinetic.launch') continue;
    const { agent, attempt, recovery } = entry;
    if (typeof agent !== 'string' || !launchAgents.has(agent) || typeof attempt !== 'number' || !Number.isSafeInteger(attempt) || attempt < 1) continue;
    if (recovery === null) launches.push({ agent, attempt, recovery: null });
    else if (isRow(recovery)) {
      const { events, patch } = recovery;
      if (typeof events === 'number' && Number.isSafeInteger(events) && events >= 0 && typeof patch === 'boolean')
        launches.push({ agent, attempt, recovery: { events, patch } });
    }
  }
  return launches;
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
 * A task's journal and thread, as the lead reads it: the whole thread (people, agents and the lead),
 * how many journal entries each kind, and the last of what its agents said and did.
 */
export function summary(journal: unknown[], last = 30): Row {
  const thread: string[] = [], kinds: Record<string, number> = {}, tail: string[] = [];
  for (const e of journal) {
    if (!isRow(e)) continue;
    if (e.type === 'room.message') {
      const from = isRow(e.from) ? e.from : {};
      const who = from.kind === 'person' ? `@${from.login}` : from.kind === 'agent' ? `agent of @${from.login ?? '?'} (task ${from.task})` : isLead(from.kind) && from.name === 'hub' ? 'the hub' : `lead ${from.name ?? ''}`;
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
  /** The body's journal (KitEnv.journal): where the kit reads whether the lead's model answers (health.ts). */
  journal?: string;
  /** How often it is read: for tests. */
  healthEveryMs?: number;
  /** Where the hub is reached, in place of its origin: for a test's own hub. */
  endpoint?: string;
  fetch?: typeof fetch;
  WebSocket?: typeof WebSocket;
  backoff?: { min: number; max: number };
  settleMs?: number;
  digestMs?: number;
  idleQuietMs?: number;
  /** How long what wakes the lead is gathered (the setting wake_seconds; WAKE_MS by default). */
  wakeMs?: number;
  /** How soon a person's message for the lead wakes it (hub.ts, SOON_MS); tests set it. */
  soonMs?: number;
}

export function kinetic(o: KitOptions) {
  const { core } = o;
  const origin = (): string | null => originOf(core.setting('hub'));
  const endpoint = (): string | null => (origin() === null ? null : o.endpoint ?? origin());
  const token = (): string | null => core.setting('token')?.trim() || null;
  /** wake_seconds, when the owner set it: 0 to 3600. */
  const wakeSetting = (): number => { const v = core.setting('wake_seconds')?.trim() ?? '', n = Number(v); return v !== '' && Number.isFinite(n) && n >= 0 && n <= 3600 ? n * 1000 : WAKE_MS; };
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
  /** Comments the lead wrote on GitHub lately, so that they are not told back to it. */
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
  const bus = connection({ core, origin, endpoint, token, task: taskOf, live: liveOf, mine, ...(o.WebSocket ? { WebSocket: o.WebSocket } : {}), ...(o.backoff ? { backoff: o.backoff } : {}), ...(o.settleMs !== undefined ? { settleMs: o.settleMs } : {}), ...(o.digestMs !== undefined ? { digestMs: o.digestMs } : {}), ...(o.idleQuietMs !== undefined ? { idleQuietMs: o.idleQuietMs } : {}), wakeMs: o.wakeMs ?? wakeSetting(), ...(o.soonMs !== undefined ? { soonMs: o.soonMs } : {}) });

  /** A tool that is one of the hub's: the arguments it takes go to it as they are. */
  const passing = (name: string, hubTool: string, description: string, parameters: Row, o2: { reads?: boolean; shape?: (v: unknown) => unknown; fmt?: (v: unknown) => string } = {}): Tool => ({
    spec: { name, description, parameters },
    ...(o2.reads ? { idempotent: true, scripted: true } : {}),
    run: async (args, _ctx, signal) => shown(args, (o2.shape ?? ((v) => v))(await hub.call(hubTool, picked(args, parameters), signal)), o2.fmt),
  });

  /** A tool a hub gained later: on an older hub, a plain word that it is missing and what serves instead. */
  const newer = async (hubTool: string, args: Row, instead: string, signal?: AbortSignal): Promise<unknown> => {
    try { return await hub.call(hubTool, args, signal); } catch (err) { throw older(err, hubTool, instead); }
  };

  function reviewHandoff(name: 'review_claim' | 'review_complete', description: string): Tool {
    const claim = name === 'review_claim';
    return {
      spec: { name: `kinetic_${name}`, description, parameters: claim ? obj(claimFields, ['task', 'head']) : obj(completeFields, ['task', 'review_id']) },
      run: async (args, _ctx, signal) => {
        const sent = reviewArgs(args, claim);
        let result: unknown;
        try { result = await hub.call(name, sent, signal); }
        catch (err) {
          if (err instanceof HubRefusal) {
            if (/Unknown tool|Method not found/i.test(err.message)) throw new Error(`this hub has no ${name}: upgrade to a hub with independent review handoff (Kinetic #419).`);
            throw err;
          }
        }
        if (!reviewReceipt(result, sent)) throw new Error(`${name} outcome uncertain. Do not retry: inspect kinetic_task ${sent.task}, the item room and kinetic_pr_status.`);
        // Keep findings and dispositions together, not a generic brief of the first few entries.
        return JSON.stringify(result, null, isRow(args) && args.full ? 1 : 0);
      },
    };
  }

  function draftControl(name: 'draft_hold' | 'draft_release', description: string): Tool {
    const holding = name === 'draft_hold';
    const fields = { repo, number, ...(holding ? { why: { type: 'string', maxLength: 500, description: 'What must be settled before publication' } } : {}) };
    return {
      spec: { name: `kinetic_${name}`, description, parameters: obj(fields, Object.keys(fields)) },
      run: async (args, _ctx, signal) => {
        if (!isRow(args) || Object.keys(args).some(k => k !== 'full' && !Object.hasOwn(fields, k))) throw new Error(`unexpected arguments for ${name}`);
        const { repo, number, why } = args;
        if (typeof repo !== 'string' || !/^[A-Za-z0-9-]{1,39}\/[A-Za-z0-9._-]{1,100}$/.test(repo)) throw new Error('repo is OWNER/NAME');
        if (!positiveInt(number)) throw new Error('number is the issue or draft PR number');
        if (holding && (typeof why !== 'string' || !why.trim() || why.length > 500)) throw new Error('why is 1 to 500 characters');
        let result: unknown;
        try { result = await hub.call(name, holding ? { repo, number, why } : { repo, number }, signal); }
        catch (err) {
          if (err instanceof HubRefusal) throw older(err, name, 'Upgrade the hub; a merge hold is not a draft hold.');
        }
        // Even when addressed by PR, the receipt names the underlying issue.
        const hold = isRow(result) && result[holding ? 'held' : 'released'];
        if (!isRow(result) || typeof result.repo !== 'string' || result.repo.toLowerCase() !== repo.toLowerCase()
          || !positiveInt(result.number) || !isRow(hold) || typeof hold.why !== 'string' || !hold.why.trim()
          || (holding && hold.why !== String(why).trim()))
          throw new Error(`${name} outcome uncertain. Do not retry: inspect kinetic_draft_status for the issue and check its room.`);
        return shown(args, result);
      },
    };
  }

  // A hub may know the tool but ignore new fields. Check this tool before any conditional write.
  async function checkOutcomes(name: 'link' | 'item_plan', args: unknown, signal?: AbortSignal) {
    if (!isRow(args)) throw new Error('Expected graph arguments');
    const link = name === 'link';
    const needs: string[] = [];
    if (link) {
      if (args.condition === undefined && args.base === undefined) return;
      if (args.kind !== 'blocks') throw new Error('Only blocks accepts a condition');
    } else if (args.after === undefined || typeof args.after === 'string') return;
    const entries = link ? [args] : args.after;
    if (!Array.isArray(entries)) throw new Error('Expected a list of prerequisites');
    for (const entry of entries) {
      if (!link && typeof entry === 'string') continue;
      if (!isRow(entry) || (!link && Object.keys(entry).some(k => !['ref', 'condition', 'base'].includes(k)))) throw new Error('Invalid prerequisite');
      const ref = link ? entry.from : entry.ref;
      const { condition, base } = entry;
      if (typeof ref !== 'string' || !(condition === 'task_success' && /^task:[1-9]\d*$/.test(ref) && base === undefined
        || condition === 'pr_merged' && /^(?:item:)?[^\s/#]+\/[^\s/#]+#[1-9]\d*$/.test(ref) && typeof base === 'string' && /^\S{1,255}$/.test(base)))
        throw new Error('Use task_success on a task or pr_merged with an exact base on a PR');
      needs.push(condition);
    }
    if (!needs.length) return;
    const list = await hub.rpc('tools/list', {}, signal);
    const tool = Array.isArray(list.tools) && list.tools.find(t => isRow(t) && t.name === name);
    const props = tool?.inputSchema?.properties;
    const variants = link ? [{ properties: props }] : props?.after?.items?.anyOf;
    if (!Array.isArray(variants) || !needs.every(c => variants.some(v => {
      const p = v?.properties;
      return (link || p?.ref?.type === 'string') && Array.isArray(p?.condition?.enum) && p.condition.enum.includes(c)
        && (c !== 'pr_merged' || p.base?.type === 'string');
    }))) throw new Error('Hub does not advertise requested outcome conditions. Nothing sent; do not substitute a bare dependency.');
  }

  // Unlike picked(), never coerce or silently drop a node argument, especially preview: dropped, an apply would read as a dry run.
  const pin = { ...S, pattern: '^[0-9a-f]{64}$', description: 'Full node pin from kinetic_nodes (64 lowercase hex digits)' };
  const nodeTool = (name: 'node_hold' | 'node_resources' | 'node_cleanup', description: string, fields: Row = {}): Tool => {
    const properties = { pin, ...fields };
    return {
      spec: { name: `kinetic_${name}`, description, parameters: obj(properties, name === 'node_hold' ? ['pin', 'hold'] : ['pin']) },
      ...(name === 'node_resources' ? { idempotent: true, scripted: true } : {}),
      run: async (args, _ctx, signal) => {
        if (!isRow(args)) throw new Error(`unexpected arguments for ${name}`);
        const { full: _full, ...a } = args;
        if (Object.keys(a).some((k) => !Object.hasOwn(properties, k))) throw new Error(`unexpected arguments for ${name}`);
        if (typeof a.pin !== 'string' || !/^[0-9a-f]{64}$/.test(a.pin)) throw new Error('pin must be 64 lowercase hex digits');
        if (name === 'node_hold' && typeof a.hold !== 'boolean') throw new Error('hold must be a boolean');
        if ('preview' in a && (typeof a.preview !== 'string' || !a.preview.trim())) throw new Error('preview must be a nonblank string or omitted');
        return shown(args, await newer(name, a, 'The board\'s Nodes view shows and holds nodes.', signal));
      },
    };
  };

  const updateTool = (name: 'hub_update_status' | 'hub_update', description: string): Tool => ({
    spec: { name: `kinetic_${name}`, description, parameters: obj({}) },
    ...(name === 'hub_update_status' ? { idempotent: true, scripted: true } : {}),
    run: async (args, _ctx, signal) => {
      if (!isRow(args) || Object.keys(args).some((k) => k !== 'full')) throw new Error(`${name} takes no arguments`);
      const look = 'On the hub\'s host, kinetic-hub status and kinetic-hub update do the same.';
      if (name === 'hub_update_status') return shown(args, await newer(name, {}, look, signal));
      let state: unknown;
      try { state = await newer(name, {}, look, signal); } catch (err) {
        // A refusal says that nothing was begun. Anything else may be the hub going down for the very update.
        if (err instanceof Error && /^(the hub refused|this hub has no)/.test(err.message)) throw err;
        throw new Error('The hub\'s answer was lost, as it is when the hub restarts for the update. Do not ask again: kinetic_hub_update_status says how it went.');
      }
      if (!isRow(state) || typeof state.phase !== 'string') throw new Error('The hub\'s answer is not an update\'s state. Do not ask again: kinetic_hub_update_status says how it went.');
      return shown(args, state);
    },
  });

  const tools: Tool[] = [
    updateTool('hub_update_status', 'Read the hub update state: running version, automatic updates, phase, target version, detail and timestamp (at).'),
    updateTool('hub_update', 'Request a manual hub update only when the owner asks. The hub may restart. Check kinetic_hub_update_status for completion; never retry an uncertain request.'),
    {
      spec: { name: 'kinetic_status', description: 'Whether the Kinetic hub\'s bus is connected, as which lead token, how far its event log was read, and the board addresses (`quiet`: below which what does not wake you is set down).', parameters: obj({}) },
      idempotent: true, scripted: true,
      run: async () => {
        const s = bus.status(), at = origin();
        return json({
          ...s,
          addresses: at === null ? null : { approvals: board(at).waiting, tasks: board(at).tasks, projects: board(at).projects, project: board(at).project('OWNER/REPO'), task: board(at).task('ID'), room: board(at).room('#ROOM'), quiet: board(at).log(at) },
        });
      },
    },
    {
      spec: { name: 'kinetic_guide', description: 'The hub\'s playbook for its lead: the role catalog and when to use each role, roles versus instructions, drafts and the ready gate (triage first, one writer per item, one result per role per revision, rounds, evidence in reviews, overlaps), why for every task, filling free agents only from the real backlog, asking people. Read it when unsure.', parameters: obj({}) },
      idempotent: true, scripted: true,
      run: async (_args, _ctx, signal) => {
        const g = await newer('guide', {}, 'kinetic_roles lists its roles; the kit\'s prompt says how to lead.', signal);
        if (!isRow(g) || typeof g.guide !== 'string') return json(g);
        const roles = Array.isArray(g.roles) ? g.roles.filter(isRow).map((r) => `- ${str(r.name)}${r.kind === undefined ? '' : ` (${str(r.kind)})`}: ${typeof r.use === 'string' ? r.use : ''}`) : [];
        return clip(`${g.guide}${roles.length ? `\n\nThe catalog:\n${roles.join('\n')}` : ''}`);
      },
    },
    {
      spec: { name: 'kinetic_tasks', description: 'List the hub\'s tasks, newest first, one line each: id, role, item, state, priority, failures, verdict, who gave it. Filter by state (open, assigned, waiting, done, superseded, abandoned, cancelled) and repository (OWNER/REPO); `limit` (10 by default); `before` pages back by id.', parameters: obj({ state: S, repo: S, limit: { ...I, minimum: 1, maximum: 500 }, before: I }) },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ state: S, repo: S, limit: I, before: I }));
        if (a.limit === undefined && !(isRow(args) && args.full === true)) a.limit = 10;
        return shown(args, await hub.call('tasks_list', a, signal), tasksBrief);
      },
    },
    {
      spec: {
        name: 'kinetic_task',
        description: 'One task in brief: its card, instructions, attempts (who, outcome), the last of its thread and of what its agents said and did. `full`: the whole card as JSON with the journal summarised (counts and the last entries); `patch` adds a preview. `patchFile: true` instead returns only JSON with path to a private temporary file of the exact stored patch and verified digest, byte count and ref metadata; inspect before use and remove after. Cannot combine with `launches`. `launches: true` overrides both: JSON with only id and observed node launch receipts (agent, attempt, recovery). Missing receipts do not rule out a launch.',
        parameters: obj({ id: taskId, full: B, patch: B, launches: B, patchFile: B }, ['id']),
      },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => {
        if (isRow(args) && 'launches' in args && typeof args.launches !== 'boolean') throw new Error('launches must be a boolean');
        const a = picked(args, obj({ id: S, full: B, patch: B, launches: B, patchFile: B }, ['id']));
        if (isRow(args) && 'patchFile' in args && typeof args.patchFile !== 'boolean') throw new Error('patchFile must be a boolean');
        if (a.patchFile === true) {
          if (a.launches === true) throw new Error('Choose either patchFile or launches');
          return patchFile(a.id, page => newer('task_patch_read', page, 'patch: true is only a preview.', signal), signal);
        }
        if (a.launches === true && typeof a.id !== 'string') throw new Error('expected a task id');
        const t = await hub.call('task_get', { id: a.id, journal: true }, signal);
        if (a.launches === true) return JSON.stringify({ id: a.id, launches: launchReceipts(isRow(t) ? t.journal : undefined) });
        if (!isRow(t)) return json(t);
        const { journal, patch, ...card } = t;
        const out: Row = { ...card, ...(a.patch === true ? { patch } : { patch_chars: typeof patch === 'string' ? patch.length : 0 }), ...summary(Array.isArray(journal) ? journal : []) };
        if (a.full === true) return json(out);
        return `${taskBrief(out)}${a.patch === true && typeof patch === 'string' ? `\npatch:\n${clip(patch, 8000)}` : ''}`;
      },
    },
    passing('kinetic_events', 'events_since', 'The hub\'s event log after a sequence number, oldest first, one line each (the first 12 shown, from `since`; `full` for all, `limit` up to 1000). What did not wake you is here. Name `types` (task.opened, task.released, room.message, action.autofill, ...) to read only those; the journal entries of agents are left out unless asked for by type.',
      obj({ since: { ...I, minimum: 0 }, limit: { ...I, minimum: 1, maximum: 1000 }, types: { type: 'array', items: S } }),
      { reads: true, fmt: eventsBrief, shape: (v) => (Array.isArray(v) ? v.map((e) => (isRow(e) && e.type === 'task.journal' && isRow(e.data) ? { ...e, data: { attempt: e.data.attempt, n: e.data.n, entries: Array.isArray(e.data.entries) ? e.data.entries.length : 0 } } : e)) : v) }),
    passing('kinetic_capacity', 'capacity', 'What the agents online can take now: `free` and `running` agents, nodes online and held, tasks waiting on a person, the queue (`open`, `takeable` by a free agent now, by project and role, `requirements` open tasks have with the nodes and free nodes that meet each, and `notes` such as "2 open tasks need python; no free node has it"), each coding-agent CLI (`by_agent`: nodes it is ready on, free agents there, the earliest end of a quota, `models` chosen for it and actually run), each project (nodes choosing it, their `free` agents, its open and takeable tasks), each node, each node with its `tools` (toolchains and versions; null: too old to say, takes no task that requires any) and what they `provide`, and `idle`: agents free with nothing theirs to take. Look before giving work. Also `overlaps`: live drafts or writers in one project whose paths touch, to merge or order. Free agents with nothing open are not a reason to give work: work answers a person or a change in a project.',
      obj({}), { reads: true }),
    {
      spec: {
        name: 'kinetic_findings_list',
        description: 'Read problems agents reported outside their tasks, across projects or in `repo`. `state` defaults to open; `limit` is 1–500. A finding is not work by itself. Use `full` for evidence and reporting tasks.',
        parameters: FINDINGS,
      },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => shown(args, await newer('findings_list', picked(args, FINDINGS), 'Read the original task reports with kinetic_task.', signal), findingsBrief),
    },
    {
      spec: {
        name: 'kinetic_backlog',
        description: 'The real backlog (Kinetic 1.6): items of the active projects with a next step for agents and nothing in flight, one line each: step (triage, fix, review, round, relook) and next_role, why from the records, how long it waited, whether a person waits, overlaps with live work, and the free node to assign or those that may take it; what was left out (in flight, held, asked, out of rounds, decided) counted, and what you decided on. Each entry is yours to answer: kinetic_give, kinetic_draft_round, kinetic_ask or kinetic_backlog_decide; the hub gives routine ones itself only when you leave them unanswered for long. `repo` for one project; `limit` (10 by default, at most 50).',
        parameters: obj({ repo: { type: 'string', description: 'OWNER/REPO: only that project' }, limit: { ...I, minimum: 1, maximum: 50 } }),
      },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ repo: S, limit: I }));
        if (a.limit === undefined && !(isRow(args) && args.full === true)) a.limit = 10;
        return shown(args, await newer('backlog', a, 'kinetic_capacity and kinetic_items {live: false} show what waits.', signal), backlogBrief);
      },
    },
    {
      spec: {
        name: 'kinetic_lead_actions',
        description: 'What only you take further (Kinetic 1.11.11), whatever the backlog holds: a draft out of rounds, an undecided last result, an approved draft held or blocked that a merge overtook, a possible fix elsewhere, a refused plan, a task no node may take. Each with why, evidence, what it waits on and its next step. Read it when agents are free and the backlog is empty, and where the hub says "see lead_actions". Settle each: kinetic_review_claim for author-excluded, kinetic_draft_round, kinetic_give, kinetic_plan, kinetic_backlog_decide, kinetic_release or kinetic_ask. `ack` (an id) records only that you saw it; it stays until it is settled.',
        parameters: obj({ ack: { ...I, minimum: 1, description: 'The id of one of them, to record that you have seen it' } }),
      },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => shown(args, await newer('lead_actions', picked(args, obj({ ack: I })), 'kinetic_backlog and kinetic_prs_status show what waits.', signal), actionsBrief),
    },
    {
      spec: {
        name: 'kinetic_backlog_decide',
        description: 'Answer backlog entries you do not give now (Kinetic 1.8), several at once. defer: not yet, with `until`: the items it waits for ("#12", "owner/repo#12") and at most one time (ISO, seven days ahead at most); the hub brings it back when they are closed or the work in flight on them ended, at the time, or after a week. skip: not to be done; back only when a person says something new on it. The hub keeps the decision and `why`, so you need not remember it. Answers one line each: taken, or NOT taken and why.',
        parameters: obj({ decisions: { type: 'array', minItems: 1, maxItems: 30, items: obj({ repo, number, decision: { type: 'string', enum: ['defer', 'skip'] }, until: { type: 'array', items: S, maxItems: 10 }, why: { type: 'string', description: 'In a sentence, up to 500 characters' } }, ['repo', 'number', 'decision', 'why']) } }, ['decisions']),
      },
      run: async (args, _ctx, signal) => {
        let decisions = isRow(args) ? args.decisions : undefined;
        if (typeof decisions === 'string') { try { decisions = JSON.parse(decisions); } catch { /* refused below */ } }
        if (isRow(decisions)) decisions = [decisions];
        if (!Array.isArray(decisions) || decisions.length === 0 || !decisions.every(isRow)) throw new Error('decisions is a list of {repo, number, decision: "defer" | "skip", until, why}');
        return shown(args, await newer('backlog_decide', { decisions }, 'Say in the item\'s room why it waits, and keep what it waits for on your agenda.', signal), decisionsBrief);
      },
    },
    {
      spec: { name: 'kinetic_nodes', description: 'The hub\'s nodes, as the board\'s Nodes view shows them: owner, name, online, held, agents offered and the limit, paused and why, chosen projects, each coding-agent CLI with its state and model (chosen, and `last_model` actually run), running tasks with their models, its `tools` and what they `provide`, and usage. With `pin`, one node with its last attempts and its history.', parameters: obj({ pin: { type: 'string', description: 'One node\'s pin, as kinetic_nodes or kinetic_capacity gives it' } }) },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ pin: S }));
        return shown(args, typeof a.pin === 'string' ? await hub.call('node_get', { pin: a.pin }, signal) : await hub.call('nodes_list', {}, signal));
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
      spec: { name: 'kinetic_roles', description: 'The hub\'s roles, each with its prompt and version: what an agent is told for a task of that role (kinetic_give gives work with one).', parameters: obj({}) },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => shown(args, await hub.read('kinetic://roles', signal), rolesBrief),
    },
    {
      spec: {
        name: 'kinetic_role_define',
        description: 'Create a role or replace its prompt: a name (small letters, digits, hyphens) and the prompt agents get for tasks with it. A role is a lasting way of working, never one task: the catalog (triage, design, fix, docs, review, verify, benchmark; kinetic_guide) covers most work, and what one task needs goes in its `instructions` and `context`. With `project` the role is that project\'s alone, and may hold what is known of its codebase. From the lead on a hub of Kinetic 1.2 it is a proposal: the operators decide it (their Needs you), and `why` says what lasting need it serves.',
        parameters: ROLE_DEFINE,
      },
      run: async (args, _ctx, signal) => {
        const a = picked(args, ROLE_DEFINE);
        // A hub before 1.2 ignores why and defines the role at once.
        const r = await hub.call('role_define', a, signal);
        if (isRow(r) && r.proposed === true) {
          return `Proposed, not defined: the operators decide it${r.request === undefined ? '' : ` (request ${str(r.request)}${r.room === undefined ? '' : ` in ${str(r.room)}`})`}${r.already === true ? '; the same proposal was already open' : ''}. The role exists once one approves; until then give work with a catalog role and \`instructions\`.\n${shown(args, r)}`;
        }
        return shown(args, r);
      },
    },
    passing('kinetic_role_remove', 'role_remove', 'Remove a role (with `project`, that project\'s own): to fold a one-off role into a general one, or drop one no longer used. The hub refuses while it has live tasks. It cannot be taken back except by defining it again.', obj({ name: S, project: { type: 'string', description: 'OWNER/REPO, for that project\'s role' } }, ['name'])),
    // Pipeline rules: routine follow-ups the hub opens itself, deterministically, instead of assignments by hand.
    passing('kinetic_rules', 'rule_list', 'The hub\'s pipeline rules (with `project`, those that apply there): each with what it fires `on`, the roles it opens with their requires, instructions and priority, its `when` filters, its version, how many tasks it opened (`fired`) and when last.',
      obj({ project: { type: 'string', description: 'OWNER/REPO: only the rules that apply there' } }), { reads: true }),
    passing('kinetic_rule_define', 'rule_define', 'Create or replace a pipeline rule: when something happens to an item, the hub opens one task per listed role on it at its current head, at once, with no label and no turn of yours. Use it for routine follow-ups instead of assigning them by hand each time (say a review and audits on every head of a pull request Kinetic opened); keep exceptions, choosing work and merges as your own decisions. '
      + '`on`: draft.revised (an issue\'s draft got a revision, Kinetic 1.2: its reviews run there, and the roles of these rules are what kinetic_draft_publish waits for), pull_request.opened (opened, reopened or marked ready), pull_request.kinetic (a pull request Kinetic opened: on opening and every new head), pull_request.synchronize (any new head), pull_request.labeled:LABEL, issue.labeled:LABEL, task.done:ROLE (chain: when a task of ROLE finishes, on the same item and head). '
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
      run: async (args, _ctx, signal) => {
        const list = await hub.read('kinetic://projects', signal), at = origin();
        return shown(args, Array.isArray(list) && at !== null ? list.map((p) => (isRow(p) && typeof p.repo === 'string' ? { ...p, board: board(at).project(p.repo) } : p)) : list);
      },
    },
    {
      spec: {
        name: 'kinetic_items',
        description: 'A project\'s issues and pull requests as GitHub has them, one line each with labels and Kinetic tasks: `state` (open, closed, all), `kind` (issue, pr), `live` true for only those with a live Kinetic task, false for only those without; `limit` lines (10 by default). For what agents should do next, kinetic_backlog. Labels ask agents for nothing.',
        parameters: obj({ repo, state: { type: 'string', enum: ['open', 'closed', 'all'] }, kind: { type: 'string', enum: ['issue', 'pr'] }, live: { type: 'boolean', description: 'Only items with (true) or without (false) a live Kinetic task' }, limit: { ...I, minimum: 1, maximum: 500, description: 'How many lines to show (10 by default)' } }, ['repo']),
      },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ repo: S, state: S, kind: S, live: B }, ['repo']));
        const limit = isRow(args) && Number.isInteger(Number(args.limit)) && Number(args.limit) > 0 ? Number(args.limit) : 10;
        return shown(args, liveOnly(await hub.call('project_items', a, signal), a.live), (v) => itemsBrief(v, limit));
      },
    },
    passing('kinetic_item', 'item_get', 'One issue or pull request: its text, labels, comments, reviews and checks, and its Kinetic tasks (texts cut at 500 characters; `full` for all).', obj({ repo, number }, ['repo', 'number']), { reads: true }),
    {
      spec: {
        name: 'kinetic_give',
        description: 'Give an issue or pull request to agents: the hub opens the task itself, inside Kinetic, at `priority`, only on a node with what `requires` names (else the role\'s); nothing is written on GitHub (no label). A give is one task, not a standing request: a new push does not repeat it (a rule on pull_request.synchronize does). `why` (required from the lead) is what the work answers: a person\'s request, an event, a draft revision; free agents are not a reason. Triage first: the first writer (fix) on an issue needs a finished triage, unless `trivial` (a typo, a one-line change all agree on) with why saying so. On an issue a writer continues its draft, published later with kinetic_draft_publish; one writer per item. A role given again where its result stands for the current revision opens nothing: the answer is `already` {task, verdict}. When the writer\'s paths touch other live work the answer lists them in `overlaps`: merge or order the items. `instructions` complement the role for this one task, private, read right after the role\'s prompt: Goal, Must not change, Done when. The tasks, room messages and items they refer to go in `context`, never as bare numbers; `scope` (a writer on an issue: partial or fix) is a field, never a SCOPE: line. The answer names the `task` opened, and `notes` on instructions an agent will find hard to use. `note` is public: a short comment on the item on GitHub.',
        parameters: GIVE,
      },
      run: async (args, _ctx, signal) => {
        // Check before picked can coerce a string or drop null into an ordinary give.
        if (isRow(args) && Object.hasOwn(args, 'refresh_revision') && !positiveInt(args.refresh_revision))
          throw new Error('refresh_revision must be a positive safe integer');
        const a = picked(args, GIVE);
        if (a.trivial === true && a.why === undefined) throw new Error('trivial needs why: say why the issue needs no triage');
        if (a.context !== undefined) a.context = contextOf(a.context);
        if (a.refresh_revision !== undefined && !supportsRefresh(await hub.rpc('tools/list', {}, signal)))
          throw new Error('this hub does not clearly advertise item_give with refresh_revision; check the hub before refreshing');
        // A hub before 1.2 ignores why and trivial: it keeps no reason and has no triage gate; one before 1.5 ignores context and scope.
        return given(await hub.call('item_give', a, signal), a, (v) => shown(args, v));
      },
    },
    {
      spec: {
        name: 'kinetic_instruct',
        description: 'Set what one live task (open, assigned or waiting) needs past its role: Goal, Must not change, Done when, with the work they refer to in `context`. Private, never on GitHub. Replaces its instructions (empty clears them), or with `append` adds to them; an agent working on it gets the change at once, and every later attempt gets them after the role\'s prompt. `context` replaces the task\'s ([] clears it). `requires` replaces what it needs on a node ([] clears it: the role\'s apply). Give instructions, context, requires or some of them. The answer\'s `notes` point out what an agent will find hard to use.',
        parameters: INSTRUCT,
      },
      run: async (args, _ctx, signal) => {
        const a = picked(args, INSTRUCT);
        if (a.context !== undefined) a.context = contextOf(a.context);
        return instructed(await hub.call('task_instruct', a, signal), (v) => shown(args, v));
      },
    },
    {
      spec: { name: 'kinetic_withdraw', description: 'Take an issue or pull request back from agents: the hub cancels its live tasks (only the one of `role`, when given) and answers which, in `cancelled`. Nothing is written on GitHub.', parameters: obj({ repo, number, role: S }, ['repo', 'number']) },
      run: async (args, _ctx, signal) => withdrawn(await hub.call('item_withdraw', picked(args, obj({ repo: S, number: I, role: S }, ['repo', 'number'])), signal), (v) => shown(args, v)),
    },
    {
      spec: { name: 'kinetic_comment', description: 'Comment on an issue or pull request on GitHub, as the hub\'s App: only to answer people there (a question, a request). Never to hold a merge or to tell agents what to do: hold with kinetic_hold, give work with kinetic_give.', parameters: obj({ repo, number, text: S }, ['repo', 'number', 'text']) },
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ repo: S, number: I, text: S }, ['repo', 'number', 'text']));
        remember(a.repo, a.number, a.text);
        return shown(args, await hub.call('item_comment', a, signal));
      },
    },
    // What changes GitHub for good: each through the hub's App, refused by the hub or by GitHub with the reason.
    {
      spec: {
        name: 'kinetic_merge',
        description: 'Merge a pull request on GitHub, as the hub\'s App. `method` merge, squash or rebase (by default squash where the project allows it); `sha` the head you checked, refused if it moved. Refused with the reason when it is held on the hub (kinetic_hold; a lead\'s `force` does not pass a hold), a draft, closed or conflicting, when GitHub\'s branch protection says no (a review required), or when its required checks fail or are still running, unless `force`: only when the owner said so. A kinetic/task-N branch is deleted once merged.',
        parameters: MERGE,
      },
      run: async (args, _ctx, signal) => {
        const a = picked(args, MERGE);
        try { return shown(args, await hub.call('item_merge', a, signal)); } catch (err) {
          const m = err instanceof Error ? /is held on the hub by (.+?) \((\w+)\): ([\s\S]*?)\. Settle that/.exec(err.message) : null;
          if (m === null) throw err;
          throw new Error(`${(err as Error).message}\nIt is held on the hub by ${m[1]} (${m[2]}) until this is settled: ${m[3]}. Settle it first (a fix round, an answer from the person), then `
            + (m[2] === 'lead' ? `kinetic_release {repo: "${a.repo}", number: ${a.number}} and merge.` : `ask whoever held it to release it (kinetic_ask {who: "${m[2] === 'operator' ? 'operators' : 'maintainers'}"}): a lead releases only a lead's hold, and force does not pass one.`));
        }
      },
    },
    {
      spec: { name: 'kinetic_close', description: 'Close an issue or pull request on GitHub, as the hub\'s App: stale, duplicate or superseded work. `comment` says why, posted first. kinetic_reopen_item opens it again.', parameters: obj({ repo, number, comment: S }, ['repo', 'number']) },
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ repo: S, number: I, comment: S }, ['repo', 'number']));
        if (typeof a.comment === 'string') remember(a.repo, a.number, a.comment);
        return shown(args, await hub.call('item_close', a, signal));
      },
    },
    passing('kinetic_reopen_item', 'item_reopen', 'Reopen a closed issue or pull request on GitHub (a merged one stays merged). For a task, kinetic_reopen.', obj({ repo, number }, ['repo', 'number'])),
    reviewHandoff('review_claim', 'Lead only: claim the review from kinetic_lead_actions author-excluded at its exact live head. Requires a linked non-author GitHub login. Reserves the task across restarts until completion, cancellation, reopening or a push. Keep prior_findings for kinetic_review_complete; already does not repeat them. Never retry an uncertain write.'),
    reviewHandoff('review_complete', 'Finish the same claimed task with a submitted GitHub review at the live claimed head by your linked account or a maintainer, never the author. APPROVED or CHANGES_REQUESTED determines the verdict. Approval must say what was checked and resolve every prior finding: DISPOSITION: <task> addressed|obsolete — why in the review, or supply explicit dispositions for omissions. Outstanding in either blocks approval. Posts nothing; holds and checks remain. Never retry an uncertain write.'),
    passing('kinetic_review', 'item_review', 'Review a pull request on GitHub, as the hub\'s App: APPROVE, REQUEST_CHANGES or COMMENT, with `body` (required unless approving) saying what was checked or what must change. GitHub does not let the App approve its own pull requests; people review those.',
      obj({ repo, number, event: { type: 'string', enum: ['APPROVE', 'REQUEST_CHANGES', 'COMMENT'] }, body: S }, ['repo', 'number', 'event'])),
    passing('kinetic_labels', 'item_labels', 'Add and remove labels on an issue or pull request, any labels (bug, duplicate, good first issue, ...); one GitHub lacks is made. Labels ask agents for nothing, a kinetic one neither: work is given with kinetic_give and taken back with kinetic_withdraw.',
      obj({ repo, number, add: { type: 'array', items: S }, remove: { type: 'array', items: S } }, ['repo', 'number'])),
    passing('kinetic_update_branch', 'item_update_branch', 'Bring a pull request\'s branch up to date with its base on GitHub (a merge of the base into it), say before merging when it is behind. Conflicts are refused: give the pull request to agents to resolve them.',
      obj({ repo, number }, ['repo', 'number'])),
    // Driving pull requests to merge: one picture of each at its current head, a failed publish retried, and what the work came to.
    passing('kinetic_pr_status', 'pr_status', 'One pull request\'s way to a merge at its current head, in brief: READY or not; `held` (on the hub: by whom, why); `blockers` (held, checks-failing, checks-pending, changes-requested, findings-unresolved and verdict-changes with the tasks whose findings stand, conflicts, draft, missing-role, dependency, running, ...); `attention`: what people said on GitHub since the head (answer them there when they asked); Kinetic\'s roles with their verdicts, what runs, checks, reviews, dependencies, the issues it closes. Look before merging, and to see what stands between a pull request and its merge.',
      obj({ repo, number }, ['repo', 'number']), { reads: true, fmt: (v) => (isRow(v) ? prBrief(v) : brief(v)) }),
    {
      spec: { name: 'kinetic_hold', description: 'Hold a pull request\'s merge on the hub (Kinetic 1.5.2) while something is settled (a finding, a reproduced bug, a person\'s question): `why` says what. Nothing goes to GitHub; kinetic_pr_status shows a held blocker and kinetic_merge refuses it until kinetic_release. Holding again replaces why. Conflict refreshes can still run; use kinetic_draft_hold separately to stop automatic rounds. The way to stop a merge, never a GitHub comment.', parameters: obj({ repo, number, why: { type: 'string', description: 'What has to be settled before it may be merged (up to 500 characters)' } }, ['repo', 'number', 'why']) },
      run: async (args, _ctx, signal) => shown(args, await newer('pr_hold', picked(args, obj({ repo: S, number: I, why: S }, ['repo', 'number', 'why'])), 'Say in the pull request\'s room why it must wait, and do not merge it.', signal)),
    },
    {
      spec: { name: 'kinetic_release', description: 'Release a hold on a pull request\'s merge (kinetic_hold) once what it waited for is settled. A lead releases only a hold a lead gave; an operator\'s or a maintainer\'s is theirs to release.', parameters: obj({ repo, number }, ['repo', 'number']) },
      run: async (args, _ctx, signal) => shown(args, await newer('pr_release', picked(args, obj({ repo: S, number: I }, ['repo', 'number'])), 'It has no holds to release.', signal)),
    },
    // A legacy pull request a person confirmed is partial work (Kinetic 1.11.4): the lead proposes, an operator approves.
    {
      spec: { name: 'kinetic_scope_correct', description: 'Propose recording a legacy pull request (kinetic_draft_status lists it as a fixed-elsewhere blocker with scope legacy) as partial work, so it no longer blocks publishing a fix of the issue (Kinetic 1.11.4). It asks the operators (#operators, their "Needs you") and is recorded when one approves; checked now and again then. A patch that changes code is recorded as part only (Kinetic 1.11.6; an older hub refuses it), never tests or docs. Only when a person or a verification confirmed it, never from a title: `why` says what confirmed it. For a PR with corrections pushed, use part and give both head and review after a person reviewed the whole corrected PR. The review must be current, after the last correction, approving with RAN/CHECKED evidence. A moved head needs a new review and proposal. Otherwise omit both fields. pull_url is the task\'s pull request as you checked it. Nothing goes to GitHub.', parameters: SCOPE_CORRECT },
      run: async (args, _ctx, signal) => {
        // Check presence before picked can drop nulls or stringify a numeric review.
        if (!isRow(args) || !('head' in args || 'review' in args))
          return shown(args, await newer('task_scope_correct', picked(args, SCOPE_CORRECT), 'Ask the operators to correct it (kinetic_ask {who: "operators"}) with the task, the pull request and the scope.', signal));
        if (!('head' in args && 'review' in args)) throw new Error('head and review go together');
        if (args.scope !== 'part') throw new Error('head and review require scope part');
        if (typeof args.head !== 'string' || !scopeHead.test(args.head)) throw new Error('head must be 40 lowercase hex digits');
        if (typeof args.review !== 'string' || !scopeReview.test(args.review)) throw new Error('review must be a positive task ID string (1–15 digits)');
        const proposal = picked(args, SCOPE_CORRECT);
        // Older hubs may ignore extra arguments. Never try an unpinned proposal instead.
        const list = await hub.rpc('tools/list', {}, signal);
        const tool = Array.isArray(list.tools) && list.tools.find(t => isRow(t) && t.name === 'task_scope_correct');
        const props = tool?.inputSchema?.properties;
        if (props?.head?.type !== 'string' || props?.review?.type !== 'string')
          throw new Error('this hub does not advertise task_scope_correct with head and review; upgrade the hub first');
        return shown(args, await hub.call('task_scope_correct', proposal, signal));
      },
    },
    // The work graph (Kinetic 1.10, planned steps 1.11): what waits for what, and the next steps kept in it instead of remembered.
    {
      spec: { name: 'kinetic_link', description: 'Draw an edge in the hub\'s work graph (Kinetic 1.10): kind blocks makes `to` wait for closure by default or an explicit outcome on `from` ("#120 waits for #118", across projects too); the backlog leaves a held item out as blocked. An edge that would close a cycle of blocks is refused. The others (part-of, fixes, supersedes, duplicates, relates) are for reading.', parameters: LINK },
      run: async (args, _ctx, signal) => {
        await checkOutcomes('link', args, signal);
        return shown(args, await newer('link', picked(args, LINK), 'Say in the item\'s room what it waits for, and kinetic_backlog_decide defer it until then.', signal));
      },
    },
    {
      spec: { name: 'kinetic_unlink', description: 'Remove an edge of the work graph (kinetic_link).', parameters: obj({ from: REF, to: REF, kind: (LINK.properties as Row).kind }, ['from', 'to', 'kind']) },
      run: async (args, _ctx, signal) => shown(args, await newer('unlink', picked(args, obj({ from: S, to: S, kind: S }, ['from', 'to', 'kind'])), 'There are no edges to remove.', signal)),
    },
    {
      spec: { name: 'kinetic_graph', description: 'The work graph around an item (OWNER/REPO#12), a task (task:345) or a planned step (plan:7), to `depth` links (2 by default, at most 5): the edges drawn and those the hub\'s records say (a subtask\'s parent, the tasks on an item, a draft\'s pull request, planned steps), whether each is open, `held_by` (what holds it back now) and `waits_for` (everything upstream by blocks).', parameters: obj({ ref: REF, depth: I }, ['ref']) },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => shown(args, await newer('graph', picked(args, obj({ ref: S, depth: I }, ['ref'])), 'Read kinetic_item and kinetic_task instead.', signal)),
    },
    {
      spec: { name: 'kinetic_plan', description: 'Plan a step ahead in the work graph (Kinetic 1.11) instead of remembering it: kinetic_give\'s fields except note and refresh_revision, kept as plan:N with what `after` names, and given by the hub itself (through item_give, with all its checks) once its prerequisites are satisfied: "the fix of #12 after #10 merges", "docs once task:345 is done", "the review of #7 after plan:3". A step is done when the task it opened is done, so steps chain. One the hub cannot give when it is due is kept refused and you are told in the item\'s room. Plan only what follows from what is decided, one or two steps ahead, never chains to fill capacity.', parameters: PLAN },
      run: async (args, _ctx, signal) => {
        if (isRow(args) && Object.hasOwn(args, 'refresh_revision')) throw new Error('refresh_revision is only for kinetic_give');
        await checkOutcomes('item_plan', args, signal);
        const a = picked(args, PLAN);
        if (a.trivial === true && a.why === undefined) throw new Error('trivial needs why: say why the issue needs no triage');
        if (a.context !== undefined) a.context = contextOf(a.context);
        return shown(args, await newer('item_plan', a, 'Remember the step and kinetic_give it when what it waits for is done.', signal));
      },
    },
    passing('kinetic_plans', 'plans', 'Planned steps (kinetic_plan), oldest first: item, role, why, who planned it, state (planned; opened with its task; cancelled; refused with why) and `waits_for` (the open things holding it back now). repo, number: one project\'s or item\'s; state: planned (default) or all.',
      obj({ repo, number, state: { type: 'string', enum: ['planned', 'opened', 'cancelled', 'refused', 'all'] } }), { reads: true }),
    {
      spec: { name: 'kinetic_plan_cancel', description: 'Take back a planned step not given yet (kinetic_plan), with why.', parameters: obj({ plan: REF, why: { type: 'string', description: 'Why it is not needed' } }, ['plan', 'why']) },
      run: async (args, _ctx, signal) => shown(args, await newer('plan_cancel', picked(args, obj({ plan: S, why: S }, ['plan', 'why'])), 'There are no planned steps on this hub.', signal)),
    },
    {
      spec: { name: 'kinetic_decisions', description: 'What people and you recorded as decided (Kinetic 1.11), newest first: a message of kind decision, or a line DECISION: ... in your message, in any room, people\'s conversations with you (#lead/LOGIN) most of all. They stand until a newer one says otherwise; kinetic_guide carries the newest 30. room: one room\'s only. To record one, write a line DECISION: what was decided, in the room where it was settled.', parameters: obj({ room, limit: I }) },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => shown(args, await newer('decisions', picked(args, obj({ room: S, limit: I })), 'Keep what was decided in your notes.', signal)),
    },
    passing('kinetic_prs_status', 'prs_status', 'Every pull request Kinetic opened or has tasks on, one line each: ready or its blockers, held, people\'s words since the head; open ones by default (`state` all: closed ones too); every project\'s when `repo` is left out. kinetic_pr_status for one whole.',
      obj({ repo: { type: 'string', description: 'OWNER/REPO: only that project\'s' }, state: { type: 'string', enum: ['open', 'all'] } }), { reads: true, fmt: prsBrief }),
    passing('kinetic_republish', 'task_republish', 'Publish a done task\'s result again (its pull request, or its comment) when publishing it failed, from the patch the hub keeps: instead of rebuilding the patch by hand. Answers `pull_url`, `comment_url` and `published`, with `error` when GitHub refused again. The hub refuses a task that is stale, superseded, not done, or a subtask.',
      obj({ task: taskId }, ['task'])),
    // Drafts (Kinetic 1.2): an issue's work stays inside Kinetic as revisions until it is ready, then goes out as one pull request.
    {
      spec: { name: 'kinetic_draft_status', description: 'An issue\'s draft: its revisions (who wrote each and the files it changes), the current one, the roles the project\'s rules require on it with their verdicts there, what runs, the blockers to publishing it, `ready`, whether and where it is published, its writer rounds (budget, granted, used, left; past them a person decides), and `overlaps` with other live drafts or writers in the project. Triage alone creates no draft. For a first writer use kinetic_item task history and kinetic_give overlap notices. Read this after a draft revision exists, before publication or another writer.', parameters: obj({ repo, number: { ...number, description: 'The issue number, not the PR number. For a PR use kinetic_pr_status.' } }, ['repo', 'number']) },
      idempotent: true, scripted: true,
      run: async (args, _ctx, signal) => draftStatus(args, await newer('draft_status', picked(args, obj({ repo: S, number: I }, ['repo', 'number'])), 'There work goes out as pull requests directly: kinetic_pr_status shows them.', signal)),
    },
    draftControl('draft_hold', 'Hold a draft by issue or draft PR number. Give why (holding again replaces it). Reviews continue, but publication and automatic fix rounds stop. Independent of kinetic_hold, which blocks merge but permits conflict refreshes. Release with kinetic_draft_release.'),
    draftControl('draft_release', 'Release a draft hold by issue or draft PR number. A ready draft can publish immediately unless autopublish is disabled. A lead releases only holds given by a lead. Does not release a merge hold.'),
    {
      spec: { name: 'kinetic_draft_scope', description: 'Settle scope-mismatch on a published draft (Kinetic 1.11.26). Publish the latest revision first and check the PR text on GitHub: for partial neither title nor description closes the issue; for fix the description says Fixes #N and neither says partial. Records the decision for this head, base and revision, without editing or merging the PR.', parameters: obj(DRAFT_SCOPE, Object.keys(DRAFT_SCOPE)) },
      run: async (args, _ctx, signal) => {
        if (!isRow(args) || Object.keys(args).some(k => k !== 'full' && !Object.hasOwn(DRAFT_SCOPE, k))) throw new Error('unexpected arguments for draft_scope');
        const { repo, number, scope, why, head } = args;
        if (typeof repo !== 'string' || !scopeRepo.test(repo)) throw new Error('repo is OWNER/NAME');
        if (!positiveInt(number)) throw new Error('number is the positive issue number');
        if (scope !== 'fix' && scope !== 'partial') throw new Error('scope is fix or partial');
        if (typeof why !== 'string' || !why.trim() || why.length > 500) throw new Error('why is 1 to 500 characters');
        if (typeof head !== 'string' || !scopeHead.test(head)) throw new Error('head must be the full lowercase published PR head SHA');
        if (Object.hasOwn(args, 'full') && typeof args.full !== 'boolean') throw new Error('full must be boolean');
        let result: unknown;
        try { result = await hub.call('draft_scope', { repo, number, scope, why, head }, signal); }
        catch (err) {
          if (err instanceof HubRefusal) throw older(err, 'draft_scope', 'Upgrade the hub before settling scope.');
        }
        if (!isRow(result) || typeof result.repo !== 'string' || result.repo.toLowerCase() !== repo.toLowerCase()
          || result.number !== number || result.scope !== scope || result.head !== head || !positiveInt(result.revision)
          || (result.already !== true && !Object.hasOwn(result, 'from')))
          throw new Error('draft_scope outcome uncertain. Do not retry: inspect kinetic_draft_status with full: true for scope_decision and check the issue room.');
        return shown(args, result);
      },
    },
    {
      spec: { name: 'kinetic_draft_breaking', description: 'Retire obsolete BREAKING CHANGE lines in favor of lines that stay. Use the issue number, latest draft revision and exact replaces and superseded_by pins from kinetic_draft_status (full: true, revisions[].migration). Say what you checked in why. No text. Before first publication omit head and tree (metadata only). On published Rayforce dev only (Kinetic 1.11.31), give both head and tree, latest revision already published and one shared active superseded_by line. Appends one same-tree commit to the PR. After a lost answer use only identical pins.', parameters: obj(BREAKING, Object.keys(BREAKING_REQUIRED)) },
      run: async (args, _ctx, signal) => {
        const correction = breakingArgs(args);
        const published = 'head' in correction;
        if (!supportsCorrection(await hub.rpc('tools/list', {}, signal), published))
          throw new Error(`this hub does not advertise draft_breaking with superseded_by${published ? ' and head/tree (Kinetic 1.11.31)' : ''}; upgrade the hub before correcting migration lines`);
        return shown(args, await hub.call('draft_breaking', correction, signal));
      },
    },
    {
      spec: { name: 'kinetic_draft_consolidate', description: 'Lead/operator: before review, mark an unpublished issue draft as replacing supersedes. The hub pins current PR heads, disables autopublish and writes nothing to GitHub. Same set and heads: already. Changed pins require fresh review. Check kinetic_draft_status for approval of the current revision by a review assigned after marking; first kinetic_draft_publish must name exactly these PRs at unchanged heads. Never retry an uncertain mark.', parameters: obj(CONSOLIDATE, ['repo', 'number', 'supersedes', 'why']) },
      run: async (args, _ctx, signal) => {
        const a = consolidationArgs(args);
        let result: unknown;
        try { result = await hub.call('draft_consolidate', a, signal); }
        catch (err) {
          if (err instanceof HubRefusal) throw older(err, 'draft_consolidate', 'Upgrade before marking a consolidation.');
        }
        if (!confirmedMark(result, a)) throw new Error('Consolidation outcome uncertain. Do not retry: inspect kinetic_draft_status with full: true for consolidation.sources and revision.');
        return json(result); // Keep every pinned head even without full.
      },
    },
    {
      spec: { name: 'kinetic_draft_publish', description: 'Publish an issue\'s draft to GitHub once it is ready (the hub tells draft.ready; kinetic_draft_status says so too) (every role the rules require approved its current revision, nothing writing or reviewing it). The first time it opens one pull request; later revisions go to that pull request as one commit each. Refused with the blockers when not ready. `why` says why it is ready to go out now; it is kept with the publication and said in the draft\'s room. For a marked draft use exactly the PRs pinned by kinetic_draft_consolidate, still at those heads. `supersedes` (a consolidation\'s first publication, Kinetic 1.8.3): Kinetic\'s own open pull requests in the same repository whose work it carries (a review checked it): they no longer block it as the issue\'s pull request, and the hub closes each with a link to the new one.', parameters: obj({ repo, number, why: { type: 'string', description: 'Why it is ready to go out now (up to 500 characters)' }, supersedes: { type: 'array', items: I, description: 'Kinetic pull requests this consolidation replaces' } }, ['repo', 'number', 'why']) },
      run: async (args, _ctx, signal) => shown(args, await newer('draft_publish', picked(args, obj({ repo: S, number: I, why: S, supersedes: { type: 'array' } }, ['repo', 'number', 'why'])), 'There a task publishes its own pull request; kinetic_republish publishes a failed one again.', signal)),
    },
    {
      spec: { name: 'kinetic_draft_round', description: 'Give a fix round on a draft\'s pull request: from `checks` (the checks that failed at its head, with the failed jobs\' log tails) or from `review` (the review threads that wait on Kinetic and people\'s reviews at its head; `threads` to name only some). It is a writer (`role`, fix by default) on the draft\'s issue, with those findings as its instructions; its revision is published as usual and the hub answers the threads. `why` says what the round answers (a backlog entry\'s why). Refused while a writer is live, the rounds are spent, or nothing waits.', parameters: DRAFT_ROUND },
      run: async (args, _ctx, signal) => shown(args, await newer('draft_round', picked(args, DRAFT_ROUND), 'There give a fix on the issue with kinetic_give, the failing checks or review in its instructions.', signal)),
    },
    {
      spec: {
        name: 'kinetic_ask',
        description: 'Ask a person a question: the way to escalate (scope, behaviour, compatibility, a stuck draft). It goes to their "Needs you" on the board; a plain message is never a question. `who`: a GitHub login, operators or maintainers (of the room\'s project). `options`: what to pick from, when the answer is a choice: each {label, detail?, recommended?}, a short label, the rest in detail, and mark the one you recommend (at most one); never list options in the text instead. Where: `room`, or the item\'s room from `repo` and `number`, or with `task` its room (and the task waits on the answer). The answer wakes you when it comes; `wait_seconds` waits for it here. `question` (its number) waits again on one asked before.',
        parameters: obj({ who: S, text: S, options: { type: 'array', description: '1 to 8 choices: {label, detail?, recommended?}; mark the one you recommend', items: { anyOf: [S, { type: 'object', properties: { label: S, detail: S, recommended: { type: 'boolean' } }, required: ['label'] }] } }, room, repo, number, task: taskId, passes: { ...I, description: 'The question that came to you first (its message number) and that this puts to a person: they see yours instead, and their answer answers both' }, question: { ...I, description: 'A question asked before, to wait on again' }, wait_seconds: { ...I, minimum: 0, maximum: 600 } }),
      },
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ who: S, text: S, options: { type: 'array' }, room: S, repo: S, number: I, task: S, passes: I, question: I, wait_seconds: I }));
        if (a.question === undefined && (typeof a.who !== 'string' || typeof a.text !== 'string')) throw new Error('give who and text, or question');
        if (a.room === undefined && typeof a.repo === 'string' && typeof a.number === 'number') a.room = roomOfItem(a.repo, a.number);
        if (a.question === undefined && a.room === undefined && a.task === undefined) throw new Error('give room, repo and number, or task: where to ask');
        // Kinetic 1.4 takes {label, detail?, recommended?}; older hubs take strings only.
        if (Array.isArray(a.options)) a.options = a.options.map((o: unknown) => o && typeof o === 'object' && typeof (o as { label?: unknown }).label === 'string'
          ? { label: (o as { label: string }).label, ...typeof (o as { detail?: unknown }).detail === 'string' ? { detail: (o as { detail: string }).detail } : {}, ...(o as { recommended?: unknown }).recommended === true ? { recommended: true } : {} }
          : String(o));
        delete a.repo; delete a.number;
        if (typeof a.who === 'string') a.who = a.who.replace(/^@/, '');
        const r = await newer('ask', a, 'Ask in a room with kinetic_post {kind: "question"}, mentioning the person; their answer to it wakes you.', signal);
        if (isRow(r) && r.answer === null) return `Asked, not answered yet: question ${str(r.question)} in ${str(r.room)} waits on their Needs you. Its answer wakes you when it comes.\n${shown(args, r)}`;
        return shown(args, r);
      },
    },
    passing('kinetic_metrics', 'metrics', 'How well the work went since `since` (ms since the epoch; a week back by default), for one project (`repo`) or all with each apart. `outcomes` first, what to judge yourself by: drafts merged and merged as published, drafts closed unmerged, per merged fix its tasks, tokens and writer rounds, discarded work (superseded, stale, kept off a draft, duplicates refused) and its share. Then merges into the default branch (merged_to_default), issues closed by them, lead times between stages (median, p90), tokens and cost per merge. `activity` last: counters of what ran, not a measure of the work.',
      obj({ repo: { type: 'string', description: 'OWNER/REPO: only that project' }, since: { ...I, minimum: 0, description: 'From when, in ms since the epoch' } }), { reads: true, shape: outcomesFirst, fmt: (v) => brief(isRow(v) ? { ...v, projects: undefined } : v) }),
    passing('kinetic_prioritize', 'task_prioritize', 'Set a task\'s priority: higher goes to a free agent first; 0 is the default, and a negative one waits behind the rest.', obj({ id: taskId, priority: I }, ['id', 'priority'])),
    passing('kinetic_cancel', 'task_cancel', 'Cancel a live task: its agent is told to stop and its subtasks are cancelled. kinetic_reopen brings it back, with its journal and patch.', obj({ id: taskId, reason: S }, ['id'])),
    passing('kinetic_reopen', 'task_reopen', 'Reopen an ended task (done, abandoned, cancelled), keeping its journal and patch: it goes back to the queue.', obj({ id: taskId }, ['id'])),
    passing('kinetic_rooms', 'rooms_list', 'The hub\'s rooms, with how many messages each holds and the last one\'s number. An item\'s or a task\'s room settles when its work is over; settled ones are left out unless `settled` is true.', obj({ settled: B }), { reads: true }),
    passing('kinetic_room_read', 'room_read', 'Messages in a room after a message number (`since`), the newest 8 shown, one line each (texts cut at 200 characters): who said what, its kind, what it answers and, for approvals, the decision.',
      obj({ room, since: { ...I, minimum: 0 }, limit: { ...I, minimum: 1, maximum: 1000 } }, ['room']), { reads: true, fmt: roomBrief }),
    {
      spec: {
        name: 'kinetic_post',
        description: 'Say something in a room of the hub, as the lead. Mention @LOGIN (a person), @operators, @maintainers or @agent:TASK (the agent working on TASK) in the text or in `mentions` to reach them: an agent outside its own thread hears only what mentions it. `reply_to` is the message answered; an `answer` needs one. To ask a person for a decision, kinetic_ask, not a message.',
        parameters: obj({ room, text: S, kind: { type: 'string', enum: ['message', 'question', 'answer', 'note', 'decision'], description: 'decision (Kinetic 1.11): what was settled, kept for you and shown to people; a line DECISION: ... in a message records one too' }, mentions: { type: 'array', items: S }, reply_to: I, choice: { type: 'string', description: 'With an answer to a question that has options: the label of the one you pick' } }, ['room', 'text']),
      },
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ room: S, text: S, kind: S, mentions: { type: 'array' }, reply_to: I, choice: S }, ['room', 'text']));
        if (Array.isArray(a.mentions)) a.mentions = a.mentions.map((m) => String(m).replace(/^@/, ''));
        return shown(args, await hub.call('room_post', a, signal));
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
        return shown(args, await hub.call('room_post', { room: where, text: a.text, kind: 'approval.reply', reply_to: a.request, decision: a.decision }, signal));
      },
    },
    passing('kinetic_room_create', 'room_create', 'Make a room, #name. A public one is readable by anyone, on the board and the site; a private one by operators and the lead.', obj({ room: S, public: B }, ['room'])),
    passing('kinetic_mute', 'mute', 'Refuse room messages from a login (and its agents) or a token: for spam or abuse.', obj({ who: S }, ['who'])),
    passing('kinetic_unmute', 'unmute', 'Lift a mute.', obj({ who: S }, ['who'])),
    {
      spec: { name: 'kinetic_token_create', description: 'Make an operator token, or a lead token (`scope` "lead": it fills the lead role, @lead), by name. The token is in the answer, once: give it only to whom it is for, and never in a room.', parameters: obj({ name: S, scope: { type: 'string', enum: ['operator', 'lead'] } }, ['name']) },
      run: async (args, _ctx, signal) => {
        const a = picked(args, obj({ name: S, scope: S }, ['name']));
        if (a.scope !== undefined && a.scope !== 'operator' && a.scope !== 'lead') throw new Error('scope is operator or lead');
        // On the wire the lead's scope is "brain": Kinetic 1.2 reads it as lead, and a hub before 1.2 would make an
        // operator's token of a scope it does not know.
        // The token is said whole: it is shown once.
        return json(await hub.call('token_create', a.scope === 'lead' ? { ...a, scope: 'brain' } : a, signal));
      },
    },
    passing('kinetic_token_revoke', 'token_revoke', 'Revoke a token by name: whoever holds it is shut out at once. Not to be taken back; the lead\'s own token is not to be revoked.', obj({ name: S }, ['name'])),
  ];

  // Every tool takes `full`, which stays here: the brief or the hub's whole answer.
  for (const t of tools) {
    const p = t.spec.parameters, props = isRow(p.properties) ? p.properties : {};
    if (!('full' in props)) t.spec = { ...t.spec, parameters: { ...p, properties: { ...props, full: FULL } } };
  }

  const at = origin();
  // Said in every request, with prompt.md, within the body's 2000 characters (a name of up to 64; kinetic_status gives a longer one).
  // Nothing in it changes from one request to the next, so that the provider's cache holds it.
  const prompt = at === null ? '' : `The hub is ${at.length <= 64 ? at : 'the one kinetic_status names'}. Its events wake you only for what needs your judgement, gathered into one message; the rest is set down quietly (kinetic_events reads it).`;
  // Whether the lead's model answers, from the body's journal (health.ts), told to the hub for the people waiting on it.
  const sensors = [() => bus.start(), ...(o.journal ? [watchJournal(o.journal, (h) => bus.health({ state: h.state, ...h.reason ? { reason: h.reason } : {}, ...h.retry_at ? { retry_at: h.retry_at } : {}, since: h.since }), o.healthEveryMs === undefined ? {} : { everyMs: o.healthEveryMs })] : [])];
  return { tools, sensors, prompt, bus, hub };
}

export default (env: { core: Core; journal?: string }) => {
  const k = kinetic({ core: env.core, ...(env.journal ? { journal: env.journal } : {}) });
  return { tools: k.tools, sensors: k.sensors, prompt: k.prompt };
};
