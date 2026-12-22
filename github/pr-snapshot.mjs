import {ciEvidence, summarizeCI} from './ci-evidence.mjs';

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
function evidenceFields(repository, base) {
  const p = repository.pullRequest;
  const baseSha = p.baseRef.target.oid;
  const queuePosition = p.mergeQueueEntry === null ? null : p.mergeQueueEntry.position;
  if (repository.nameWithOwner.toLowerCase() !== base.repo.toLowerCase() || p.number !== base.pr ||
      typeof p.headRepository.nameWithOwner !== 'string' || !p.headRepository.nameWithOwner.trim() ||
      typeof baseSha !== 'string' || !/^[a-f0-9]{40}$/.test(baseSha) ||
      !(p.mergeQueueEntry === null || (Number.isSafeInteger(queuePosition) && queuePosition >= 0)) ||
      p.commits.nodes.length !== 1 || typeof p.isDraft !== 'boolean' ||
      ![p.state,p.mergeable,p.mergeStateStatus].every(v => typeof v === 'string' && v) ||
      !(p.reviewDecision === null || typeof p.reviewDecision === 'string')) throw Error();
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
  const {ciRunId} = input;
  const extended = ciRunId !== undefined;
  if (extended && (!Number.isSafeInteger(ciRunId) || ciRunId < 1 || repo.length > 140 ||
      /\/\.{1,2}$/.test(repo) || requiredChecks.length > 100 || requiredChecks.some(n => n.length > 160)))
    throw new Error('Expected positive CI run ID, repository and bounded checks');
  const [owner, name] = repo.split('/');
  const base = { repo, pr, reviewedSha: reviewedSha.toLowerCase() };
  try {
    const fetchPR = () => read(['api','--hostname','github.com','graphql','-f',`query=${extended ? evidenceQuery : query}`,'-f',`owner=${owner}`,'-f',`repo=${name}`,'-F',`pr=${pr}`]);
    const data = await fetchPR();
    if (data.errors?.length) throw Error();
    const p = data.data.repository.pullRequest;
    if (!/^[a-f0-9]{40}$/.test(p.headRefOid)) throw Error();
    const snapshot = { ...base, head: p.headRefOid };
    if (snapshot.head !== base.reviewedSha) return { ...snapshot, status:'changed-head' };
    if (extended) Object.assign(snapshot, evidenceFields(data.data.repository, base));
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
    // Bracket two independent collections with the PR reads. A rerun, changed
    // pagination, queue movement or different rollup invalidates the whole observation.
    const before = JSON.stringify(data);
    const collect = () => ciEvidence(base, p.headRepository.nameWithOwner, ciRunId, read);
    const first = JSON.stringify(await collect());
    const second = await collect();
    if (first !== JSON.stringify(second) || before !== JSON.stringify(await fetchPR())) throw Error();
    // The rollup can be green alongside a cancelled job.
    const evidence = {...result,status:'observed',rollupStatus:result.status,ci:summarizeCI(second)};
    if (JSON.stringify(evidence).length > 16000) throw Error();
    return evidence;
  } catch { return {...base,status:'unknown',reason:'GitHub read failed or response incomplete'}; }
}
const parameters = { type:'object', additionalProperties:false, required:['repo','pr','reviewedSha','requiredChecks'], properties:{
  ciRunId:{type:'integer', minimum:1}, repo:{type:'string'}, pr:{type:'integer'}, reviewedSha:{type:'string'}, requiredChecks:{type:'array',items:{type:'string'},minItems:1,uniqueItems:true}
}};
export default ({core}) => ({tools:[{spec:{name:'pr_snapshot',description:'Read the current PR head, explicit checks and merge/review gates; optional ciRunId for attempt evidence. Never grants merge approval.',parameters},run:async args => JSON.stringify(await inspect(args, async argv => {
    const quote = value => "'" + value.replaceAll("'", "'\\''") + "'";
    const gh = "gh " + argv.map(quote).join(" ");
    // Never print an unfiltered HTTP error body into the tool journal.
    const command = argv.includes('--jq') ? `result=$(${gh} 2>/dev/null) && printf '%s' "$result"` : gh;
    const out = await core.call("bash", {command});
    if (!out.startsWith("exit 0\n")) throw Error();
    return JSON.parse(out.slice(7));
  }))}]});
