// Offline branch-cleanup planning over normalized inventory files. This module reads local JSON only:
// no network, no git, no credentials, and it starts no subprocess itself (bin/ wraps it in one
// `exec bun`). It writes nothing but stdout and stderr. It lists candidates; it never authorizes,
// deletes or prints commands.
import {createHash} from 'node:crypto';
import {closeSync,constants,fstatSync,openSync,readSync} from 'node:fs';

const fileLimit = 8 * 1024 * 1024, rowLimit = 20000;
const codes = new Set(['USAGE','READ','MALFORMED','INCOMPLETE','AMBIGUOUS','SCOPE','STALE']);
const reasons = new WeakMap();
function fail(code) {
  const error = Error(code);
  reasons.set(error,codes.has(code) ? code : 'MALFORMED');
  throw error;
}
const check = (ok,code='MALFORMED') => { if (!ok) fail(code); };
const isObject = v => v !== null && typeof v === 'object' && !Array.isArray(v);
function keys(value,required,optional=[]) {
  check(isObject(value));
  const have = Object.keys(value);
  check(required.every(k => have.includes(k)) && have.every(k => required.includes(k) || optional.includes(k)));
  return value;
}
const sha = v => (check(typeof v === 'string' && /^[0-9a-f]{40}$/.test(v) && v !== '0'.repeat(40)),v);
const utc = v => (check(typeof v === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(v) &&
  !Number.isNaN(Date.parse(v)) && new Date(v).toISOString() === v.slice(0,-1)+'.000Z'),v);
const id = v => (check(Number.isSafeInteger(v) && v > 0),v);
const bool = v => (check(typeof v === 'boolean'),v);
const repoName = v => (check(typeof v === 'string' && /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(v) &&
  !/\/\.{1,2}$/.test(v)),v.toLowerCase());
// Conservative subset of git's ref-name rules; anything else is refused rather than guessed at.
const branch = v => (check(typeof v === 'string' && /^[A-Za-z0-9_][A-Za-z0-9_./-]{0,199}$/.test(v) &&
  !/\.\.|\/\.|\/\/|[./]$|\.lock(\/|$)|@\{/.test(v)),v);
function list(value,each,max=rowLimit) {
  check(Array.isArray(value) && value.length <= max);
  return value.map(each);
}
function unique(values,code='AMBIGUOUS') {
  check(new Set(values).size === values.length,code);
  return values;
}

export const SECTIONS = ['branches','pulls','pullRefs','protection','deployments','holds','draftAncestry'];

export function parseInventory(raw) {
  const inv = keys(raw,['format','capturedAt','repository','attestation','branches','pulls','pullRefs',
    'deploymentBranches','holds']);
  check(inv.format === 'teneral-branch-inventory-v1');
  utc(inv.capturedAt);
  const repo = keys(inv.repository,['fullName','id','defaultBranch']);
  const out = {capturedAt:inv.capturedAt,repository:repoName(repo.fullName),repositoryId:id(repo.id),
    defaultBranch:branch(repo.defaultBranch)};
  const att = keys(inv.attestation,['complete',...SECTIONS]);
  // Every section must be attested complete with a literal true; nothing is assumed.
  check(att.complete === true && SECTIONS.every(s => att[s] === true),'INCOMPLETE');
  out.branches = list(inv.branches,b => {
    keys(b,['name','sha','protected','draftAncestry']);
    check(['clear','dependent','unverified'].includes(b.draftAncestry));
    return {name:branch(b.name),sha:sha(b.sha),protected:bool(b.protected),draftAncestry:b.draftAncestry};
  });
  unique(out.branches.map(b => b.name));
  check(out.branches.some(b => b.name === out.defaultBranch),'INCOMPLETE');
  out.pulls = list(inv.pulls,p => {
    keys(p,['number','state','draft','headRef','headSha','headRepoId','baseRef','mergedAt','mergeCommit']);
    check(['open','closed','merged'].includes(p.state));
    check(p.headRepoId === null || Number.isSafeInteger(p.headRepoId) && p.headRepoId > 0);
    // A merge after the capture time cannot be in a snapshot taken at that time.
    if (p.state === 'merged') { check(utc(p.mergedAt) <= inv.capturedAt); sha(p.mergeCommit); check(p.draft === false); }
    else check(p.mergedAt === null && p.mergeCommit === null);
    return {number:id(p.number),state:p.state,draft:bool(p.draft),headRef:branch(p.headRef),headSha:sha(p.headSha),
      headRepoId:p.headRepoId,baseRef:branch(p.baseRef)};
  });
  unique(out.pulls.map(p => p.number));
  out.pullRefs = list(inv.pullRefs,r => (keys(r,['number','sha']),{number:id(r.number),sha:sha(r.sha)}));
  unique(out.pullRefs.map(r => r.number));
  // A refs/pull/N/head with no PR record means the pull listing is not the whole story.
  const numbers = new Set(out.pulls.map(p => p.number));
  check(out.pullRefs.every(r => numbers.has(r.number)),'INCOMPLETE');
  out.deploymentBranches = unique(list(inv.deploymentBranches,branch));
  out.holds = unique(list(inv.holds,branch));
  return out;
}

export function parseScope(raw) {
  const s = keys(raw,['format','repository','repositoryId','reviewedBy','reviewedAt','allowedBases','branches']);
  check(s.format === 'teneral-branch-scope-v1');
  check(typeof s.reviewedBy === 'string' && s.reviewedBy.trim().length > 0 && s.reviewedBy.length <= 200,'SCOPE');
  utc(s.reviewedAt);
  const out = {repository:repoName(s.repository),repositoryId:id(s.repositoryId),
    allowedBases:unique(list(s.allowedBases,branch,100),'SCOPE'),branches:unique(list(s.branches,branch,5000),'SCOPE')};
  check(out.allowedBases.length > 0 && out.branches.length > 0,'SCOPE');
  check(!out.branches.some(b => out.allowedBases.includes(b)),'SCOPE');
  return out;
}

function sameRepo(scope,inv) {
  check(scope.repository === inv.repository && scope.repositoryId === inv.repositoryId,'SCOPE');
}

// Returns {candidates:[[branch,sha,pr]], excluded:[[branch,reason]]} over the scope's branches only.
export function plan(scope,inv) {
  sameRepo(scope,inv);
  const byName = new Map(inv.branches.map(b => [b.name,b]));
  const refs = new Map(inv.pullRefs.map(r => [r.number,r.sha]));
  const candidates = [], excluded = [];
  for (const name of [...scope.branches].sort()) {
    const reason = why(name);
    if (typeof reason === 'string') excluded.push([name,reason]);
    else candidates.push(reason);
  }
  return {candidates,excluded};

  function why(name) {
    const b = byName.get(name);
    if (!b) return 'absent';
    if (name === inv.defaultBranch) return 'default';
    if (b.protected) return 'protected';
    if (inv.deploymentBranches.includes(name)) return 'deployment';
    if (inv.holds.includes(name)) return 'held';
    if (b.draftAncestry !== 'clear') return `draft-ancestry-${b.draftAncestry}`;
    if (inv.pulls.some(p => p.state === 'open' && p.baseRef === name)) return 'open-base';
    const named = inv.pulls.filter(p => p.headRef === name);
    if (named.some(p => p.headRepoId !== inv.repositoryId)) return 'fork-or-reused-name';
    if (named.some(p => p.state === 'open')) return 'open-head';
    if (named.length === 0) return 'no-pr';
    if (named.length > 1) return 'reused-name';
    const p = named[0];
    if (p.state !== 'merged') return 'not-merged';
    if (!scope.allowedBases.includes(p.baseRef)) return 'base-not-allowed';
    if (!byName.has(p.baseRef)) return 'base-missing';
    if (p.headSha !== b.sha) return 'sha-changed';
    if (!refs.has(p.number)) return 'pull-ref-missing';
    if (refs.get(p.number) !== b.sha) return 'pull-ref-mismatch';
    return [name,b.sha,p.number];
  }
}

function digest(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}
// Refuse by size before reading: fstat on the opened descriptor, then read at most limit+1 bytes.
function readJson(path) {
  check(typeof path === 'string' && path.length > 0 && !path.startsWith('-'),'USAGE');
  let fd, bytes;
  try {
    fd = openSync(path,constants.O_RDONLY | (constants.O_NONBLOCK ?? 0));
  } catch { fail('READ'); }
  try {
    let stat;
    try { stat = fstatSync(fd); } catch { fail('READ'); }
    check(stat.isFile() && stat.size <= fileLimit,'READ');
    const buffer = Buffer.alloc(stat.size + 1);
    let total = 0;
    try {
      for (let n; total < buffer.length && (n = readSync(fd,buffer,total,buffer.length - total,null)) > 0;) total += n;
    } catch { fail('READ'); }
    // Grew since fstat: refuse rather than read on.
    check(total === stat.size,'READ');
    bytes = buffer.subarray(0,total);
  } finally {
    try { closeSync(fd); } catch {}
  }
  let value;
  try { value = JSON.parse(bytes.toString('utf8')); } catch { fail('MALFORMED'); }
  return {value,sha256:digest(bytes)};
}

const REASONS = new Set(['absent','default','protected','deployment','held','draft-ancestry-dependent',
  'draft-ancestry-unverified','open-base','fork-or-reused-name','open-head','no-pr','reused-name','not-merged',
  'base-not-allowed','base-missing','sha-changed','pull-ref-missing','pull-ref-mismatch']);
const hex64 = v => (check(typeof v === 'string' && /^[0-9a-f]{64}$/.test(v)),v);

export function parsePlan(raw) {
  const p = keys(raw,['format','authorization','repository','repositoryId','capturedAt','inventorySha256',
    'scopeSha256','candidates','excluded']);
  check(p.format === 'teneral-branch-plan-v1' && p.authorization === 'none');
  const candidates = list(p.candidates,t => {
    check(Array.isArray(t) && t.length === 3);
    return [branch(t[0]),sha(t[1]),id(t[2])];
  });
  const excluded = list(p.excluded,t => {
    check(Array.isArray(t) && t.length === 2 && REASONS.has(t[1]));
    return [branch(t[0]),t[1]];
  });
  // A branch is either a candidate or excluded, once; a PR backs at most one candidate.
  unique([...candidates,...excluded].map(t => t[0])); unique(candidates.map(t => t[2]));
  return {repository:repoName(p.repository),repositoryId:id(p.repositoryId),capturedAt:utc(p.capturedAt),
    inventorySha256:hex64(p.inventorySha256),scopeSha256:hex64(p.scopeSha256),candidates,excluded};
}

export function planFiles(scopePath,inventoryPath) {
  const s = readJson(scopePath), i = readJson(inventoryPath);
  const scope = parseScope(s.value), inv = parseInventory(i.value);
  return {format:'teneral-branch-plan-v1',authorization:'none',repository:inv.repository,
    repositoryId:inv.repositoryId,capturedAt:inv.capturedAt,inventorySha256:i.sha256,scopeSha256:s.sha256,
    ...plan(scope,inv)};
}

// Shared by drift and verify: load the plan under the byte-identical reviewed scope, and split its
// tuples by whether each is still the identical candidate (same SHA, same PR) in `inv`.
function load(scopePath,planPath) {
  const s = readJson(scopePath), proposed = parsePlan(readJson(planPath).value), scope = parseScope(s.value);
  check(proposed.scopeSha256 === s.sha256,'SCOPE');
  check(proposed.repository === scope.repository && proposed.repositoryId === scope.repositoryId,'SCOPE');
  // Every tuple must lie inside the reviewed scope, whatever the snapshot says.
  check([...proposed.candidates,...proposed.excluded].every(t => scope.branches.includes(t[0])),'SCOPE');
  return {scope,proposed};
}
function recheck(scope,proposed,inv) {
  const now = plan(scope,inv);
  const current = new Map(now.candidates.map(t => [t[0],t]));
  const why = new Map(now.excluded);
  const unchanged = [], drifted = [];
  for (const t of proposed.candidates) {
    const c = current.get(t[0]);
    if (c && c[1] === t[1] && c[2] === t[2]) unchanged.push(t);
    else drifted.push([...t,c ? (c[1] !== t[1] ? 'sha-changed' : 'pr-changed') : why.get(t[0])]);
  }
  return {now,unchanged,drifted};
}

// Each proposed tuple must still be an identical candidate in a newer snapshot under the same scope.
export function driftFiles(scopePath,planPath,freshPath) {
  const {scope,proposed} = load(scopePath,planPath);
  const fresh = parseInventory(readJson(freshPath).value);
  sameRepo(scope,fresh);
  check(fresh.capturedAt > proposed.capturedAt,'STALE');
  const {unchanged,drifted} = recheck(scope,proposed,fresh);
  return {format:'teneral-branch-drift-v1',authorization:'none',ok:drifted.length === 0,
    capturedAt:fresh.capturedAt,unchanged,drifted};
}

// After cleanup. BEFORE (the snapshot the cleanup acted on) must still make every tuple the identical
// candidate, exactly as drift does. Then: exactly the planned branches are gone, every other branch
// survives, no branch appeared, and every refs/pull/N/head of BEFORE survives at the same SHA.
export function verifyFiles(scopePath,planPath,beforePath,afterPath) {
  const {scope,proposed} = load(scopePath,planPath);
  const b = readJson(beforePath);
  const before = parseInventory(b.value), after = parseInventory(readJson(afterPath).value);
  sameRepo(scope,before); sameRepo(scope,after);
  // BEFORE may share the plan's time only if it is the very file the plan was made from.
  check(before.capturedAt > proposed.capturedAt ||
    before.capturedAt === proposed.capturedAt && b.sha256 === proposed.inventorySha256,'STALE');
  check(after.capturedAt > before.capturedAt,'STALE');
  const {now,drifted} = recheck(scope,proposed,before);
  // The plan's own inventory must reproduce the plan exactly, or the plan was edited.
  if (b.sha256 === proposed.inventorySha256)
    check(JSON.stringify(now) === JSON.stringify({candidates:proposed.candidates,excluded:proposed.excluded}));
  const beforeBranches = new Map(before.branches.map(x => [x.name,x.sha]));
  const afterBranches = new Map(after.branches.map(x => [x.name,x.sha]));
  const planned = new Set(proposed.candidates.map(t => t[0]));
  const problems = [];
  for (const name of planned) if (afterBranches.has(name)) problems.push([name,'still-present']);
  for (const [name] of beforeBranches)
    if (!planned.has(name) && !afterBranches.has(name)) problems.push([name,'missing-survivor']);
  for (const [name] of afterBranches) if (!beforeBranches.has(name)) problems.push([name,'unexpected-branch']);
  const afterRefs = new Map(after.pullRefs.map(r => [r.number,r.sha]));
  const pullRefs = [];
  for (const r of before.pullRefs) {
    if (!afterRefs.has(r.number)) pullRefs.push([r.number,'missing']);
    else if (afterRefs.get(r.number) !== r.sha) pullRefs.push([r.number,'changed']);
  }
  const moved = [...afterBranches].filter(([n,h]) => beforeBranches.has(n) && beforeBranches.get(n) !== h).map(([n]) => n);
  return {format:'teneral-branch-verify-v1',authorization:'none',
    ok:drifted.length === 0 && problems.length === 0 && pullRefs.length === 0,
    removed:[...planned].filter(n => !afterBranches.has(n)).sort(),drifted,problems,pullRefs,moved:moved.sort()};
}

const USAGE = 'Usage: teneral-github-branch-plan plan SCOPE INVENTORY | drift SCOPE PLAN FRESH | verify SCOPE PLAN BEFORE AFTER';
const arity = {plan:2,drift:3,verify:4};

export function main(argv) {
  const [mode,...rest] = argv;
  check(Object.hasOwn(arity,mode) && rest.length === arity[mode],'USAGE');
  if (mode === 'plan') return {result:planFiles(...rest),exit:0};
  const r = mode === 'drift' ? driftFiles(...rest) : verifyFiles(...rest);
  return {result:r,exit:r.ok ? 0 : 1};
}

if (import.meta.main) {
  try {
    const {result,exit} = main(process.argv.slice(2));
    process.stdout.write(JSON.stringify(result)+'\n');
    process.exitCode = exit;
  } catch (error) {
    const code = reasons.get(error) ?? 'MALFORMED';
    // Only the fixed code reaches stderr: never input text or exception messages.
    console.error(`branch-plan failed [${code}]; no plan produced.${code === 'USAGE' ? ' '+USAGE : ''}`);
    process.exitCode = 2;
  }
}
