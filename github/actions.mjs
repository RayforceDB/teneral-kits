import {execFileSync} from 'node:child_process';
import {createHash} from 'node:crypto';
import {closeSync, fstatSync, linkSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const limit = 10000, fileLimit = 12 * 1024 * 1024;
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
// Only local labels may reach stderr; never use exception fields or messages.
const codes = new Set(['USAGE','CURSOR_IDENTITY','CURSOR_TIMESTAMP','UNSTABLE_SNAPSHOT',
  'REQUEST','VALIDATION','RECONCILIATION','LOCK_STORAGE','OUTPUT','BUDGET']);
const reasons = new WeakMap();
function fail(code) {
  if (!codes.has(code)) code = 'VALIDATION';
  const error = Error(code);
  reasons.set(error,code);
  throw error;
}
function check(ok,code='VALIDATION') {
  if (!ok) fail(code);
}
function guard(code,fn) {
  try { return fn(); }
  catch (error) {
    if (reasons.has(error)) throw error;
    fail(code);
  }
}
function utc(value,code='VALIDATION') {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) &&
    guard(code,() => new Date(value).toISOString()) === value.slice(0,-1) + '.000Z',code);
  return value;
}
function target(arg) {
  const name = arg;
  check(/^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(name) && !/\/\.{1,2}$/.test(name),'USAGE');
  return {repo:name.toLowerCase()};
}

// Inspect Link but never follow a server-supplied URL. Rebuild every page locally.
function github(path, timeout) {
  const raw = execFileSync(fileURLToPath(new URL('./bin/gh',import.meta.url)),
    ['api','--hostname','github.com','--method','GET','--include',path],
    {encoding:'utf8',timeout,killSignal:'SIGKILL',maxBuffer:16*1024*1024,stdio:['ignore','pipe','ignore']});
  const boundary = /\r?\n\r?\n/.exec(raw);
  check(boundary && /^HTTP\/\S+ 200\b/.test(raw),'REQUEST');
  const headers = raw.slice(0,boundary.index);
  const links = headers.split(/\r?\n/).filter(h => /^link:/i.test(h));
  let next = null;
  for (const header of links) {
    for (const part of header.slice(5).split(/,\s*(?=<)/)) {
      const match = /^\s*<([^>\s]+)>;\s*rel="(next|prev|first|last)"\s*$/.exec(part);
      check(match);
      if (match[2] === 'next') {
        check(!next);
        next = match[1];
      }
    }
  }
  return {rows:guard('VALIDATION',() => JSON.parse(raw.slice(boundary.index+boundary[0].length))),next};
}

function checkNext(link,expected,scope,id) {
  const [path,query] = expected.split('?');
  const numeric = `repositories/${id}` + path.slice(`repos/${scope.repo}`.length);
  const [endpoint,params,...extra] = link.split('?');
  check(extra.length === 0 && params && !/#|^&|&&|&$/.test(params));
  check(endpoint === `https://api.github.com/${path}` || endpoint === `https://api.github.com/${numeric}`);
  // Compare all decoded parameters, including duplicates, independent of order.
  function canonical(value) {
    const parsed = new URLSearchParams(value);
    parsed.sort();
    return parsed.toString();
  }
  check(canonical(params) === canonical(query));
}

function number(n,code='VALIDATION') {
  check(Number.isSafeInteger(n) && n > 0,code);
  return n;
}

const active = new Set(['queued','in_progress','requested','waiting','pending']);
const conclusions = new Set(['action_required','cancelled','failure','neutral','skipped','stale','success','timed_out','startup_failure']);
function project({id,created_at,updated_at,run_attempt,status,conclusion}) {
  check(utc(created_at) <= utc(updated_at));
  check(status === 'completed' ? conclusions.has(conclusion) : active.has(status) && conclusion === null);
  return {id:number(id),created_at,updated_at,run_attempt:number(run_attempt),status,conclusion};
}
const unfinished = runs => runs.filter(r => r.status !== 'completed').map(r => r.id);
const seconds = date => Date.parse(date)/1000;
const stamp = t => utc(new Date(t*1000).toISOString().replace('.000Z','Z'));

function observe(get,scope,previous,from,through) {
  const root = `repos/${scope.repo}`;
  function single(path) {
    const {rows,next} = get(path);
    check(next === null);
    return rows;
  }
  const metadata = single(root);
  const id = number(metadata.id);
  check(metadata.full_name.toLowerCase() === scope.repo && (!previous || previous.id === id),'CURSOR_IDENTITY');
  const path = `${root}/actions/runs`;
  const found = new Map(), layout = [];
  function parse(row) {
    check(row.repository.id === id,'CURSOR_IDENTITY');
    return project(row);
  }
  function add(row) {
    check(!found.has(row.id));
    check(found.size < limit,'BUDGET');
    found.set(row.id,row);
  }
  // Inclusive UTC seconds. Discard a saturated page as a source of results,
  // but require both its sample and its count to agree with the children.
  function window(lo,hi) {
    const left = stamp(lo), right = stamp(hi);
    const query = encodeURIComponent(`${left}..${right}`);
    const request = n => `${path}?created=${query}&per_page=100&page=${n}`;
    let total;
    for (let page=1;;page++) {
      const {rows:{total_count,workflow_runs},next} = get(request(page));
      check(Number.isSafeInteger(total_count) && total_count >= 0);
      if (page === 1) total = total_count;
      check(total === total_count);
      check(total <= limit,'BUDGET');
      const remaining = total - (page-1)*100;
      check(Array.isArray(workflow_runs) && workflow_runs.length === Math.min(100,remaining));
      if (remaining > 100) {
        check(typeof next === 'string');
        checkNext(next,request(page+1),scope,id);
      } else check(next === null);
      const batch = workflow_runs.map(parse);
      for (const row of batch) check(row.created_at >= left && row.created_at <= right);
      layout.push([lo,hi,total,next !== null,batch.map(r => r.id)]);
      if (total > 900) {
        check(lo < hi,'BUDGET');
        const mid = Math.floor((lo+hi)/2);
        const actual = window(lo,mid) + window(mid+1,hi);
        // GitHub can clamp a parent count even when both children also saturate.
        check(total === 2500 ? actual >= total : actual === total,'RECONCILIATION');
        check(new Set(batch.map(r => r.id)).size === batch.length);
        for (const row of batch) check(same(found.get(row.id),row),'RECONCILIATION');
        return actual;
      }
      batch.forEach(add);
      if (remaining <= 100) return total;
    }
  }
  window(seconds(from),seconds(through));
  for (const prior of previous?.runs ?? []) {
    if (prior.created_at < from) {
      if (prior.status === 'completed') continue;
      const row = parse(single(`${path}/${prior.id}`));
      check(row.id === prior.id);
      add(row);
    }
    const row = found.get(prior.id);
    check(row && row.created_at === prior.created_at && row.updated_at >= prior.updated_at &&
      row.run_attempt >= prior.run_attempt &&
      (prior.status !== 'completed' || row.status === 'completed' || row.run_attempt > prior.run_attempt),'RECONCILIATION');
  }
  return {repo:scope.repo,id,runs:[...found.values()],layout};
}

function compare({repo,id,runs},previous) {
  const before = new Map(previous?.runs.map(row => [row.id,row]));
  const added = [], changed = [], attemptJumps = [];
  if (previous) for (const row of runs) {
    const old = before.get(row.id);
    if (!old) added.push(row.id);
    else if (!same(old,row)) {
      changed.push({id:row.id,before:old});
      if (row.run_attempt > old.run_attempt+1)
        attemptJumps.push({id:row.id,from:old.run_attempt,to:row.run_attempt});
    }
  }
  return {repo,id,count:runs.length,runs,new:added,changed,attemptJumps,unfinished:unfinished(runs)};
}

const lowerBound = anchor => stamp(seconds(anchor)-31*86400);
const digest = data => createHash('sha256').update(JSON.stringify(data)).digest('hex');

export function scan(args,previous,start,get) {
  utc(start,'CURSOR_TIMESTAMP');
  const option = args.indexOf('--week');
  let week, monday;
  if (option !== -1) {
    check(args.length === 3 && option < 2,'USAGE');
    week = args[option+1];
    monday = utc(week+'T00:00:00Z','USAGE');
    check(new Date(monday).getUTCDay() === 1 && monday <= start,'USAGE');
    args = [args[option === 0 ? 2 : 0]];
  }
  const kind = week ? 'actions-week' : 'actions';
  const weekEnd = time => stamp(Math.min(seconds(time),seconds(monday)+7*86400-1));
  check(args.length > 0 && args.length <= 8,'USAGE');
  const scopes = args.map(target).sort((a,b) => a.repo.localeCompare(b.repo));
  check(new Set(scopes.map(s => s.repo)).size === scopes.length,'USAGE');
  const baseline = previous === undefined;
  let since = null;
  if (!baseline) {
    check(previous?.kind === kind && previous.week === week &&
      previous.partial === (week ? true : undefined) && previous.version === 1 && Array.isArray(previous.repositories) &&
      previous.repositories.length === scopes.length,'CURSOR_IDENTITY');
    since = utc(previous.start,'CURSOR_TIMESTAMP');
    check(start > since && typeof previous.baseline === 'boolean','CURSOR_TIMESTAMP');
    if (previous.baseline) check(previous.since === null,'CURSOR_TIMESTAMP');
    else check(utc(previous.since,'CURSOR_TIMESTAMP') < since,'CURSOR_TIMESTAMP');
    const anchor = previous.since ?? since;
    check(utc(previous.from,'CURSOR_TIMESTAMP') === (monday ?? lowerBound(anchor)),'CURSOR_TIMESTAMP');
    if (week) check(monday <= anchor && previous.through === weekEnd(since),'CURSOR_TIMESTAMP');
    else check(previous.through === undefined,'CURSOR_IDENTITY');
    // Detect accidental edits, not deliberate forgery. Validate before any GET.
    const {checksum,...data} = previous;
    check(guard('VALIDATION',() => digest(data)) === checksum);
    guard('VALIDATION',() => previous.repositories.forEach((row,i) => {
      check(row.repo === scopes[i].repo,'CURSOR_IDENTITY');
      number(row.id,'CURSOR_IDENTITY');
      check(Array.isArray(row.runs) && row.count === row.runs.length && row.runs.length <= limit);
      const ids = new Set();
      for (const run of row.runs) {
        check(same(project(run),run) && run.created_at <= since && !ids.has(run.id));
        if (week) check(run.created_at >= monday && run.created_at <= previous.through);
        ids.add(run.id);
      }
      check(same(row.unfinished,unfinished(row.runs)));
    }));
  }
  const from = monday ?? lowerBound(since ?? start);
  const through = week ? weekEnd(start) : start;
  let calls = 0;
  function collect(ceiling) {
    function read(path) {
      check(calls < ceiling,'BUDGET');
      calls++;
      return guard('REQUEST',() => get(path));
    }
    const rows = scopes.map((scope,i) => guard('VALIDATION',() =>
      observe(read,scope,previous?.repositories[i],from,through)));
    check(new Set(rows.map(r => r.id)).size === rows.length,'CURSOR_IDENTITY');
    return rows;
  }
  // A matching second pass must fit in the same 200-request budget.
  const first = collect(100);
  check(same(first,collect(200)),'UNSTABLE_SNAPSHOT');
  const repositories = first.map((row,i) => compare(row,previous?.repositories[i]));
  const data = {kind,version:1,baseline,start,since,from,
    ...(week ? {partial:true,week,through} : {}),repositories};
  return {...data,checksum:digest(data)};
}
const storage = fn => guard('LOCK_STORAGE',fn);
function report(file,args,read,readOnly,baseline=false) {
  const stat = storage(() => lstatSync(file,{throwIfNoEntry:false}));
  check(stat ? stat.isFile() && !baseline : baseline,'LOCK_STORAGE');
  check(!stat || stat.size <= fileLimit,'BUDGET');
  const text = stat ? storage(() => readFileSync(file,'utf8')) : undefined;
  const previous = stat ? guard('VALIDATION',() => JSON.parse(text)) : undefined;
  const start = new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
  const deadline = performance.now()+600000;
  const result = scan(args,previous,start,path => {
    const remaining = Math.floor(deadline-performance.now());
    check(remaining > 0,'BUDGET');
    try {
      const response = read(path,Math.min(remaining,20000));
      check(performance.now() < deadline,'BUDGET');
      return response;
    } catch (error) {
      // A deadline-limited subprocess timeout may round down by a millisecond.
      if (performance.now() >= deadline || (remaining <= 20000 && error?.code === 'ETIMEDOUT')) fail('BUDGET');
      throw error;
    }
  });
  const json = JSON.stringify(result)+'\n';
  check(json.length <= fileLimit && performance.now() < deadline,'BUDGET');
  if (!readOnly) return json;
  // Project only reconciled fields; never echo arbitrary cursor or API data.
  const repositories = result.repositories.map(({runs,...row}) => {
    const include = new Set([...row.new,...row.unfinished,...row.changed.map(r => r.id)]);
    return {...row,runs:runs.filter(r => include.has(r.id))};
  });
  const {checksum,...snapshot} = result;
  const summary = JSON.stringify({...snapshot,repositories})+'\n';
  check(summary.length <= fileLimit && performance.now() < deadline,'BUDGET');
  return summary;
}

export function compareFile(file,args,read=github) {
  check(file && !file.startsWith('-'),'USAGE');
  return report(file,args,read,true);
}

export function run(file,args,read=github,baseline=false) {
  check(file && !file.startsWith('-'),'USAGE');
  const pending = file+'.pending';
  const fd = storage(() => openSync(pending,'wx',0o600));
  let owner, committed = false;
  function owned() {
    const current = lstatSync(pending,{throwIfNoEntry:false});
    return current && current.dev === owner.dev && current.ino === owner.ino;
  }
  try {
    try {
      owner = storage(() => fstatSync(fd));
      const json = report(file,args,read,false,baseline);
      storage(() => writeFileSync(fd,json));
    } finally { storage(() => closeSync(fd)); }
    check(storage(owned),'LOCK_STORAGE');
    // Unlike rename, link fails atomically if a destination appeared during the scan.
    if (baseline) storage(() => linkSync(pending,file));
    else storage(() => renameSync(pending,file));
    committed = true;
  } finally {
    if (owner && (!committed || baseline)) {
      try { if (owned()) unlinkSync(pending); }
      catch { /* Leave a stale lock rather than misreport a committed baseline. */ }
    }
  }
}
if (import.meta.main) {
  const started = performance.now();
  let requests = 0;
  function request(path,timeout) {
    requests++;
    return github(path,timeout);
  }
  try {
    const args = process.argv.slice(2);
    const mode = ['--compare','--baseline'].includes(args[0]) ? args.shift() : undefined;
    const options = args[0] === '--week' ? args.splice(0,2) : [];
    const file = args.shift();
    const targets = options.concat(args);
    if (mode === '--compare') guard('OUTPUT',() => writeFileSync(1,compareFile(file,targets,request)));
    else run(file,targets,request,mode === '--baseline');
  }
  catch (error) {
    const code = reasons.get(error) ?? 'VALIDATION';
    const usage = code === 'USAGE' ? ' Usage: teneral-github-actions [--baseline|--compare] [--week YYYY-MM-DD] FILE OWNER/REPO ...' : '';
    const elapsedMs = Math.floor(performance.now()-started);
    console.error(`Actions failed [${code}]; no checkpoint advanced. requests=${requests} elapsedMs=${elapsedMs}${usage}`);
    process.exitCode = 1;
  }
}
