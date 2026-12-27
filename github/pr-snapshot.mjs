import {evidenceReason, ciEvidence, summarizeCI} from './ci-evidence.mjs';

// Fixed GraphQL query, not a mutation. Inspect the rollup on the commit whose oid we verify.
const query = `query Snapshot($owner:String!,$repo:String!,$pr:Int!) {
  repository(owner:$owner,name:$repo) { pullRequest(number:$pr) {
    headRefOid state isDraft mergeable mergeStateStatus reviewDecision
    commits(last:1) { nodes { commit { oid statusCheckRollup { contexts(first:100) {
      pageInfo { hasNextPage } nodes { __typename ... on CheckRun { name status conclusion }
        ... on StatusContext { context state } }
    } } } } }
  } }
}`;
const evidenceQuery = query.replace('pullRequest(number:$pr) {', `nameWithOwner pullRequest(number:$pr) {
    number headRepository { nameWithOwner } baseRef { target { oid } } mergeQueueEntry { position }`);
const commitFields = `oid tree { oid } parents(first:10) { totalCount pageInfo { hasNextPage } nodes { oid } }`;
function integrationQuery(withCI) {
  const ids = withCI ? 'databaseId' : '';
  return query.replace('pullRequest(number:$pr) {', `nameWithOwner ${ids} pullRequest(number:$pr) {
    number headRepository { nameWithOwner ${ids} }
    baseRefName baseRefOid baseRef { target { oid } }
    timelineItems(last:10,itemTypes:[ADDED_TO_MERGE_QUEUE_EVENT,REMOVED_FROM_MERGE_QUEUE_EVENT]) {
      pageInfo { hasPreviousPage } nodes { __typename ... on AddedToMergeQueueEvent { id createdAt }
        ... on RemovedFromMergeQueueEvent { id createdAt reason } }
    }
    mergeCommit { ${commitFields} }
    closingIssuesReferences(first:20) {
      totalCount pageInfo { hasNextPage } nodes { repository { nameWithOwner } number state stateReason }
    }
    potentialMergeCommit { ${commitFields} }
    mergeQueueEntry { id position state baseCommit { oid } headCommit { ${commitFields} } }`);
}
function oid(value) {
  if (typeof value !== 'string' || !/^[a-f0-9]{40}$/.test(value)) throw Error();
  return value;
}
function label(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 255 || /[\x00-\x1f\x7f]/.test(value)) throw Error();
  return value;
}
function commitEvidence(commit) {
  if (commit === null) return null;
  const {nodes,totalCount,pageInfo} = commit.parents;
  if (!Array.isArray(nodes) || nodes.length > 10 || totalCount !== nodes.length || pageInfo.hasNextPage !== false) throw Error();
  return {oid:oid(commit.oid),treeOid:oid(commit.tree.oid),parents:nodes.map(parent => oid(parent.oid))};
}
// Timeline entries are PR-wide. They do not prove which head or group ran.
function queueHistory(timeline, queued) {
  const events = [];
  const nodes = timeline?.nodes;
  let complete = timeline?.pageInfo?.hasPreviousPage === false && Array.isArray(nodes);
  let active = false;
  const seen = new Set();
  if (Array.isArray(nodes) && nodes.length <= 10) {
    for (const node of nodes) {
      const kind = node?.__typename;
      const removed = kind === 'RemovedFromMergeQueueEvent';
      if ((!removed && kind !== 'AddedToMergeQueueEvent') || typeof node.id !== 'string' ||
          !node.id || node.id.length > 255 || seen.has(node.id) || typeof node.createdAt !== 'string' ||
          !/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(node.createdAt) || !Number.isFinite(Date.parse(node.createdAt))) {
        complete = false;
        continue;
      }
      if (active !== removed || events.at(-1)?.createdAt > node.createdAt) complete = false;
      active = !removed;
      seen.add(node.id);
      const event = {__typename:kind,id:node.id,createdAt:node.createdAt};
      if (removed) {
        event.reason = typeof node.reason === 'string' && /^[a-z_]{1,64}$/.test(node.reason) ? node.reason : null;
        if (!event.reason) complete = false;
      }
      events.push(event);
    }
  } else complete = false;
  if (active !== queued) complete = false;
  const retryReview = events.some(e => e.reason === 'failed_checks') ? 'failed-checks' :
    !complete ? 'incomplete' : events.length ? 'inspect-attempts' : 'no-history';
  return {events,complete,retryReview};
}
// References are visible links, not proof this PR caused any closure.
function closingIssues({nodes,totalCount,pageInfo}) {
  if (!Array.isArray(nodes) || nodes.length > 20 || !Number.isSafeInteger(totalCount) ||
      totalCount < nodes.length || pageInfo.hasNextPage !== (totalCount > nodes.length)) throw Error();
  const seen = new Set();
  const issues = nodes.map(({repository,number,state,stateReason}) => {
    const repo = label(repository.nameWithOwner);
    const key = `${repo.toLowerCase()}#${number}`;
    if (!/^[a-z0-9-]+\/[a-z0-9_.-]+$/i.test(repo) || !Number.isSafeInteger(number) || number < 1 ||
        seen.has(key) || !['OPEN','CLOSED'].includes(state) ||
        (stateReason !== null && !/^[A-Z_]+$/.test(label(stateReason)))) throw Error();
    seen.add(key);
    return {repo,number,state,stateReason};
  });
  return {issues,totalCount,complete:!pageInfo.hasNextPage};
}
function integrationFields(p, liveBaseOid, reviewedSha) {
  const baseRefOid = oid(p.baseRefOid);
  const potentialMergeCommit = commitEvidence(p.potentialMergeCommit);
  const parents = potentialMergeCommit?.parents;
  // Metadata may lag a base push even when GitHub has rebuilt the test merge.
  const baseMetadata = !liveBaseOid ? 'unavailable' : baseRefOid === liveBaseOid ? 'match' : 'stale';
  const potentialMergeParents = !liveBaseOid || !parents ? 'unavailable' :
    parents.length === 2 && parents[0] === liveBaseOid && parents[1] === reviewedSha ? 'match' : 'mismatch';
  // Queue commits may incorporate earlier entries. Report, never infer ancestry.
  const q = p.mergeQueueEntry;
  if (q !== null && !/^[A-Z][A-Z_]*$/.test(label(q.state))) throw Error();
  const mergeQueueEntry = q === null ? null : {
    id:label(q.id), position:q.position, state:q.state,
    baseCommitOid:q.baseCommit === null ? null : oid(q.baseCommit.oid), headCommit:commitEvidence(q.headCommit)
  };
  return {baseRefName:label(p.baseRefName),baseRefOid,liveBaseOid,baseMetadata,potentialMergeCommit,potentialMergeParents,mergeQueueEntry,
    mergeCommit:commitEvidence(p.mergeCommit),closingIssues:closingIssues(p.closingIssuesReferences),
    queueHistory:queueHistory(p.timelineItems,q !== null)};
}
function evidenceFields(repository, base, integration, withCI) {
  const p = repository.pullRequest;
  const baseSha = integration && !withCI && (p.baseRef === null || p.baseRef.target === null) ? null : oid(p.baseRef.target.oid);
  const queuePosition = p.mergeQueueEntry === null ? null : p.mergeQueueEntry.position;
  if (repository.nameWithOwner.toLowerCase() !== base.repo.toLowerCase() || p.number !== base.pr ||
      !(p.mergeQueueEntry === null || (Number.isSafeInteger(queuePosition) && queuePosition >= 0)) ||
      !Array.isArray(p.commits.nodes) || p.commits.nodes.length !== 1 || typeof p.isDraft !== 'boolean' ||
      ![p.state,p.mergeable,p.mergeStateStatus].every(v => typeof v === 'string' && v) ||
      !(p.reviewDecision === null || typeof p.reviewDecision === 'string')) throw Error();
  if (withCI || p.headRepository !== null) label(p.headRepository.nameWithOwner);
  if (integration) return {baseSha,queuePosition,integration:integrationFields(p,baseSha,base.reviewedSha)};
  return {baseSha,queuePosition};
}
function classify(row) {
  if (row.__typename === 'CheckRun') {
    if (row.status !== 'COMPLETED') return ['IN_PROGRESS','PENDING','QUEUED','REQUESTED','WAITING'].includes(row.status) ? 'pending' : 'unknown';
    return row.conclusion === 'SUCCESS' ? 'passed' : 'not-passed';
  }
  return row.state === 'SUCCESS' ? 'passed' : row.state === 'PENDING' || row.state === 'EXPECTED' ? 'pending' : 'not-passed';
}
export async function inspect(input, read) {
  const {repo, pr, reviewedSha, requiredChecks} = input ?? {};
  if (typeof repo !== 'string' || !/^[A-Za-z0-9][A-Za-z0-9-]*\/[A-Za-z0-9_.-]+$/.test(repo) ||
      !Number.isSafeInteger(pr) || pr < 1 || pr > 2147483647 || typeof reviewedSha !== 'string' || !/^[a-f0-9]{40}$/i.test(reviewedSha) ||
      !Array.isArray(requiredChecks) || !requiredChecks.length || !requiredChecks.every(n => typeof n === 'string' && n.trim() && !/[\x00-\x1f\x7f]/.test(n)) || new Set(requiredChecks).size !== requiredChecks.length)
    throw new Error('Expected owner/repo, positive PR number, full reviewed SHA and unique nonempty required check names');
  const {ciRunId, integrationEvidence = false} = input;
  if (typeof integrationEvidence !== 'boolean') throw new Error('Expected boolean integrationEvidence');
  const withCI = ciRunId !== undefined;
  const extended = withCI || integrationEvidence;
  if (extended && ((withCI && (!Number.isSafeInteger(ciRunId) || ciRunId < 1)) || repo.length > 140 ||
      /\/\.{1,2}$/.test(repo) || requiredChecks.length > 100 || requiredChecks.some(n => n.length > 160)))
    throw new Error('Expected bounded repository and checks, and positive CI run ID if supplied');
  const [owner, name] = repo.split('/');
  const base = { repo, pr, reviewedSha: reviewedSha.toLowerCase() };
  try {
    const operation = integrationEvidence ? integrationQuery(withCI) : withCI ? evidenceQuery : query;
    const fetchPR = () => read(['api','--hostname','github.com','graphql','-f',`query=${operation}`,'-f',`owner=${owner}`,'-f',`repo=${name}`,'-F',`pr=${pr}`]);
    const data = await fetchPR();
    if (data.errors?.length) throw Error();
    const {repository} = data.data;
    const p = repository.pullRequest;
    const snapshot = { ...base, head: oid(p.headRefOid) };
    if (snapshot.head !== base.reviewedSha) return { ...snapshot, status:'changed-head' };
    if (withCI && !integrationEvidence) Object.assign(snapshot, evidenceFields(repository, base, false, true));
    const c = p.commits.nodes[0].commit;
    if (c.oid !== snapshot.head) return {...snapshot, status:'unknown', reason:'rollup commit differs from head'};
    const contexts = c.statusCheckRollup === null ? {nodes:[],pageInfo:{hasNextPage:false}} : c.statusCheckRollup.contexts;
    if (contexts.pageInfo.hasNextPage !== false || !Array.isArray(contexts.nodes) || !contexts.nodes.every(r =>
      r?.__typename === 'CheckRun' ? typeof r.name === 'string' : r?.__typename === 'StatusContext' && typeof r.context === 'string'))
      return {...snapshot,status:'unknown',reason:'incomplete check rollup'};
    const checks = requiredChecks.map(name => {
      const rows = contexts.nodes.filter(r => (r.__typename === 'CheckRun' ? r.name : r.context) === name);
      return { name, result: !rows.length ? 'missing' : rows.length > 1 ? 'ambiguous' : classify(rows[0]) };
    });
    const gates = {state:p.state, draft:p.isDraft, mergeable:p.mergeable, mergeState:p.mergeStateStatus, review:p.reviewDecision};
    const clear = p.state === 'OPEN' && p.isDraft === false && p.mergeable === 'MERGEABLE' && p.mergeStateStatus === 'CLEAN' && [null,'APPROVED'].includes(p.reviewDecision);
    const result = {...snapshot, status:clear && checks.every(x => x.result === 'passed') ? 'clean' : 'not-clean', gates, checks};
    if (!extended) return result;
    if (checks.some(x => ['ambiguous','unknown'].includes(x.result)) || contexts.nodes.some(r =>
      r.__typename === 'CheckRun' ? !r.status || (r.status === 'COMPLETED' && !r.conclusion) : !r.state)) throw Error();
    if (integrationEvidence) Object.assign(result, evidenceFields(repository, base, true, withCI));
    // Bracket optional CI collection with the same two PR observations.
    const before = JSON.stringify(data);
    const evidence = {...result,status:'observed',rollupStatus:result.status};
    if (withCI) {
      const collect = () => ciEvidence(base, p.headRepository.nameWithOwner, ciRunId, read);
      const first = JSON.stringify(await collect());
      const second = await collect();
      if (first !== JSON.stringify(second)) throw Error();
      if (integrationEvidence && (second.baseId !== repository.databaseId || second.headId !== p.headRepository.databaseId)) throw Error();
      evidence.ci = summarizeCI(second);
    }
    if (before !== JSON.stringify(await fetchPR())) throw Error();
    if (JSON.stringify(evidence).length > 16000) return {...base,status:'unknown',reason:'evidence-budget-exceeded'};
    return evidence;
  } catch (error) { return {...base,status:'unknown',reason:evidenceReason(error) ?? 'GitHub read failed or response incomplete'}; }
}
const parameters = { type:'object', additionalProperties:false, required:['repo','pr','reviewedSha','requiredChecks'], properties:{
  integrationEvidence:{type:'boolean'}, ciRunId:{type:'integer', minimum:1}, repo:{type:'string'}, pr:{type:'integer'}, reviewedSha:{type:'string'}, requiredChecks:{type:'array',items:{type:'string'},minItems:1,uniqueItems:true}
}};
export default ({core}) => ({tools:[{spec:{name:'pr_snapshot',description:'Read the current PR head, explicit checks and merge/review gates; optional integrationEvidence for base, test and actual merge, linked issues and queue, ciRunId for attempt evidence. Never grants merge approval.',parameters},run:async args => JSON.stringify(await inspect(args, async argv => {
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    const gh = "gh " + argv.map(quote).join(" ");
    // Never print an unfiltered HTTP error body into the tool journal.
    const command = argv.includes('--jq') ? `result=$(${gh} 2>/dev/null) && printf '%s' "$result"` : gh;
    const out = await core.call("bash", {command});
    if (!out.startsWith("exit 0\n")) throw Error();
    return JSON.parse(out.slice(7));
  }))}]});
