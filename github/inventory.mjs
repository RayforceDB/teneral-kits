import {execFileSync} from 'node:child_process';
import {closeSync, lstatSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync} from 'node:fs';
import {fileURLToPath} from 'node:url';

const limit = 2000, fileLimit = 12 * 1024 * 1024;
const same = (a,b) => JSON.stringify(a) === JSON.stringify(b);
function check(ok) {
  if (!ok) throw Error('Incomplete or inconsistent inventory');
}
function utc(value) {
  check(typeof value === 'string' && /^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\dZ$/.test(value) &&
    new Date(value).toISOString() === value.slice(0,-1) + '.000Z');
  return value;
}
function sha(value) {
  check(typeof value === 'string' && /^[a-f0-9]{40}$/.test(value));
  return value;
}
function target(arg) {
  const [name,branch=null,...extra] = arg.split('@');
  check(!extra.length && /^[a-z0-9][a-z0-9-]{0,38}\/[a-z0-9_.-]{1,100}$/i.test(name) && !/\/\.{1,2}$/.test(name));
  if (branch !== null) check(/^[a-z0-9_][a-z0-9_./-]{0,199}$/i.test(branch) &&
    !/\.\.|\/\.|\/\/|[./]$|\.lock(\/|$)/.test(branch));
  return {repo:name.toLowerCase(),branch};
}

// Inspect Link but never follow a server-supplied URL. Rebuild every page locally.
function github(path, timeout) {
  const raw = execFileSync(fileURLToPath(new URL('./bin/gh',import.meta.url)),
    ['api','--hostname','github.com','--method','GET','--include',path],
    {encoding:'utf8',timeout,killSignal:'SIGKILL',maxBuffer:16*1024*1024,stdio:['ignore','pipe','ignore']});
  const boundary = /\r?\n\r?\n/.exec(raw);
  check(boundary && /^HTTP\/\S+ 200\b/.test(raw));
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
  return {rows:JSON.parse(raw.slice(boundary.index+boundary[0].length)),next};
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
  const request = n => `${path}&per_page=100&page=${n}`;
  for (let page=1; page<=21; page++) {
    const {rows,next} = get(request(page));
    if (next !== null) checkNext(next,request(page+1),scope,id);
    check(Array.isArray(rows) && rows.length <= 100 && result.length + rows.length <= limit);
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
  throw Error('Page budget exceeded');
}
function number(n) {
  check(Number.isSafeInteger(n) && n > 0);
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
function observe(get,scope,since,previous) {
  const root = `repos/${scope.repo}`;
  function single(path) {
    const {rows,next} = get(path);
    check(next === null);
    return rows;
  }
  // gh can follow redirects. Bind the requested name to a stable repository ID.
  const metadata = single(root);
  check(typeof metadata.full_name === 'string' && metadata.full_name.toLowerCase() === scope.repo);
  const id = number(metadata.id);
  if (previous) check(id === previous.id);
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
  return {...scope,id,head,issues,pulls,updated,commits};
}

function compare(previous,current,since) {
  const old = index(previous.issues), open = index(current.issues), updates = index(current.updated);
  for (const {state,...row} of current.updated) {
    check(state === 'open' ? same(open.get(row.number),row) : !open.has(row.number));
  }
  for (const before of old.values()) {
    const after = open.get(before.number) ?? updates.get(before.number);
    // Disappearance alone isn't evidence of closure (transfer, visibility, paging).
    check(after && before.pr === after.pr && before.updated_at <= after.updated_at);
  }
  for (const row of open.values()) {
    if (row.updated_at > since) check(updates.has(row.number));
  }
  function changes(rows,prior) {
    return rows.filter(row => !same(row,prior.get(row.number))).map(row =>
      ({before:prior.get(row.number) ?? null,after:row}));
  }
  return {...current,issueChanges:changes(current.issues,old),pullChanges:changes(current.pulls,index(previous.pulls)),
    closed:[...old.keys()].filter(n => !open.has(n))};
}

export function scan(args,previous,start,get) {
  check(args.length > 0 && args.length <= 8);
  const scopes = args.map(target).sort((a,b) => a.repo.localeCompare(b.repo));
  check(new Set(scopes.map(s => s.repo)).size === scopes.length);
  utc(start);
  let since = null;
  if (previous !== undefined) {
    check(previous.version === 1 && Array.isArray(previous.repositories) && previous.repositories.length === scopes.length);
    since = utc(previous.start);
    check(start > since);
    previous.repositories.forEach((row,i) => {
      check(row.repo === scopes[i].repo && row.branch === scopes[i].branch);
      number(row.id);
      if (row.branch) sha(row.head);
      else check(row.head === null);
      validate(row);
    });
  }
  // Compare page boundaries too, not just the flattened records.
  function collect() {
    const layout = [];
    function read(path) {
      const page = get(path);
      if (Array.isArray(page.rows)) layout.push([page.rows.length,page.next !== null]);
      return page;
    }
    return {rows:scopes.map((scope,i) => observe(read,scope,since,previous?.repositories[i])),layout};
  }
  const first = collect();
  check(same(first,collect()));
  const {rows} = first;
  const repositories = rows.map((row,i) => since ? compare(previous.repositories[i],row,since) : row);
  return {version:1,start,since,repositories};
}

// The result IS the checkpoint. One exclusive sibling, one rename, no second
// output to deliver after committing. Never remove another writer's lock.
export function run(file,args,read=github) {
  check(file && !file.startsWith('-'));
  const pending = file+'.pending';
  const fd = openSync(pending,'wx',0o600);
  try {
    closeSync(fd);
    const stat = lstatSync(file,{throwIfNoEntry:false});
    check(!stat || (stat.isFile() && stat.size <= fileLimit));
    const previous = stat ? JSON.parse(readFileSync(file,'utf8')) : undefined;
    const start = new Date().toISOString().replace(/\.\d{3}Z$/,'Z');
    const deadline = performance.now()+180000;
    let calls = 0;
    const result = scan(args,previous,start,path => {
      const remaining = Math.floor(deadline-performance.now());
      check(++calls <= 160 && remaining > 0);
      return read(path,Math.min(remaining,20000));
    });
    const json = JSON.stringify(result)+'\n';
    check(json.length <= fileLimit && performance.now() <= deadline);
    writeFileSync(pending,json);
    renameSync(pending,file);
  } catch (error) {
    unlinkSync(pending);
    throw error;
  }
}
if (import.meta.main) {
  try { run(process.argv[2],process.argv.slice(3)); }
  catch {
    console.error('Inventory failed; no checkpoint advanced. Usage: teneral-github-inventory FILE OWNER/REPO[@BRANCH] ...');
    process.exitCode = 1;
  }
}
