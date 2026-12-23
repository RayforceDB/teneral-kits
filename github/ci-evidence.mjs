// Project inside gh: even the body's bash journal should never receive annotation
// messages, titles, paths or raw_details. Never follow URLs supplied by a response.
const runFields = `{id,run_attempt,status,conclusion,head_sha,updated_at,
  repository:.repository.full_name,head_repository:.head_repository.full_name,
  baseId:.repository.id,headId:.head_repository.id,
  pull_requests:(.pull_requests | if type=="array" then map({number,sha:.head.sha,baseId:.base.repo.id,headId:.head.repo.id}) else null end)}`;
const jobFields = `{total_count,jobs:(.jobs | if type=="array" then map(
  if has("runner_name") and has("runner_id") then
    {id,name,run_id,run_attempt,head_sha,status,conclusion,runner_id,runner_name,check_run_url,
     stepCount:(.steps | if type=="array" and all(.[];type=="object") then length else null end)}
  else null end) else null end)}`;
const checkFields = `{id,head_sha,conclusion,count:.output.annotations_count}`;
const annotationFields = `if type=="array" then map(if (.message|type)!="string" or (.message|length)==0 then null
  elif (.message|test("^The job was not acquired by (a )?runner( of type (hosted|self-hosted))?( even after multiple attempts)?[.]?$";"i")) then "unacquired"
  elif (.message|test("^The (operation|job) was cancel(l)?ed[.]?$";"i")) then "cancelled"
  else "other" end) else null end`;

const positive = n => Number.isSafeInteger(n) && n > 0;
const validName = s => typeof s === 'string' && s.trim() && s.length <= 160 && !/[\x00-\x1f\x7f]/.test(s);
// Brand by identity, not by a message, code or prototype supplied by a reader.
const reasons = new WeakMap();
function failure(reason = 'incomplete-or-inconsistent-evidence') {
  const error = new Error(reason);
  reasons.set(error, reason);
  return error;
}
export function evidenceReason(error) {
  return reasons.get(error);
}
function requireCapacity(ok) {
  if (!ok) throw failure('evidence-budget-exceeded');
}
function requireData(ok) {
  if (!ok) throw failure();
}
function githubTimestamp(value) {
  return typeof value === 'string' && /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/.test(value) &&
    Number.isFinite(Date.parse(value)) && new Date(value).toISOString() === value.slice(0,-1) + '.000Z';
}
function completed(row) {
  return row.status === 'completed' && ['success','failure','cancelled','timed_out','skipped',
    'neutral','action_required','stale','startup_failure'].includes(row.conclusion);
}

// A short page isn't proof of completeness. Require exact agreement with
// total_count (jobs) or the check's annotations_count, including on the last page.
async function pages(get, path, jobs, limit) {
  const size = jobs ? 25 : 100;
  const rows = [];
  let count;
  for (let page = 1; ; page++) {
    const data = await get(`${path}?per_page=${size}&page=${page}`, jobs ? jobFields : annotationFields);
    const batch = jobs ? data.jobs : data;
    if (page === 1) count = jobs ? data.total_count : limit;
    requireData(positive(count) && (!jobs || data.total_count === count));
    requireCapacity(count <= limit);
    requireData(Array.isArray(batch) && batch.length === Math.min(size, count - rows.length));
    rows.push(...batch);
    if (rows.length === count) return rows;
  }
}

async function cancellation(get, root, job, seen) {
  const id = Number(job.check_run_url.split('/').at(-1));
  const path = `check-runs/${id}`;
  requireData(positive(id) && !seen.has(id) &&
    job.check_run_url.toLowerCase() === `https://api.github.com/${root}/${path}`.toLowerCase());
  seen.add(id);
  const check = await get(path, checkFields);
  requireData(check.id === id && check.head_sha === job.head_sha && check.conclusion === 'cancelled' &&
    Number.isSafeInteger(check.count) && check.count >= 0);
  requireCapacity(check.count <= 500);
  const kinds = check.count ? await pages(get, `${path}/annotations`, false, check.count) : [];
  return {checkRunId:id,kinds};
}

// Only collapse ordered classifications after the two observations agree.
export function summarizeCI({ci}) {
  for (const attempt of ci.attempts) {
    for (const job of attempt.jobs) {
      if (!job.annotations) continue;
      const counts = {unacquired:0, cancelled:0, other:0};
      for (const kind of job.annotations.kinds) {
        requireData(typeof kind === 'string' && Object.hasOwn(counts, kind));
        counts[kind]++;
      }
      job.annotations = {checkRunId:job.annotations.checkRunId,...counts};
    }
  }
  return ci;
}

export async function ciEvidence(base, headRepo, runId, read) {
  try {
    return await collect(base, headRepo, runId, read);
  } catch (error) {
    // Discard transport errors and malformed-response exceptions, including causes.
    if (evidenceReason(error)) throw error;
    throw failure();
  }
}

async function collect({repo,pr,reviewedSha}, headRepo, runId, read) {
  const root = `repos/${repo}`;
  let budget = 98; // Two passes plus two bracketing GraphQL reads: 198 calls.
  const get = (path, fields) => {
    requireCapacity(--budget >= 0);
    return read(['api','--hostname','github.com','--method','GET',`${root}/${path}`,'--jq',fields]);
  };
  const path = `actions/runs/${runId}`;
  const run = await get(path, runFields);
  const {baseId,headId} = run;
  requireData(positive(baseId) && positive(headId));
  function verify(run, attempt) {
    requireData(run.id === runId && run.repository.toLowerCase() === repo.toLowerCase() &&
      run.head_repository.toLowerCase() === headRepo.toLowerCase() && run.head_sha === reviewedSha &&
      run.baseId === baseId && run.headId === headId && completed(run) &&
      run.run_attempt === attempt && githubTimestamp(run.updated_at) && Array.isArray(run.pull_requests));
    if (!run.pull_requests.length) throw failure('missing-run-pr-association');
    requireData(run.pull_requests.length === 1 &&
      run.pull_requests[0].number === pr && run.pull_requests[0].sha === reviewedSha &&
      run.pull_requests[0].baseId === baseId && run.pull_requests[0].headId === headId);
  }
  requireData(positive(run.run_attempt));
  requireCapacity(run.run_attempt <= 10);
  verify(run, run.run_attempt);

  const initial = JSON.stringify(run);
  const checks = new Set();
  const ids = new Set();
  const attempts = [];
  for (let attempt = 1; attempt <= run.run_attempt; attempt++) {
    const attemptPath = `${path}/attempts/${attempt}`;
    const info = attempt === run.run_attempt ? run : await get(attemptPath, runFields);
    if (attempt !== run.run_attempt) verify(info, attempt);
    const rows = await pages(get, `${attemptPath}/jobs`, true, 100 - ids.size);
    const jobs = [];
    for (const j of rows) {
      requireData(positive(j.id) && !ids.has(j.id) && j.run_id === runId && j.run_attempt === attempt &&
        j.head_sha === reviewedSha && validName(j.name) && completed(j) &&
        (j.runner_id === null || j.runner_id === 0 || positive(j.runner_id)) &&
        (j.runner_name === null || j.runner_name === '' || validName(j.runner_name)) &&
        Number.isSafeInteger(j.stepCount) && j.stepCount >= 0);
      ids.add(j.id);
      const job = {id:j.id,name:j.name,conclusion:j.conclusion,runnerId:j.runner_id,
        runnerName:j.runner_name,stepCount:j.stepCount};
      if (j.conclusion === 'cancelled') job.annotations = await cancellation(get, root, j, checks);
      jobs.push(job);
    }
    attempts.push({attempt,conclusion:info.conclusion,updatedAt:info.updated_at,jobs});
  }
  requireData(initial === JSON.stringify(await get(path, runFields)));
  return {baseId,headId,ci:{runId, attempt:run.run_attempt, conclusion:run.conclusion, updatedAt:run.updated_at, attempts}};
}
