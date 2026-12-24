import {execFileSync} from 'node:child_process';
import {createHash, randomUUID} from 'node:crypto';
import {dirname} from 'node:path';
import {closeSync, fsyncSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const limit = 2000, fileLimit = 12 * 1024 * 1024;
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
// Only local labels may reach stderr; never use exception fields or messages.
const codes = new Set(['USAGE','CURSOR_IDENTITY','CURSOR_TIMESTAMP','UNSTABLE_SNAPSHOT',
  'REQUEST','VALIDATION','RECONCILIATION','LOCK_STORAGE','OUTPUT','BUDGET','DURABILITY']);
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
function sha(value) {
  check(typeof value === 'string' && value !== '0'.repeat(40) && /^[a-f0-9]{40}$/.test(value));
  return value;
}
function target(arg) {
  const [name,branch=null,...extra] = arg.split('@');
  check(!extra.length && /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(name) && !/\/\.{1,2}$/.test(name),'USAGE');
  if (branch !== null) check(/^[a-z0-9_][a-z0-9_./-]{0,199}$/i.test(branch) &&
    !/\.\.|\/\.|\/\/|[./]$|\.lock(\/|$)/.test(branch),'USAGE');
  return {repo:name.toLowerCase(),branch};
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
  check(!extra.length && params && !params.includes('#'));
  check(endpoint === `https://api.github.com/${path}` || endpoint === `https://api.github.com/${numeric}`);
  // Compare all decoded parameters, including duplicates, independent of order.
  function canonical(value) {
    const parsed = new URLSearchParams(value);
    parsed.sort();
    return parsed.toString();
  }
  check(canonical(params) === canonical(query));
}

function pages(get,scope,id,path,project) {
  const result = [], seen = new Set();
  let promised = false;
  const request = n => `${path}${path.includes('?') ? '&' : '?'}per_page=100&page=${n}`;
  for (let page=1; page<=21; page++) {
    const {rows,next} = get(request(page));
    if (next !== null) checkNext(next,request(page+1),scope,id);
    check(Array.isArray(rows) && rows.length <= 100);
    check(result.length + rows.length <= limit,'BUDGET');
    check(!promised || rows.length > 0);
    promised = next !== null;
    for (const row of rows) {
      const value = project(row);
      const key = value.number ?? value;
      check(!seen.has(key));
      seen.add(key);
      result.push(value);
    }
    if (!next && rows.length < 100) return result;
    check(rows.length > 0);
  }
  fail('BUDGET');
}
function number(n,code='VALIDATION') {
  check(Number.isSafeInteger(n) && n > 0,code);
  return n;
}
function issue({number:n,updated_at,pr}) {
  check(typeof pr === 'boolean');
  return {number:number(n),updated_at:utc(updated_at),pr};
}
function pull({number:n,head,draft}) {
  check(typeof draft === 'boolean');
  return {number:number(n),head:sha(head),draft};
}
function index(rows) {
  const map = new Map(rows.map(row => [row.number,row]));
  check(map.size === rows.length && rows.length <= limit);
  return map;
}
function validate({issues,pulls}) {
  const prs = index(pulls);
  index(issues);
  check(same(issues,issues.map(issue)) && same(pulls,pulls.map(pull)));
  for (const row of issues) check(row.pr === prs.delete(row.number));
  check(!prs.size);
}
// Compare immutable endpoints independently of the time-filtered commits list.
function branchRange(get,scope,id,previousHead,head) {
  const path = `repos/${scope.repo}/compare/${previousHead}...${head}`;
  const parents = new Map();
  let range;
  function readPage(request) {
    const {rows,next} = get(request);
    const {status,ahead_by:ahead,behind_by:behind,total_commits:total} = rows;
    check(sha(rows.base_commit.sha) === previousHead);
    const mergeBase = sha(rows.merge_base_commit.sha);
    check([ahead,behind,total].every(n => Number.isSafeInteger(n) && n >= 0));
    check(total === ahead && (ahead || behind));
    check(total <= limit,'BUDGET');
    check(status === (!behind ? 'ahead' : !ahead ? 'behind' : 'diverged'));
    check((mergeBase === previousHead) === !behind && (mergeBase === head) === !ahead);
    const metadata = {previousHead,head,status,mergeBase,ahead,behind,rewrite:behind > 0};
    if (range) check(same(range,metadata));
    else range = metadata;
    return {rows:rows.commits,next};
  }
  const commits = pages(readPage,scope,id,path,row => {
    const key = sha(row.sha);
    check(Array.isArray(row.parents));
    const ids = row.parents.map(p => sha(p.sha));
    if (parents.has(key)) check(same(parents.get(key),ids));
    parents.set(key,ids);
    return key;
  });
  check(commits.length === range.ahead && !commits.includes(previousHead) && !commits.includes(range.mergeBase));
  if (range.ahead) {
    check(commits.at(-1) === head);
    // Walk the returned graph, not the timestamp order. Merge parents on
    // the base side may be absent, but the merge base must be reachable.
    const seen = new Set(), active = new Set();
    function visit(id) {
      check(!active.has(id));
      if (seen.has(id)) return;
      seen.add(id);
      active.add(id);
      for (const parent of parents.get(id) ?? []) visit(parent);
      active.delete(id);
    }
    visit(head);
    check(seen.has(range.mergeBase) && commits.every(id => seen.has(id)));
    if (range.rewrite) check(!seen.has(previousHead));
  }
  return {...range,commits};
}
function observe(get,scope,since,previous) {
  const root = `repos/${scope.repo}`;
  function single(path) {
    const {rows,next} = get(path);
    check(next === null);
    return rows;
  }
  // gh can follow redirects. Bind the requested name to a stable repository ID.
  const metadata = single(root);
  check(typeof metadata.full_name === 'string');
  check(metadata.full_name.toLowerCase() === scope.repo,previous ? 'CURSOR_IDENTITY' : 'VALIDATION');
  const id = number(metadata.id);
  if (previous) check(id === previous.id,'CURSOR_IDENTITY');
  let head = null;
  if (scope.branch) {
    const ref = single(`${root}/git/ref/heads/${scope.branch}`);
    check(ref.ref === `refs/heads/${scope.branch}` && ref.object.type === 'commit');
    head = sha(ref.object.sha);
  }
  const list = (path,project) => pages(get,scope,id,path,project);
  function thread(row) {
    const pr = Object.hasOwn(row,'pull_request');
    if (pr) check(row.pull_request && typeof row.pull_request === 'object' && !Array.isArray(row.pull_request));
    return issue({...row,pr});
  }
  const issues = list(`${root}/issues?state=open&sort=created&direction=asc`,row => {
    check(row.state === 'open');
    return thread(row);
  });
  const pulls = list(`${root}/pulls?state=open&sort=created&direction=asc`,row => {
    check(row.state === 'open');
    return pull({...row,head:row.head.sha});
  });
  validate({issues,pulls});
  const from = encodeURIComponent(since);
  const updated = !since ? [] : list(`${root}/issues?state=all&sort=updated&direction=asc&since=${from}`,row => {
    check(['open','closed'].includes(row.state) && row.updated_at >= since);
    return {...thread(row),state:row.state};
  });
  const commits = !since || !scope.branch ? [] : list(
    `${root}/commits?sha=${head}&since=${from}`,row => sha(row.sha));
  const range = previous && head && previous.head !== head ? branchRange(get,scope,id,previous.head,head) : null;
  return {...scope,id,head,issues,pulls,updated,commits,range};
}

function compare(previous,current,since) {
  const old = index(previous.issues), open = index(current.issues), updates = index(current.updated);
  for (const {state,...row} of current.updated) {
    check(state === 'open' ? same(open.get(row.number),row) : !open.has(row.number),'RECONCILIATION');
  }
  for (const before of old.values()) {
    const after = open.get(before.number) ?? updates.get(before.number);
    // Disappearance alone isn't evidence of closure (transfer, visibility, paging).
    check(after && before.pr === after.pr && before.updated_at <= after.updated_at,'RECONCILIATION');
  }
  for (const row of open.values()) {
    if (row.updated_at > since) check(updates.has(row.number),'RECONCILIATION');
  }
  function changes(rows,prior) {
    return rows.filter(row => !same(row,prior.get(row.number))).map(row =>
      ({before:prior.get(row.number) ?? null,after:row}));
  }
  return {...current,issueChanges:changes(current.issues,old),pullChanges:changes(current.pulls,index(previous.pulls)),
    closed:[...old.keys()].filter(n => !open.has(n))};
}

function scopesFor(args) {
  check(args.length > 0 && args.length <= 8,'USAGE');
  const scopes = args.map(target).sort((a,b) => a.repo.localeCompare(b.repo));
  check(new Set(scopes.map(s => s.repo)).size === scopes.length,'USAGE');
  return scopes;
}
function validateCursor(scopes,previous) {
  check(previous && previous.version === 1 && Array.isArray(previous.repositories) && previous.repositories.length === scopes.length,'CURSOR_IDENTITY');
  const since = utc(previous.start,'CURSOR_TIMESTAMP');
  previous.repositories.forEach((row,i) => {
    check(row && row.repo === scopes[i].repo && row.branch === scopes[i].branch,'CURSOR_IDENTITY');
    number(row.id,'CURSOR_IDENTITY');
    if (row.branch) sha(row.head);
    else check(row.head === null);
    guard('VALIDATION',() => validate(row));
  });
  return since;
}

export function scan(args,previous,start,get) {
  const scopes = scopesFor(args);
  utc(start,'CURSOR_TIMESTAMP');
  const since = previous === undefined ? null : validateCursor(scopes,previous);
  if (since) check(start > since,'CURSOR_TIMESTAMP');
  // Compare page boundaries too, not just the flattened records.
  function collect() {
    const layout = [];
    function read(path) {
      const page = guard('REQUEST',() => get(path));
      const rows = Array.isArray(page.rows) ? page.rows : page.rows?.commits;
      if (Array.isArray(rows)) layout.push([rows.length,page.next !== null]);
      return page;
    }
    return {rows:scopes.map((scope,i) =>
      guard('VALIDATION',() => observe(read,scope,since,previous?.repositories[i]))),layout};
  }
  const first = collect();
  check(same(first,collect()),'UNSTABLE_SNAPSHOT');
  const {rows} = first;
  const repositories = rows.map((row,i) => since ? compare(previous.repositories[i],row,since) : row);
  return {version:1,start,since,repositories};
}

const storage = fn => guard('LOCK_STORAGE',fn);
function report(file,args,read,readOnly) {
  const stat = storage(() => lstatSync(file,{throwIfNoEntry:false}));
  check(stat ? stat.isFile() : !readOnly,'LOCK_STORAGE');
  check(!stat || stat.size <= fileLimit,'BUDGET');
  const text = stat ? storage(() => readFileSync(file,'utf8')) : undefined;
  const previous = stat ? guard('VALIDATION',() => JSON.parse(text)) : undefined;
  return collectReport(args,previous,read,readOnly);
}
function collectReport(args,previous,read,readOnly) {
  const start = new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
  const deadline = performance.now()+180000;
  let calls = 0;
  const result = scan(args,previous,start,path => {
    const remaining = Math.floor(deadline-performance.now());
    check(++calls <= 160 && remaining > 0,'BUDGET');
    return read(path,Math.min(remaining,20000));
  });
  const json = JSON.stringify(result)+'\n';
  check(json.length <= fileLimit && performance.now() <= deadline,'BUDGET');
  if (!readOnly) return json;
  // Project only reconciled fields; never echo arbitrary cursor or API data.
  const repositories = result.repositories.map(({repo,id,branch,head,issues,pulls,
    issueChanges,pullChanges,closed,updated,commits,range},i) => ({
    repo,id,branch,previousHead:previous.repositories[i].head,head,
    openIssues:issues.length-pulls.length,openPulls:pulls.length,
    issueChanges,pullChanges,closed,updated,commits,range,
  }));
  const view = {...result,repositories};
  const summary = JSON.stringify(readOnly === 'brief' ? brief(view) : view)+'\n';
  check(summary.length <= fileLimit && performance.now() <= deadline,'BUDGET');
  return summary;
}

function brief({start,since,repositories}) {
  const rows = repositories.map(({repo,branch,head,openIssues,openPulls,issueChanges,pullChanges,closed,updated,commits,range}) => ({
    repo,openIssues,openPulls,
    ...(branch && {branch,head}),
    ...(issueChanges.length && {changed:issueChanges.map(({after}) => after.number)}),
    ...(pullChanges.length && {pulls:pullChanges.map(({after}) => after)}),
    ...(closed.length && {closed}),
    ...(updated.length && {updated:updated.map(({number}) => number)}),
    ...(commits.length && {commits}),
    ...(range && {range}),
  }));
  return {format:"brief-v1",start,since,repositories:rows};
}

export function briefFile(file,args,read=github) {
  check(file && !file.startsWith('-'),'USAGE');
  return report(file,args,read,'brief');
}

export function compareFile(file,args,read=github) {
  check(file && !file.startsWith('-'),'USAGE');
  return report(file,args,read,true);
}

// The result IS the checkpoint. One exclusive sibling, one rename, no second
// output to deliver after committing. Never remove another writer's lock.
export function run(file,args,read=github) {
  check(file && !file.startsWith('-'),'USAGE');
  const pending = file+'.pending';
  const fd = storage(() => openSync(pending,'wx',0o600));
  try {
    storage(() => closeSync(fd));
    const json = report(file,args,read,false);
    storage(() => writeFileSync(pending,json));
    storage(() => renameSync(pending,file));
  } catch (error) {
    storage(() => unlinkSync(pending));
    throw error;
  }
}
// Persist only the cursor fields of the trusted seed / committed inventory.
// A stage additionally retains the entire reconciled report for offline replay.
function cursor({version,start,repositories}) {
  return {version,start,repositories:repositories.map(({repo,branch,id,head,issues,pulls}) =>
    ({repo,branch,id,head,issues,pulls}))};
}
function sequence(value) {
  check(Number.isSafeInteger(value) && value >= 0);
  return value;
}
function parseSequence(text) {
  check(typeof text === 'string' && /^(0|[1-9]\d*)$/.test(text),'USAGE');
  return sequence(Number(text));
}
const digest = value => createHash('sha256').update(JSON.stringify(value)).digest('hex');
const pairLimit = 2*fileLimit + 4096;
function load(file,max) {
  const stat = storage(() => lstatSync(file));
  check(stat.isFile(),'LOCK_STORAGE');
  check(stat.size <= max,'BUDGET');
  const text = storage(() => readFileSync(file,'utf8'));
  return guard('VALIDATION',() => JSON.parse(text));
}
function verifyPair(state) {
  const {format,generation,committed,staged,checksum} = state;
  check(format === 'paired-v1' && typeof generation === 'string' && generation.length === 36);
  check(checksum === digest({format,generation,committed,staged}));
  const {inventory,sequence:base} = committed;
  sequence(base);
  const args = inventory.repositories.map(({repo,branch}) => branch === null ? repo : `${repo}@${branch}`);
  validateCursor(scopesFor(args),inventory);
  check(same(inventory,cursor(inventory)));
  if (staged !== null) {
    const {cutoff,report} = staged;
    check(sequence(cutoff) >= base && report.since === inventory.start);
    validateCursor(scopesFor(args),report);
    check(report.start > inventory.start,'CURSOR_TIMESTAMP');
    report.repositories.forEach((row,i) => {
      const prior = inventory.repositories[i];
      check(row.id === prior.id,'CURSOR_IDENTITY');
      check(same(row,compare(prior,row,report.since)),'RECONCILIATION');
    });
  }
}

// The checksum is also the CAS token. A fresh generation prevents token reuse
// even after restoring the same seed. This is not authentication of local files.
export function paired(action,file,params,read=github) {
  check(['seed','stage','commit'].includes(action) && file && !file.startsWith('-'),'USAGE');
  const pending = file+'.pending';
  const fd = storage(() => openSync(pending,'wx',0o600));
  let renamed = false;
  try {
    try {
      let committed, staged = null;
      if (action === 'seed') {
        const [seq,source,...args] = params;
        check(source && !source.startsWith('-'),'USAGE');
        check(!storage(() => lstatSync(file,{throwIfNoEntry:false})),'LOCK_STORAGE');
        const seed = load(source,fileLimit);
        const since = guard('VALIDATION',() => validateCursor(scopesFor(args),seed));
        check(since < new Date().toISOString().slice(0,19)+'Z','CURSOR_TIMESTAMP');
        committed = {sequence:parseSequence(seq),inventory:cursor(seed)};
      } else {
        const state = load(file,pairLimit);
        guard('VALIDATION',() => verifyPair(state));
        committed = state.committed;
        if (action === 'stage') {
          const [seq,...args] = params;
          const cutoff = parseSequence(seq);
          check(!state.staged && cutoff >= committed.sequence,'RECONCILIATION');
          const report = collectReport(args,committed.inventory,read,false);
          staged = {cutoff,report:JSON.parse(report)};
        } else {
          const [token,through] = params;
          check(params.length === 2,'USAGE');
          check(state.staged && state.checksum === token &&
            parseSequence(through) === state.staged.cutoff,'RECONCILIATION');
          committed = {sequence:state.staged.cutoff,inventory:cursor(state.staged.report)};
        }
      }
      const body = {format:'paired-v1',generation:randomUUID(),committed,staged};
      const json = JSON.stringify({...body,checksum:digest(body)})+'\n';
      check(Buffer.byteLength(json) <= pairLimit,'BUDGET');
      storage(() => { writeFileSync(fd,json); fsyncSync(fd); });
    } finally {
      storage(() => closeSync(fd));
    }
    storage(() => renameSync(pending,file));
    renamed = true;
    guard('DURABILITY',() => {
      const dir = openSync(dirname(file),'r');
      try { fsyncSync(dir); } finally { closeSync(dir); }
    });
  } finally {
    if (!renamed) storage(() => unlinkSync(pending));
  }
}

if (import.meta.main) {
  try {
    if (process.argv[2] === '--paired') paired(process.argv[3],process.argv[4],process.argv.slice(5));
    else if (process.argv[2] === '--brief') guard('OUTPUT',() => writeFileSync(1,briefFile(process.argv[3],process.argv.slice(4))));
    else if (process.argv[2] === '--compare') guard('OUTPUT',() => writeFileSync(1,compareFile(process.argv[3],process.argv.slice(4))));
    else run(process.argv[2],process.argv.slice(3));
  }
  catch (error) {
    const code = reasons.get(error) ?? 'VALIDATION';
    const usage = code === 'USAGE' ? ' Usage: teneral-github-inventory [--compare|--brief] FILE OWNER/REPO[@BRANCH] ...' : '';
    if (code === 'DURABILITY') console.error('Inventory failed [DURABILITY]; replacement visible, check state before retry.');
    else console.error(`Inventory failed [${code}]; no checkpoint advanced.${usage}`);
    process.exitCode = 1;
  }
}
