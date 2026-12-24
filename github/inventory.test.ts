import {expect,test} from 'bun:test';
import {mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {briefFile,compareFile,paired,run,scan} from './inventory.mjs';

const start = '2025-01-02T00:00:00Z', later = '2025-01-03T00:00:00Z';
const args = ['org/a@release/x','org/b'];
const a = 'a'.repeat(40), b = 'b'.repeat(40);
const issue = (number:number) => ({number,state:'open',updated_at:start,title:'private'});
const pr = {...issue(2),pull_request:{}};
const pull = {number:2,state:'open',head:{sha:a},draft:true};
const batch = (rows:any,next:string|null=null) => ({rows,next});
const refPath = 'repos/org/a/git/ref/heads/release/x';
const ref = (sha:string) => ({ref:'refs/heads/release/x',object:{type:'commit',sha}});
function identity(path:string,head=a) {
  if (path === 'repos/org/a') return batch({full_name:'Org/A',id:10});
  if (path === 'repos/org/b') return batch({full_name:'Org/B',id:20});
  if (path === refPath) return batch(ref(head));
}
function next(path:string) {
  return 'https://api.github.com/'+path.replace(/&page=(\d+)$/,(_,n)=>`&page=${Number(n)+1}`);
}
function initial(path:string) {
  if (!path.includes('?')) return identity(path)!;
  return batch(path.includes('/pulls?') ? [pull] : [issue(1),pr]);
}
const prior = scan(args,undefined,start,initial);
const rangePath = `repos/org/a/compare/${a}...${b}?per_page=100&page=1`;
const commit = (sha:string,...parents:string[])=>({sha,parents:parents.map(sha=>({sha}))});
const advance = {base_commit:{sha:a},merge_base_commit:{sha:a},status:'ahead',ahead_by:1,behind_by:0,
  total_commits:1,commits:[{...commit(b,a),message:'private'}]};
const expectedRange = {previousHead:a,head:b,status:'ahead',mergeBase:a,ahead:1,behind:0,rewrite:false,commits:[b]};
function changed(path:string) {
  if (path===rangePath) return batch(advance);
  if (!path.includes('?')) return identity(path,b)!;
  if (path.includes('/pulls?')) return batch([{...pull,head:{sha:b},draft:false}]);
  if (path.includes('/commits?')) return batch([{sha:b,message:'private'}]);
  if (path.includes('state=all')) return batch([{...issue(1),state:'closed',updated_at:later},
    {...issue(3),updated_at:later},{...issue(4),state:'closed',updated_at:later}]);
  return batch([pr,{...issue(3),updated_at:later}]);
}

test('baseline, scoped since, new, closed including transient, changed head and draft',()=>{
  expect(prior.since).toBeNull();
  const calls:string[] = [];
  const result = scan([...args].reverse(),prior,later,(path:string)=>{ calls.push(path);return changed(path); });
  const [first,second] = result.repositories;
  expect(result.since).toBe(start);
  expect(first.issueChanges).toEqual([{before:null,after:{number:3,updated_at:later,pr:false}}]);
  expect(first.closed).toEqual([1]);
  expect(first.updated.filter((r:any)=>r.state==='closed').map((r:any)=>r.number)).toEqual([1,4]);
  expect(first.pullChanges).toEqual([{before:{number:2,head:a,draft:true},after:{number:2,head:b,draft:false}}]);
  expect(first.commits).toEqual([b]); expect(second.commits).toEqual([]);
  expect(calls.filter(p=>p.includes('since='))).toHaveLength(6);
  expect(calls.filter(p=>p.includes('since=')).every(p=>p.includes(encodeURIComponent(start)))).toBe(true);
  expect(prior.repositories[0]).toMatchObject({id:10,head:a});
  expect(first).toMatchObject({id:10,head:b});
  expect(second).toMatchObject({id:20,head:null});
  expect(calls.filter(p=>p===refPath)).toHaveLength(2);
  expect(calls.filter(p=>p.includes(`/commits?sha=${b}&`))).toHaveLength(2);
  expect(calls.filter(p=>p===rangePath)).toHaveLength(2);
  expect(calls).toHaveLength(22);
  expect(JSON.stringify(result)).not.toContain('private');
});
test('draft alone is a change',()=>{
  const result = scan(args,prior,later,(p:string)=>p.includes('/pulls?') ? batch([{...pull,draft:false}]) :
    p.includes('since=') ? batch([]) : initial(p));
  expect(result.repositories[0].pullChanges[0].after).toEqual({number:2,head:a,draft:false});
});
test('every collection follows next; probe after full page even without Link',()=>{
  const rows = Array.from({length:101},(_,i)=>({...pr,number:i+1,updated_at:later}));
  const empty = scan(args,undefined,start,(path:string)=>identity(path) ?? batch([]));
  const result = scan(args,empty,later,(path:string)=>{
    if (!path.includes('?')) return identity(path)!;
    const page = path.endsWith('&page=1') ? 1 : 2;
    if (path.includes('/commits?')) return batch([{sha:page===1?a:b}],page===1?next(path):null);
    if (path.includes('/pulls?')) return batch((page===1?rows.slice(0,2):rows.slice(2,100)).map(r=>({...pull,number:r.number})).concat(
      page===2?[{...pull,number:101}]:[]),page===1?next(path):null);
    return batch(page===1?rows.slice(0,100):rows.slice(100));
  });
  const first = result.repositories[0];
  expect(first.pulls).toHaveLength(101); expect(first.updated).toHaveLength(101);
  expect(first.commits).toEqual([a,b]);
});

function temporary(fn:(file:string)=>void) {
  const dir = mkdtempSync(join(tmpdir(),'inventory-'));
  try {fn(join(dir,'cursor'));} finally {rmSync(dir,{recursive:true,force:true});}
}
for (const [kind,code] of Object.entries({
  'page error':'REQUEST',duplicate:'VALIDATION','empty next':'VALIDATION','missing pull':'VALIDATION',
  malformed:'VALIDATION','missing closure':'RECONCILIATION','conflicting state':'RECONCILIATION',
  unstable:'UNSTABLE_SNAPSHOT',cap:'BUDGET',
})) {
  test(`${kind} in second repo preserves whole prior file`,()=>temporary(file=>{
    const original = JSON.stringify(prior);
    writeFileSync(file,original);
    let pass = 0;
    expect(()=>run(file,args,(path:string)=>{
      if (!path.startsWith('repos/org/b/')) return changed(path);
      if (path.includes('/pulls?')) {
        if (kind==='missing pull') return batch([]);
        if (kind==='malformed') return batch([{...pull,head:{sha:'ab'}}]);
        if (kind==='unstable' && ++pass===2) return batch([pull]);
      }
      if (path.includes('state=all')) {
        if (kind==='missing closure') return batch(changed(path).rows.slice(1));
        if (kind==='conflicting state') return batch([...changed(path).rows,{...pr,state:'closed'}]);
        if (kind==='cap') return batch([{...issue(++pass),state:'closed'}],next(path));
        if (['duplicate','page error','empty next'].includes(kind)) {
          if (path.endsWith('page=1')) return batch(changed(path).rows,next(path));
          if (kind==='page error') throw {message:'private',code:'BUDGET'};
          return kind==='duplicate'?changed(path):batch([]);
        }
      }
      return changed(path);
    })).toThrow(new RegExp(`^${code}$`));
    expect(readFileSync(file,'utf8')).toBe(original);
    expect(existsSync(file+'.pending')).toBe(false);
  }));
}
test('invalid cursor, scope, lock fail before reads',()=>temporary(file=>{
  let reads = 0;
  const get = ()=>{ reads++; return batch([]); };
  writeFileSync(file,'{private'); expect(()=>run(file,args,get)).toThrow(/^VALIDATION$/);
  for (const start of ['private','9999-12-31T23:59:59Z']) {
    const text = JSON.stringify({...prior,start});
    writeFileSync(file,text);
    expect(()=>run(file,args,get)).toThrow(/^CURSOR_TIMESTAMP$/);
    expect(readFileSync(file,'utf8')).toBe(text);
  }
  writeFileSync(file,JSON.stringify(prior));
  expect(()=>run(file,['org/a@main','org/b'],get)).toThrow(/^CURSOR_IDENTITY$/);
  for (const names of [['org/a','ORG/A'],['org/..'],['org/a@x&bad']])
    expect(()=>run(file,names,get)).toThrow();
  writeFileSync(file+'.pending','busy'); expect(()=>run(file,args,get)).toThrow(/^LOCK_STORAGE$/);
  expect(readFileSync(file+'.pending','utf8')).toBe('busy'); expect(reads).toBe(0);
}));
test('real launcher through sibling wrapper, synthetic gh only; redact failures',()=>temporary(file=>{
  const dir = join(file,'..');
  const fake = join(dir,'gh');
  const invoke = (...flags:string[])=>Bun.spawnSync([join(import.meta.dir,'bin/teneral-github-inventory'),...flags,file,'org/a'],{
    env:{PATH:dir+':'+process.env.PATH,TENERAL_KIT_GITHUB_SETTINGS:''}});
  writeFileSync(fake,`#!/bin/sh
[ "$1 $2 $3 $4 $5 $6" = 'api --hostname github.com --method GET --include' ] || exit 1
printf 'HTTP/2.0 200 OK\\r\\n'
case "$7" in
  repos/org/a) printf '\\r\\n{"id":10,"full_name":"Org/A"}';;
  repos/org/a/issues*state=all*) printf '\\r\\n[]';;
  repos/org/a/issues*page=1) printf 'Link: <https://api.github.com/repositories/10/issues?page=2&per_page=100&sort=created&direction=asc&state=open>; rel="next"\\r\\n\\r\\n[${JSON.stringify(issue(1))}]';;
  repos/org/a/issues*"direction=asc&per_page=100&page=2") printf '\\r\\n[${JSON.stringify(issue(2))}]';;
  *pulls*) printf '\\r\\n[]';;
  *) exit 1;;
esac\n`,{mode:0o755});
  expect(invoke().exitCode).toBe(0);
  const cursor = JSON.parse(readFileSync(file,'utf8'));
  expect(cursor.repositories[0].issues).toHaveLength(2);
  cursor.start = start; writeFileSync(file,JSON.stringify(cursor));
  expect(invoke().exitCode).toBe(0);
  writeFileSync(file,JSON.stringify(cursor));
  const script = readFileSync(fake,'utf8');
  const brief = invoke('--brief');
  expect(brief.exitCode).toBe(0);
  expect(JSON.parse(brief.stdout.toString()).repositories).toEqual([{repo:'org/a',openIssues:2,openPulls:0}]);
  const preview = invoke('--compare');
  expect(preview.exitCode).toBe(0);
  expect(preview.stderr.toString()).toBe('');
  if (existsSync('/dev/full')) {
    const failed = Bun.spawnSync(['sh','-c','exec "$@" >/dev/full','sh',join(import.meta.dir,'bin/teneral-github-inventory'),'--compare',file,'org/a'],{
      env:{PATH:dir+':'+process.env.PATH,TENERAL_KIT_GITHUB_SETTINGS:''}});
    expect(failed.exitCode).toBe(1);
    expect(failed.stderr.toString()).toBe('Inventory failed [OUTPUT]; no checkpoint advanced.\n');
  }
  const summary = JSON.parse(preview.stdout.toString());
  expect(summary.since).toBe(start);
  expect(summary.repositories[0]).toEqual({repo:'org/a',id:10,branch:null,previousHead:null,head:null,
    openIssues:2,openPulls:0,issueChanges:[],pullChanges:[],updated:[],closed:[],commits:[],range:null});
  expect(readFileSync(file,'utf8')).toBe(JSON.stringify(cursor));
  writeFileSync(fake,script.replace('?page=2','?page=3'));
  function fails(code:string) {
    const failure = invoke();
    expect(failure.exitCode).toBe(1);
    expect(failure.stdout.toString()).toBe('');
    expect(failure.stderr.toString()).toBe(`Inventory failed [${code}]; no checkpoint advanced.\n`);
  }
  fails('VALIDATION');
  expect(readFileSync(file,'utf8')).toBe(JSON.stringify(cursor));
  expect(existsSync(file+'.pending')).toBe(false);
  writeFileSync(fake,'#!/bin/sh\necho private >&2; exit 1\n');
  fails('REQUEST');
  const failure = invoke('--compare');
  expect(failure.exitCode).toBe(1);
  expect(failure.stdout.toString()).toBe('');
  expect(failure.stderr.toString()).toBe('Inventory failed [REQUEST]; no checkpoint advanced.\n');
  writeFileSync(fake,'#!/bin/sh\nprintf "HTTP/2 200 OK\\n\\n{private"\n');
  fails('VALIDATION');
  expect(readFileSync(file,'utf8')).toBe(JSON.stringify(cursor));
}));

test('baseline requires stable identity and exact branch on both passes',()=>temporary(file=>{
  for (const [path,bad] of [
    ['repos/org/a',{id:10,full_name:'org/moved'}],
    ['repos/org/a',{id:11,full_name:'org/a'}],
    ...[undefined,'10',0,-1,1.2,Number.MAX_SAFE_INTEGER+1].map(id=>['repos/org/a',{id,full_name:'org/a'}]),
    [refPath,{...ref(a),ref:'refs/tags/release/x'}],
    [refPath,{...ref(a),ref:'refs/heads/Release/x'}],
    [refPath,{...ref(a),object:{type:'tag',sha:a}}],
    [refPath,ref('abc')], [refPath,ref(b)],
  ]) {
    let reads = 0;
    expect(()=>run(file,args,(p:string)=>p===path && ++reads===2 ? batch(bad) : initial(p))).toThrow();
    expect(reads).toBe(2);
    expect(existsSync(file)).toBe(false);
    expect(existsSync(file+'.pending')).toBe(false);
  }
}));

function preserves(get:(path:string)=>any) {
  temporary(file=>{
    const original = JSON.stringify(prior);
    writeFileSync(file,original);
    expect(()=>run(file,args,get)).toThrow();
    expect(readFileSync(file,'utf8')).toBe(original);
    expect(existsSync(file+'.pending')).toBe(false);
  });
}

test('redirect, same-name replacement and moving head preserve cursor even with identical lists',()=>{
  for (const metadata of [{full_name:'org/moved',id:20},{full_name:'org/b',id:21}]) {
    preserves(path=>path==='repos/org/b' ? batch(metadata) : changed(path));
  }
  let reads = 0;
  preserves(path=>path===refPath && ++reads===2 ? batch(ref(a)) : changed(path));
  expect(reads).toBe(2);
});

test('invalid next links fail before page two, preserving cursor',()=>{
  for (const [from,to] of [
    ['page=2','page=3'],['page=2','page=1'],['page=2','page=2&page=2'],
    ['api.github.com','invalid.example'],['https:','http:'],['repos/org/a','repos/org/b'],
    ['repos/org/a','repositories/20'],['commits','issues'],[b,a],['since=','other='],
    ['per_page=100','per_page=50'],['page=2','page=2#fragment'],
  ]) {
    let pages = 0;
    preserves(path=>{
      if (!path.includes('/commits?')) return changed(path);
      if (++pages>1) return batch([{sha:a}]);
      return batch([{sha:b}],next(path).replace(from,to));
    });
    expect(pages).toBe(1);
  }
});

test('metadata and ref reads share the global call budget',()=>temporary(file=>{
  const names = Array.from({length:8},(_,i)=>`org/r${i+1}@main`);
  let calls = 0;
  expect(()=>run(file,names,(path:string)=>{
    calls++;
    const id = Number(path.match(/org\/r(\d+)/)![1]);
    if (path===`repos/org/r${id}`) return batch({full_name:`org/r${id}`,id});
    if (path.endsWith('/git/ref/heads/main')) return batch({...ref(a),ref:'refs/heads/main'});
    if (path.includes('/pulls?')) return batch([]);
    const page = Number(path.split('&page=')[1]);
    return batch([issue(page)],page<9?next(path):null);
  })).toThrow(/^BUDGET$/);
  expect(calls).toBe(160);
  expect(existsSync(file)).toBe(false);
}));

test('page boundary drift alone is unstable and does not trigger a retry',()=>temporary(file=>{
  const original = JSON.stringify(prior);
  writeFileSync(file,original);
  let passes = 0;
  expect(()=>run(file,args,(path:string)=>{
    if (!path.startsWith('repos/org/b/issues?state=open')) return changed(path);
    const rows = changed(path).rows;
    if (path.endsWith('&page=2')) return batch(rows.slice(1));
    return ++passes===1 ? batch(rows) : batch(rows.slice(0,1),next(path));
  })).toThrow(/^UNSTABLE_SNAPSHOT$/);
  expect(passes).toBe(2);
  expect(readFileSync(file,'utf8')).toBe(original);
  expect(existsSync(file+'.pending')).toBe(false);
}));

test('malformed response is not a cursor identity conflict on resume',()=>{
  for (const metadata of [{id:10},{id:10,full_name:42}]) {
    const get = (path:string)=>path==='repos/org/a' ? batch(metadata) : changed(path);
    expect(()=>scan(args,prior,later,get)).toThrow(/^VALIDATION$/);
    preserves(get);
  }
  expect(()=>scan(args,prior,later,path=>path==='repos/org/a' ? batch({id:10,full_name:'org/moved'}) : changed(path))).toThrow(/^CURSOR_IDENTITY$/);
});

test('--compare retains all deltas without taking a lock or replacing the cursor',()=>temporary(file=>{
  const original = JSON.stringify(prior);
  writeFileSync(file,original);
  writeFileSync(file+'.pending','busy');
  const middle = 'c'.repeat(40);
  const text = compareFile(file,args,(path:string)=>path.includes('/commits?') ?
    batch([{sha:b,message:'private'},{sha:middle}]) : changed(path));
  const result = JSON.parse(text);
  expect(text).not.toContain('private');
  expect(result.since).toBe(start);
  expect(result.repositories[0]).toEqual({repo:'org/a',id:10,branch:'release/x',previousHead:a,head:b,
    openIssues:1,openPulls:1,commits:[b,middle],closed:[1],range:expectedRange,
    issueChanges:[{before:null,after:{number:3,updated_at:later,pr:false}}],
    pullChanges:[{before:{number:2,head:a,draft:true},after:{number:2,head:b,draft:false}}],
    updated:[1,3,4].map(number=>({number,pr:false,updated_at:later,state:number===3?'open':'closed'}))});
  expect(result.repositories[1]).toMatchObject({repo:'org/b',previousHead:null,head:null,commits:[]});
  expect(readFileSync(file,'utf8')).toBe(original);
  expect(readFileSync(file+'.pending','utf8')).toBe('busy');
}));

test('brief preserves closures, changed heads, draft flags and rewrites without advancing',()=>temporary(file=>{
  const original = JSON.stringify(prior);
  writeFileSync(file,original);
  const text = briefFile(file,args,(path:string)=>path===rangePath ? batch({...advance,status:'behind',
    merge_base_commit:{sha:b},behind_by:2,ahead_by:0,total_commits:0,commits:[]}) : changed(path));
  expect(JSON.parse(text).repositories[0]).toMatchObject({changed:[3],closed:[1],updated:[1,3,4],
    pulls:[{number:2,head:b,draft:false}],range:{rewrite:true,status:'behind'}});
  expect(readFileSync(file,'utf8')).toBe(original);
}));

test('--compare requires a valid baseline and fails closed on second-pass drift',()=>temporary(file=>{
  let calls = 0;
  const get = (path:string)=>{ calls++; return changed(path); };
  expect(()=>compareFile(file,args,get)).toThrow(/^LOCK_STORAGE$/);
  expect(existsSync(file)).toBe(false);
  writeFileSync(file,'{private');
  expect(()=>compareFile(file,args,get)).toThrow(/^VALIDATION$/);
  expect(readFileSync(file,'utf8')).toBe('{private');
  expect(calls).toBe(0);
  const original = JSON.stringify(prior);
  writeFileSync(file,original);
  let passes = 0;
  expect(()=>compareFile(file,args,(path:string)=>path===refPath && ++passes===2 ? batch(ref(a)) : changed(path)))
    .toThrow(/^UNSTABLE_SNAPSHOT$/);
  expect(passes).toBe(2);
  expect(readFileSync(file,'utf8')).toBe(original);
  expect(existsSync(file+'.pending')).toBe(false);
}));

test('backdated advance is visible in both modes even with no since commits',()=>temporary(file=>{
  const original = JSON.stringify(prior);
  writeFileSync(file,original);
  const get = (path:string)=>path.includes('/commits?') ? batch([]) : changed(path);
  const preview = JSON.parse(compareFile(file,args,get));
  expect(readFileSync(file,'utf8')).toBe(original);
  run(file,args,get);
  for (const result of [preview,JSON.parse(readFileSync(file,'utf8'))]) {
    expect(result.repositories[0]).toMatchObject({commits:[],range:expectedRange});
    expect(result.repositories[1].range).toBeNull();
  }
}));

test('baseline and unchanged head skip compare, keeping since reads',()=>{
  expect(prior.repositories[0].range).toBeNull();
  const calls:string[] = [];
  const result = scan(args,prior,later,(path:string)=>{
    calls.push(path);
    return path.includes('since=') ? batch([]) : initial(path);
  });
  expect(calls).toHaveLength(20);
  expect(calls.filter(p=>p.includes('/compare/'))).toEqual([]);
  expect(result.repositories[0].range).toBeNull();
});

test('rewinds and divergence are rewrites; only head-side commits are listed',()=>{
  for (const rewind of [true,false]) {
    const mergeBase = rewind ? b : 'c'.repeat(40);
    const status = rewind ? 'behind' : 'diverged';
    const ahead = rewind ? 0 : 1;
    const commits = rewind ? [] : [b];
    const result = scan(args,prior,later,(path:string)=>path===rangePath ? batch({...advance,status,
      merge_base_commit:{sha:mergeBase},behind_by:2,ahead_by:ahead,total_commits:ahead,commits:commits.map(sha=>commit(sha,mergeBase))}) : changed(path));
    expect(result.repositories[0].range).toEqual({...expectedRange,rewrite:true,status,mergeBase,behind:2,ahead,commits});
  }
});

const middle = 'c'.repeat(40);
const two = {...advance,total_commits:2,ahead_by:2,commits:[commit(middle,a),commit(b,middle)]};
test('compare validates numeric next links and compares page layout on both passes',()=>{
  let passes = 0;
  function get(path:string) {
    if (!path.includes('/compare/')) return changed(path);
    if (path===rangePath) {
      passes++;
      return batch({...two,commits:two.commits.slice(0,1)},next(path).replace('repos/org/a','repositories/10'));
    }
    return batch({...two,commits:two.commits.slice(1)});
  }
  expect(scan(args,prior,later,get).repositories[0].range.commits).toEqual([middle,b]);
  expect(passes).toBe(2);
  preserves(path=>path===rangePath && passes===3 ? batch(two) : get(path));
  preserves(path=>path===rangePath ? batch({...two,commits:two.commits.slice(0,1)},next(path).replace(a,b)) : get(path));
  preserves(path=>path.endsWith('&page=2') ? batch(advance) : get(path));
});

test('incomplete or contradictory comparisons never advance the checkpoint',()=>temporary(file=>{
  const original = JSON.stringify(prior);
  writeFileSync(file,original);
  for (const bad of [null,{}, {...advance,base_commit:{sha:b}}, {...advance,merge_base_commit:{sha:middle}},
    {...advance,status:'identical'}, {...advance,behind_by:1}, {...advance,total_commits:2},
    {...advance,ahead_by:'1'}, {...advance,commits:[{sha:middle}]}, {...two,commits:[{sha:b}]},
    {...two,commits:[{sha:b},{sha:b}]}, {...two,commits:[{sha:a},{sha:b}]},
    {...two,commits:[{sha:'abc'},{sha:b}]}, {...two,total_commits:2001,ahead_by:2001}]) {
    const get = (path:string)=>path===rangePath ? batch(bad) : changed(path);
    for (const fn of [compareFile,run]) {
      expect(()=>fn(file,args,get)).toThrow();
      expect(readFileSync(file,'utf8')).toBe(original);
      expect(existsSync(file+'.pending')).toBe(false);
    }
  }
}));

test('full compare page without Link is probed on both passes',()=>{
  const older = Array.from({length:100},(_,i)=>(i+1).toString(16).padStart(40,'0'));
  const calls:string[] = [];
  const result = scan(args,prior,later,(path:string)=>{
    if (!path.includes('/compare/')) return changed(path);
    calls.push(path);
    const commits = (path===rangePath ? older : [b]).map((sha,i)=>commit(sha,sha===b ? older[99]! : i ? older[i-1]! : a));
    return batch({...advance,total_commits:101,ahead_by:101,commits});
  });
  const second = rangePath.replace('&page=1','&page=2');
  expect(calls).toEqual([rangePath,second,rangePath,second]);
  expect(result.repositories[0].range.commits).toEqual([...older,b]);
  expect(result.repositories[0].commits).toEqual([b]);
});

for(const [name,commits] of Object.entries({
  'omitted linear parent':[commit(b,middle)],
  'null object ID':[commit('0'.repeat(40),a),commit(b,'0'.repeat(40))],
  'unreachable row':[commit(middle,a),commit(b,a)],
  'cycle':[commit(middle,b),commit(b,middle,a)],
  'missing parents':[{sha:b}],
})) test('range refuses '+name+' without moving either cursor',()=>temporary(file=>{
  const original=JSON.stringify(prior);
  writeFileSync(file,original);
  const get=(path:string)=>path===rangePath ? batch({...advance,total_commits:commits.length,ahead_by:commits.length,commits}) : changed(path);
  for(const fn of [compareFile,run]) {
    expect(()=>fn(file,args,get)).toThrow();
    expect(readFileSync(file,'utf8')).toBe(original);
    expect(existsSync(file+'.pending')).toBe(false);
  }
}));
test('range allows merge parents already in base history',()=>{
  const commits=[commit(middle,'d'.repeat(40)),commit(b,a,middle)];
  const get=(path:string)=>path===rangePath ? batch({...two,commits}) : changed(path);
  expect(scan(args,prior,later,get).repositories[0].range.commits).toEqual([middle,b]);
});

test('brief checks the deadline after projection without touching either file',()=>temporary(file=>{
  const original=JSON.stringify(prior);
  writeFileSync(file,original);
  writeFileSync(file+'.pending','busy');
  const now=Object.getOwnPropertyDescriptor(performance,'now');
  let calls=0, limit=Infinity;
  try {
    Object.defineProperty(performance,'now',{configurable:true,value:()=>++calls>=limit?180001:0});
    const full=JSON.parse(compareFile(file,args,changed));
    limit=calls; calls=0;
    expect(()=>briefFile(file,args,changed)).toThrow('BUDGET');
    limit=Infinity;
    const view=JSON.parse(briefFile(file,args,changed));
    expect(view.format).toBe('brief-v1');
    expect(view.since).toBe(start);
    expect(view.repositories[0].range).toEqual(full.repositories[0].range);
  } finally {
    if(now) Object.defineProperty(performance,'now',now);
    else Reflect.deleteProperty(performance,'now');
  }
  expect(readFileSync(file,'utf8')).toBe(original);
  expect(readFileSync(file+'.pending','utf8')).toBe('busy');
}));

function seedPair(file:string,seed=prior) {
  writeFileSync(file+'.seed',JSON.stringify(seed));
  paired('seed',file,['40',file+'.seed',...args]);
}
const contents = (file:string) => readFileSync(file,'utf8');
test('paired: interrupted after stage, offline resume, exact token and cutoff only',()=>temporary(file=>{
  seedPair(file);
  const base = JSON.parse(contents(file));
  paired('stage',file,['47',...args],changed);
  const saved = contents(file), state = JSON.parse(saved);
  expect(state.committed).toEqual(base.committed);
  expect(state.staged.cutoff).toBe(47);
  expect(state.staged.report.repositories[0].range).toEqual(expectedRange);
  expect(saved).not.toContain('private');
  expect(()=>paired('stage',file,['48',...args],changed)).toThrow('RECONCILIATION');
  for(const params of [[base.checksum,'47'],[state.checksum,'46'],[state.checksum,'48']]) {
    expect(()=>paired('commit',file,params)).toThrow('RECONCILIATION');
    expect(contents(file)).toBe(saved);
  }
  writeFileSync(file+'.pending','busy');
  const commit = ()=>Bun.spawnSync([process.execPath,join(import.meta.dir,'inventory.mjs'),
    '--paired','commit',file,state.checksum,'47']);
  expect(commit().exitCode).toBe(1);
  expect(contents(file+'.pending')).toBe('busy');
  expect(contents(file)).toBe(saved);
  rmSync(file+'.pending');
  expect(commit().exitCode).toBe(0);
  const done = JSON.parse(contents(file));
  expect(done.staged).toBeNull();
  expect(done.committed.sequence).toBe(47);
  expect(done.committed.inventory.start).toBe(state.staged.report.start);
  expect(done.committed.inventory.repositories[0].head).toBe(b);
  expect(commit().exitCode).toBe(1);
}));

test('paired: interrupted, incomplete and unstable scans leave the exact committed pair',()=>temporary(file=>{
  seedPair(file);
  const saved = contents(file);
  let calls=0;
  for(const get of [
    (path:string)=>{if(++calls===20) throw Error('private'); return changed(path);},
    (path:string)=>path===rangePath ? batch({...advance,commits:[]}) : changed(path),
    (path:string)=>path.includes('/pulls?') ? batch([]) : changed(path),
    (path:string)=>path.includes('state=all') ? batch([]) : changed(path),
  ]) {
    expect(()=>paired('stage',file,['41',...args],get)).toThrow();
    expect(contents(file)).toBe(saved);
    expect(existsSync(file+'.pending')).toBe(false);
  }
  let reads=0;
  expect(()=>paired('stage',file,['41',...args],(path:string)=>
    path.includes('/pulls?') && ++reads===3 ? initial(path) : changed(path))).toThrow('UNSTABLE_SNAPSHOT');
  expect(contents(file)).toBe(saved);
}));

test('paired: thread absent from open and since is not a closure',()=>temporary(file=>{
  const seed = structuredClone(prior);
  seed.repositories[0].issues.push({number:3027,updated_at:start,pr:false});
  seedPair(file,seed);
  const saved = contents(file);
  expect(()=>paired('stage',file,['45',...args],changed)).toThrow('RECONCILIATION');
  expect(contents(file)).toBe(saved);
  paired('stage',file,['45',...args],(path:string)=>{
    const result = changed(path);
    if(path.includes('org/a/issues?state=all')) result.rows.push({...issue(3027),state:'closed',updated_at:later});
    return result;
  });
  expect(JSON.parse(contents(file)).staged.report.repositories[0].closed).toEqual([1,3027]);
}));

test('paired: missing state requires explicit valid scoped seed, no fallback on corruption or contention',()=>temporary(file=>{
  let reads=0;
  const stage=(seq='41')=>paired('stage',file,[seq,...args],(path:string)=>{reads++;return changed(path);});
  expect(()=>stage()).toThrow('LOCK_STORAGE');
  expect(()=>paired('commit',file,['stale','41'])).toThrow('LOCK_STORAGE');
  const bad = structuredClone(prior);
  bad.repositories[0].pulls=[];
  expect(()=>seedPair(file,bad)).toThrow('VALIDATION');
  writeFileSync(file+'.seed',JSON.stringify(prior));
  expect(()=>paired('seed',file,['40',file+'.seed','org/b'])).toThrow('CURSOR_IDENTITY');
  expect(()=>paired('seed',file,['-1',file+'.seed',...args])).toThrow('USAGE');
  expect(existsSync(file)).toBe(false);
  seedPair(file);
  const saved = contents(file);
  expect(()=>seedPair(file)).toThrow('LOCK_STORAGE');
  expect(()=>stage('39')).toThrow('RECONCILIATION');
  writeFileSync(file+'.pending','interrupted');
  expect(()=>stage()).toThrow('LOCK_STORAGE');
  expect(contents(file+'.pending')).toBe('interrupted');
  expect(contents(file)).toBe(saved);
  rmSync(file+'.pending');
  writeFileSync(file,saved.replace('"sequence":40','"sequence":42'));
  expect(()=>stage()).toThrow('VALIDATION');
  expect(reads).toBe(0);
  rmSync(file);
  expect(()=>stage()).toThrow('LOCK_STORAGE');
  seedPair(file);
  stage();
  expect(JSON.parse(contents(file)).staged.report.since).toBe(start);
}));

test('paired: open PR updated after cutoff but missing from since blocks promotion',()=>temporary(file=>{
  seedPair(file);
  const saved = contents(file);
  const fixture = (include:boolean) => (path:string) => {
    const result = changed(path);
    if (path.includes('org/a/issues?state=open')) result.rows = result.rows.map((r:any)=>
      r.number===2 ? {...pr,updated_at:later} : r);
    if (include && path.includes('org/a/issues?state=all')) result.rows.push({...pr,updated_at:later});
    return result;
  };
  expect(()=>paired('stage',file,['45',...args],fixture(false))).toThrow('RECONCILIATION');
  expect(contents(file)).toBe(saved);
  paired('stage',file,['45',...args],fixture(true));
  const state = JSON.parse(contents(file));
  expect(state.committed.sequence).toBe(40);
  expect(state.staged.report.repositories[0].issueChanges.map((c:any)=>c.after.number)).toContain(2);
}));
