import {expect,test} from 'bun:test';
import {copyFileSync,mkdirSync,mkdtempSync,readFileSync,rmSync,writeFileSync,existsSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {compareFile,run,scan} from './actions.mjs';

const args = ['org/a'], start = '2025-02-01T00:00:00Z', later = '2025-02-02T00:00:00Z';
const batch = (rows:any,next:string|null=null) => ({rows,next});
function item(id:number,created_at=start) {
  return {id,repository:{id:42},created_at,updated_at:created_at,run_attempt:1,
    status:'completed',conclusion:'success',display_title:'secret'};
}
function api(rows:any[],calls:string[]=[]) {
  return (path:string) => {
    calls.push(path);
    if (path === 'repos/org/a') return batch({full_name:'Org/A',id:42});
    if (!path.includes('?')) return batch(rows.find(r => path === `repos/org/a/actions/runs/${r.id}`));
    const q = new URLSearchParams(path.split('?')[1]);
    const [lo,hi] = q.get('created')!.split('..');
    const end = Number(q.get('page'))*100;
    const all = rows.filter(r => lo <= r.created_at && r.created_at <= hi);
    const next = end < all.length ? 'https://api.github.com/'+path.replace('repos/org/a','repositories/42')
      .replace(/&page=\d+$/,`&page=${end/100+1}`) : null;
    return batch({total_count:all.length,workflow_runs:all.slice(end-100,end)},next);
  };
}

test('baseline, rerun with skipped attempts, then late completion outside creation horizon',() => {
  const old = {...item(1,'2025-01-01T00:00:00Z'),status:'queued',conclusion:null};
  const first = scan(args,undefined,start,api([old,item(2)]));
  expect(first.baseline).toBe(true);
  expect(first.repositories[0].new).toEqual([]);
  const rerun = {...item(2),run_attempt:4,updated_at:later};
  const second = scan(args,first,later,api([old,rerun,item(3)]));
  expect(second.from).toBe(old.created_at);
  expect(second.repositories[0]).toMatchObject({new:[3],unfinished:[1],attemptJumps:[{id:2,from:1,to:4}]});
  const calls:string[] = [];
  const third = scan(args,second,'2025-02-03T00:00:00Z',api([{...item(1,old.created_at),updated_at:later},rerun,item(3)],calls));
  expect(calls.filter(p => p.endsWith('/runs/1'))).toHaveLength(2);
  expect(() => scan(args,second,third.start,api([rerun,item(3)]))).toThrow();
  expect(third.repositories[0]).toMatchObject({unfinished:[],changed:[{id:1}]});
  expect(JSON.stringify(third)).not.toContain('secret');
});

test('splits 2500 runs across inclusive seconds and follows validated numeric pagination',() => {
  const rows = Array.from({length:2500},(_,i) => item(i+1,new Date(Date.parse(start)-i*1000000).toISOString().replace('.000Z','Z')));
  const calls:string[] = [];
  expect(scan(args,undefined,start,api(rows,calls)).repositories[0].count).toBe(2500);
  expect(calls.length).toBeLessThan(90);
  expect(calls.some(p => p.endsWith('&page=6'))).toBe(true);
  expect(() => scan(args,undefined,start,api(rows.slice(0,901).map(r => item(r.id))))).toThrow('BUDGET');
});

test('rejects short, duplicate, inconsistent pages, wrong next and wrong run repository',() => {
  const rows = Array.from({length:101},(_,i) => item(i+1));
  for (const change of [
    (r:any) => r.rows.workflow_runs.pop(),
    (r:any) => r.rows.workflow_runs[0] = item(101),
    (r:any) => r.rows.total_count++,
    (r:any) => r.next = r.next.replace('42/','43/'),
    (r:any) => r.rows.workflow_runs[0] = {...item(1),repository:{id:43}},
  ]) expect(() => scan(args,undefined,start,(path:string) => {
    const r = api(rows)(path);
    if (r.next) change(r);
    return r;
  })).toThrow();
});

test('explicit creation, read-only comparison and atomic failure including unstable passes and exhausted budget',() => {
  const dir = mkdtempSync(join(tmpdir(),'actions-')), file = join(dir,'cursor');
  try {
    expect(() => run(file,args,api([]))).toThrow('LOCK_STORAGE');
    run(file,args,api([]),true);
    expect(() => run(file,args,api([]),true)).toThrow('LOCK_STORAGE');
    const text = JSON.stringify(scan(args,undefined,start,api([item(1)])));
    writeFileSync(file,text);
    expect(JSON.parse(compareFile(file,args,api([item(1),item(2)]))).repositories[0].new).toEqual([2]);
    expect(() => run(file,args,api([]))).toThrow('RECONCILIATION');
    expect(() => run(file,args,() => {throw Error('https://secret');})).toThrow(/^REQUEST$/);
    let pass = 0;
    expect(() => run(file,args,(path:string) => {
      if (!path.includes('?')) pass++;
      return api([{...item(1),run_attempt:pass}])(path);
    })).toThrow('UNSTABLE_SNAPSHOT');
    expect(() => run(file,args,api(Array(10001).fill(item(1))))).toThrow('BUDGET');
    expect(readFileSync(file,'utf8')).toBe(text);
    expect(existsSync(file+'.pending')).toBe(false);
    run(file,args,api([item(1)]));
    expect(JSON.parse(readFileSync(file,'utf8')).since).toBe(start);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('requires complete checkpoint timing and checksum before any request',() => {
  const first = scan(args,undefined,start,api([item(1)]));
  const second = scan(args,first,later,api([item(1)]));
  const calls:string[] = [];
  const resume = (cursor:any) => scan(args,cursor,'2025-02-03T00:00:00Z',api([],calls));
  for (const cursor of [
    {...first,baseline:undefined}, {...first,baseline:false}, {...first,since:start},
    {...first,start:'2025-02-30T00:00:00Z'}, {...first,from:start},
    {...second,baseline:true}, {...second,since:null}, {...second,since:later},
    {...second,since:'2025-01-31T00:00:00Z'}, {...second,from:undefined},
  ]) expect(() => resume(cursor)).toThrow('CURSOR_TIMESTAMP');
  expect(() => resume({...second,checksum:undefined})).toThrow('VALIDATION');
  second.repositories[0].runs[0].run_attempt++;
  expect(() => resume(second)).toThrow('VALIDATION');
  expect(calls).toEqual([]);
});

test('requires exactly one next query on nonterminal pages and stops at full last pages',() => {
  for (const count of [100,200]) {
    const calls:string[] = [];
    const rows = Array.from({length:count},(_,i) => item(i+1));
    scan(args,undefined,start,api(rows,calls));
    expect(calls).toHaveLength(2*(1+count/100));
    for (const suffix of ['?', '?ignored', '&', '&&']) {
      const get = api(rows);
      expect(() => scan(args,undefined,start,(path:string) => {
        const r = get(path);
        if (r.next) r.next += suffix;
        else if (path.includes('?')) r.next = 'https://api.github.com/'+path;
        return r;
      })).toThrow('VALIDATION');
    }
  }
  for (const count of [101,901]) {
    const get = api(Array.from({length:count},(_,i) => item(i+1)));
    expect(() => scan(args,undefined,start,(path:string) => ({...get(path),next:null}))).toThrow('VALIDATION');
  }
});

test('capped parent and both capped children propagate verified totals within request budget',() => {
  const rows = Array.from({length:5600},(_,i) => item(i+1,
    new Date(Date.parse(start)-i*475000).toISOString().replace('.000Z','Z')));
  function capped(count:number,rootTotal=2500,alterSample=false,calls:string[]=[]) {
    const get = api(rows.slice(0,count),calls);
    return (path:string) => {
      const result = get(path);
      if (path.includes('?')) {
        const page = result.rows;
        if (page.total_count === count) {
          page.total_count = rootTotal;
          if (alterSample) page.workflow_runs[0] = {...page.workflow_runs[0],run_attempt:2};
        } else page.total_count = Math.min(2500,page.total_count);
      }
      return result;
    };
  }
  const calls:string[] = [];
  expect(scan(args,undefined,start,capped(5600,2500,false,calls)).repositories[0].count).toBe(5600);
  expect(calls.length).toBeLessThanOrEqual(200);
  expect(scan(args,undefined,start,capped(5600,5600)).repositories[0].count).toBe(5600);
  expect(() => scan(args,undefined,start,capped(5600,5599))).toThrow('RECONCILIATION');
  expect(() => scan(args,undefined,start,capped(2499))).toThrow('RECONCILIATION');
  expect(() => scan(args,undefined,start,capped(5600,2500,true))).toThrow('RECONCILIATION');
});

test('baseline cannot replace a destination created during collection',() => {
  const dir = mkdtempSync(join(tmpdir(),'actions-')), file = join(dir,'cursor');
  try {
    const get = api([]);
    expect(() => run(file,args,(path:string) => {
      if (!existsSync(file)) writeFileSync(file,'concurrent',{flag:'wx'});
      return get(path);
    },true)).toThrow('LOCK_STORAGE');
    expect(readFileSync(file,'utf8')).toBe('concurrent');
    expect(existsSync(file+'.pending')).toBe(false);
    rmSync(file);
    run(file,args,get,true);
    expect(JSON.parse(readFileSync(file,'utf8')).baseline).toBe(true);
    expect(existsSync(file+'.pending')).toBe(false);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('request budget still binds below retention limit',() => {
  const calls:string[] = [];
  const rows = Array.from({length:9500},(_,i) => item(i+1,
    new Date(Date.parse(start)-i*280000).toISOString().replace('.000Z','Z')));
  expect(() => scan(args,undefined,start,api(rows,calls))).toThrow('BUDGET');
  expect(calls).toHaveLength(100);
});

test('long gap retains a completed run rerun near the previous scan and covers the gap',() => {
  const old = item(1,'2025-01-03T00:00:00Z');
  const previous = scan(args,undefined,start,api([old]));
  const rerun = {...old,run_attempt:2,updated_at:later};
  const result = scan(args,previous,'2025-06-01T00:00:00Z',api([rerun,item(2,'2025-03-01T00:00:00Z')]));
  expect(result.from).toBe('2025-01-01T00:00:00Z');
  expect(result.repositories[0]).toMatchObject({new:[2],changed:[{id:1,before:{run_attempt:1}}]});
});

test('100 requests per pass fit; deadline and request failures preserve the checkpoint',() => {
  const dir = mkdtempSync(join(tmpdir(),'actions-')), file = join(dir,'cursor');
  const now = performance.now;
  let elapsed = 0;
  try {
    performance.now = () => elapsed;
    const rows = Array.from({length:99},(_,i) => ({...item(i+1,'2025-01-01T00:00:00Z'),status:'queued',conclusion:null}));
    function checkpoint(count:number) {
      const cursor = scan(args,undefined,start,api(rows.slice(0,count)));
      writeFileSync(file,JSON.stringify(scan(args,cursor,later,api(rows.slice(0,count)))));
      return readFileSync(file,'utf8');
    }
    checkpoint(98);
    const calls:string[] = [], get = api(rows,calls);
    expect(JSON.parse(compareFile(file,args,(path:string) => {
      elapsed += 2900;
      return get(path);
    })).repositories[0].count).toBe(98);
    expect(calls).toHaveLength(200);
    let n = 0;
    expect(() => run(file,args,(path:string,timeout:number) => {
      if (++n === 32) {
        expect(timeout).toBe(11000);
        elapsed += timeout;
        throw Error("deadline");
      }
      elapsed += 19000;
      return get(path);
    })).toThrow("BUDGET");
    expect(n).toBe(32);
    const text = checkpoint(99);
    calls.length = 0;
    expect(() => run(file,args,get)).toThrow('BUDGET');
    expect(calls).toHaveLength(100);
    for (const [delay,code] of [[20000,'REQUEST'],[600000,'BUDGET']] as const) {
      expect(() => run(file,args,() => {
        elapsed += delay;
        throw Object.assign(Error('secret'),{code:'ETIMEDOUT'});
      })).toThrow(new RegExp(`^${code}$`));
    }
    expect(readFileSync(file,'utf8')).toBe(text);
    expect(existsSync(file+'.pending')).toBe(false);
  } finally {
    performance.now = now;
    rmSync(dir,{recursive:true,force:true});
  }
});

test('CLI reports only local request and timing diagnostics on transport failure',() => {
  const dir = mkdtempSync(join(tmpdir(),'actions-'));
  try {
    copyFileSync(join(import.meta.dir,'actions.mjs'),join(dir,'actions.mjs'));
    mkdirSync(join(dir,'bin'));
    writeFileSync(join(dir,'bin/gh'),'#!/bin/sh\necho secret\necho secret >&2\nexit 1\n',{mode:0o700});
    const result = Bun.spawnSync([process.execPath,'actions.mjs','--baseline','cursor',...args],{cwd:dir});
    expect(result.exitCode).toBe(1);
    expect(result.stdout.toString()).toBe('');
    expect(result.stderr.toString()).toMatch(/^Actions failed \[REQUEST\]; no checkpoint advanced\. requests=1 elapsedMs=\d+\n$/);
    expect(existsSync(join(dir,'cursor'))).toBe(false);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

const weekly = ['--week','2025-01-27',...args];
const monday = '2025-01-27T00:00:00Z', sunday = '2025-02-02T23:59:59Z', nextMonday = '2025-02-03T00:00:00Z';
test('partial weeks abut at UTC midnight, clip at start and retain old reruns and unfinished runs',() => {
  const queued = {...item(1,monday),status:'queued',conclusion:null};
  const rows = [item(9,'2025-01-26T23:59:59Z'),queued,item(2),item(3,sunday),item(4,nextMonday)];
  const first = scan(weekly,undefined,start,api(rows));
  expect(first).toMatchObject({kind:'actions-week',partial:true,week:weekly[1],from:monday,through:start});
  expect(first.repositories[0]).toMatchObject({count:2,new:[],unfinished:[1]});
  const closed = scan(weekly,first,nextMonday,api(rows));
  expect(closed.through).toBe(sunday);
  expect(closed.repositories[0]).toMatchObject({count:3,new:[3]});
  const next = scan(['--week','2025-02-03',...args],undefined,nextMonday,api(rows));
  expect(next).toMatchObject({from:nextMonday,through:nextMonday});
  expect(next.repositories[0].runs.map(r => r.id)).toEqual([4]);
  const after = '2025-06-01T00:00:00Z';
  rows[2] = {...item(2),run_attempt:3,updated_at:after};
  const old = scan(weekly,closed,after,api(rows));
  expect(old).toMatchObject({from:monday,through:sunday});
  expect(old.repositories[0]).toMatchObject({count:3,unfinished:[1],attemptJumps:[{id:2,from:1,to:3}]});
});

test('invalid weeks and inconsistent checkpoint scopes fail before GET',() => {
  const calls:string[] = [], get = api([],calls);
  for (const date of ['2025-01-28','2025-02-03','2025-02-31','2025-1-27',''])
    expect(() => scan(['--week',date,...args],undefined,start,get)).toThrow('USAGE');
  expect(() => scan([...weekly,'org/b'],undefined,start,get)).toThrow('USAGE');
  const full = scan(args,undefined,start,api([]));
  const partial = scan(weekly,undefined,start,api([]));
  expect(() => scan(weekly,full,later,get)).toThrow('CURSOR_IDENTITY');
  for (const other of [args,['--week','2025-01-20',...args],['--week',weekly[1],'org/b']])
    expect(() => scan(other,partial,later,get)).toThrow('CURSOR_IDENTITY');
  for (const edit of [{through:sunday},{from:start},{partial:false},{week:undefined}])
    expect(() => scan(weekly,{...partial,...edit},later,get)).toThrow();
  expect(calls).toEqual([]);
});

test('weekly compare is read-only and failed updates preserve the partial checkpoint',() => {
  const dir = mkdtempSync(join(tmpdir(),'actions-')), file = join(dir,'cursor');
  try {
    const text = JSON.stringify(scan(weekly,undefined,start,api([item(1)])));
    writeFileSync(file,text);
    const rows = [item(1),item(2,sunday)];
    const result = JSON.parse(compareFile(file,weekly,api(rows)));
    expect(result).toMatchObject({kind:'actions-week',partial:true,week:weekly[1],from:monday,through:sunday});
    expect(result.repositories[0].runs.map((r:any) => r.id)).toEqual([2]);
    expect(result.checksum).toBeUndefined();
    expect(() => run(file,args,api(rows))).toThrow('CURSOR_IDENTITY');
    expect(() => run(file,weekly,api([]))).toThrow('RECONCILIATION');
    expect(readFileSync(file,'utf8')).toBe(text);
    expect(existsSync(file+'.pending')).toBe(false);
    run(file,weekly,api(rows));
    expect(JSON.parse(readFileSync(file,'utf8'))).toMatchObject({since:start,through:sunday,partial:true});
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('terminal runs cannot return to queued without another attempt',() => {
  const first = scan(args,undefined,start,api([item(1)]));
  const queued = {...item(1),status:'queued',conclusion:null};
  expect(() => scan(args,first,later,api([queued]))).toThrow();
  expect(scan(args,first,later,api([{...queued,run_attempt:2}])).repositories[0].unfinished).toEqual([1]);
});
