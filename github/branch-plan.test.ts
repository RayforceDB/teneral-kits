import {expect,test} from 'bun:test';
import {mkdirSync,mkdtempSync,readFileSync,rmSync,truncateSync,writeFileSync} from 'node:fs';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {driftFiles,parseInventory,parseScope,plan,planFiles,verifyFiles} from './branch-plan.mjs';

// Synthetic fixtures only: nothing here touches git, GitHub or credentials.
const h = (c:string) => c.repeat(40);
const T0 = '2027-01-01T00:00:00Z', T1 = '2027-01-01T01:00:00Z', T2 = '2027-01-01T02:00:00Z';
const repoId = 10;
const br = (name:string,sha:string,extra:any={}) => ({name,sha,protected:false,draftAncestry:'clear',...extra});
const merged = (number:number,headRef:string,headSha:string,extra:any={}) => ({number,state:'merged',draft:false,
  headRef,headSha,headRepoId:repoId,baseRef:'main',mergedAt:T0,mergeCommit:h('f'),...extra});
const open = (number:number,headRef:string,baseRef='main',extra:any={}) => ({number,state:'open',draft:false,
  headRef,headSha:h('e'),headRepoId:repoId,baseRef,mergedAt:null,mergeCommit:null,...extra});

function inventory(over:any={}) {
  return {
    format:'teneral-branch-inventory-v1', capturedAt:T1,
    repository:{fullName:'Example/Project',id:repoId,defaultBranch:'main'},
    attestation:{complete:true,branches:true,pulls:true,pullRefs:true,protection:true,deployments:true,holds:true,draftAncestry:true},
    branches:[br('main',h('9')),br('release/1.x',h('8')),br('done',h('a')),br('done-too',h('b')),
      br('moved',h('c')),br('fork-name',h('d')),br('busy',h('1')),br('stack',h('2')),br('held',h('3')),
      br('prod',h('4')),br('guarded',h('5'),{protected:true}),br('drafty',h('6'),{draftAncestry:'unverified'}),
      br('reused',h('7')),br('noref',h('c')),br('orphan',h('d'))],
    pulls:[merged(1,'done',h('a')),merged(2,'done-too',h('b'),{baseRef:'release/1.x'}),
      merged(3,'moved',h('e')),merged(4,'fork-name',h('d')),open(5,'fork-name','main',{headRepoId:99}),
      open(6,'busy'),merged(7,'stack',h('2')),open(8,'child','stack',{draft:true}),merged(9,'held',h('3')),
      merged(10,'prod',h('4')),merged(11,'guarded',h('5')),merged(12,'drafty',h('6')),
      merged(13,'reused',h('7')),merged(14,'reused',h('7')),merged(15,'noref',h('c')),merged(16,'elsewhere',h('d'),{baseRef:'dev'})],
    pullRefs:[1,2,3,4,5,6,7,8,9,10,11,12,13,14,16].map(number=>({number,sha:
      ({1:h('a'),2:h('b'),7:h('2'),9:h('3'),10:h('4'),11:h('5'),12:h('6'),13:h('7'),14:h('7')} as any)[number] ?? h('e')})),
    deploymentBranches:['prod'], holds:['held'], ...over,
  };
}
const scopeRaw = (over:any={}) => ({format:'teneral-branch-scope-v1',repository:'example/project',repositoryId:repoId,
  reviewedBy:'maintainer',reviewedAt:T0,allowedBases:['main','release/1.x'],
  branches:['done','done-too','moved','fork-name','busy','stack','held','prod','guarded','drafty','reused','noref',
    'orphan','main','gone'],...over});
const code = (fn:()=>unknown) => { try { fn(); } catch (e:any) { return e.message; } return 'none'; };

test('only unique same-repo merged, unchanged, ref-backed branches into allowed bases are candidates',()=>{
  const out = plan(parseScope(scopeRaw({allowedBases:['main','release/1.x'],branches:scopeRaw().branches.filter((b:string)=>b!=='main')})),parseInventory(inventory()));
  expect(out.candidates).toEqual([['done',h('a'),1],['done-too',h('b'),2]]);
  expect(Object.fromEntries(out.excluded)).toEqual({busy:'open-head',drafty:'draft-ancestry-unverified',
    'fork-name':'fork-or-reused-name',gone:'absent',guarded:'protected',held:'held',moved:'sha-changed',
    noref:'pull-ref-missing',orphan:'no-pr',prod:'deployment',reused:'reused-name',stack:'open-base'});
});

test('scope limits bases and branches; default branch is never a candidate',()=>{
  expect(code(()=>parseScope(scopeRaw()))).toBe('SCOPE'); // main is both base and branch
  const out = plan(parseScope(scopeRaw({allowedBases:['release/1.x'],branches:['done','done-too']})),parseInventory(inventory()));
  expect(out).toEqual({candidates:[['done-too',h('b'),2]],excluded:[['done','base-not-allowed']]});
  const def = plan(parseScope(scopeRaw({allowedBases:['release/1.x'],branches:['main']})),parseInventory(inventory()));
  expect(def.excluded).toEqual([['main','default']]);
  const inv = inventory(); inv.branches = inv.branches.filter((b:any)=>b.name!=='release/1.x');
  expect(plan(parseScope(scopeRaw({branches:['done-too']})),parseInventory(inv)).excluded).toEqual([['done-too','base-missing']]);
  const ref = inventory(); ref.pullRefs[0].sha = h('9');
  expect(plan(parseScope(scopeRaw({branches:['done']})),parseInventory(ref)).excluded).toEqual([['done','pull-ref-mismatch']]);
  expect(code(()=>plan(parseScope(scopeRaw({branches:['done'],repositoryId:11})),parseInventory(inventory())))).toBe('SCOPE');
  expect(code(()=>parseScope(scopeRaw({reviewedBy:' '})))).toBe('SCOPE');
  expect(code(()=>parseScope(scopeRaw({branches:[]})))).toBe('SCOPE');
  expect(code(()=>parseScope(scopeRaw({branches:['feat/*']})))).toBe('MALFORMED');
});

test('fails closed on incomplete, malformed or ambiguous inventories',()=>{
  const bad = (over:any) => code(()=>parseInventory(inventory(over)));
  expect(bad({attestation:{...inventory().attestation,holds:false}})).toBe('INCOMPLETE');
  expect(bad({attestation:{...inventory().attestation,complete:'yes'}})).toBe('INCOMPLETE');
  const {holds,...noHolds} = inventory();
  expect(code(()=>parseInventory(noHolds))).toBe('MALFORMED');
  expect(bad({extra:1})).toBe('MALFORMED');
  expect(bad({capturedAt:'2027-02-30T00:00:00Z'})).toBe('MALFORMED');
  expect(bad({branches:[br('main',h('9')),br('x',h('a')),br('x',h('b'))]})).toBe('AMBIGUOUS');
  expect(bad({branches:[br('dev',h('9'))]})).toBe('INCOMPLETE'); // default branch missing
  expect(bad({branches:[br('main','A'.repeat(40))]})).toBe('MALFORMED');
  expect(bad({branches:[br('main',h('9'),{draftAncestry:'maybe'})]})).toBe('MALFORMED');
  expect(bad({pulls:[merged(1,'a',h('a')),merged(1,'b',h('b'))]})).toBe('AMBIGUOUS');
  expect(bad({pulls:[merged(1,'a',h('a'),{mergeCommit:null})],pullRefs:[]})).toBe('MALFORMED');
  expect(bad({pulls:[],pullRefs:[{number:3,sha:h('a')}]})).toBe('INCOMPLETE');
  expect(bad({holds:['x','x']})).toBe('AMBIGUOUS');
});

function files(dir:string,entries:Record<string,any>) {
  const paths:Record<string,string> = {};
  for (const [name,value] of Object.entries(entries)) writeFileSync(paths[name] = join(dir,name+'.json'),
    typeof value === 'string' ? value : JSON.stringify(value));
  return paths;
}

test('plan, drift against a fresh snapshot, and verify exact survivors after cleanup',()=>{
  const dir = mkdtempSync(join(tmpdir(),'branch-plan-'));
  try {
    const scope = scopeRaw({branches:['done','done-too','orphan']});
    const fresh = inventory({capturedAt:T2});
    fresh.branches.find((b:any)=>b.name==='done-too').sha = h('c');
    const after = inventory({capturedAt:T2,branches:inventory().branches.filter((b:any)=>b.name!=='done')});
    const p = files(dir,{scope,inv:inventory(),fresh,same:inventory({capturedAt:T2}),old:inventory({capturedAt:T0}),after});
    const result = planFiles(p.scope,p.inv);
    expect(result).toMatchObject({format:'teneral-branch-plan-v1',authorization:'none',repository:'example/project',
      candidates:[['done',h('a'),1],['done-too',h('b'),2]],excluded:[['orphan','no-pr']]});
    writeFileSync(p.plan = join(dir,'plan.json'),JSON.stringify(result));

    expect(driftFiles(p.scope,p.plan,p.same)).toMatchObject({ok:true,drifted:[]});
    expect(driftFiles(p.scope,p.plan,p.fresh)).toMatchObject({ok:false,unchanged:[['done',h('a'),1]],
      drifted:[['done-too',h('b'),2,'sha-changed']]});
    expect(code(()=>driftFiles(p.scope,p.plan,p.old))).toBe('STALE');
    expect(code(()=>driftFiles(p.scope,p.plan,p.inv))).toBe('STALE');
    const other = files(dir,{scope2:scopeRaw({branches:['done']})});
    expect(code(()=>driftFiles(other.scope2,p.plan,p.same))).toBe('SCOPE');

    // Cleanup removed only `done`: `done-too` is still present, so verification must not pass.
    const partial = verifyFiles(p.scope,p.plan,p.inv,p.after);
    expect(partial).toMatchObject({ok:false,removed:['done'],problems:[['done-too','still-present']],pullRefs:[]});
    // A plan for only `done` (its own reviewed scope) verifies cleanly.
    const s1 = files(dir,{scope1:scopeRaw({branches:['done','orphan']})});
    writeFileSync(p.plan1 = join(dir,'plan1.json'),JSON.stringify(planFiles(s1.scope1,p.inv)));
    expect(verifyFiles(s1.scope1,p.plan1,p.inv,p.after)).toEqual({format:'teneral-branch-verify-v1',authorization:'none',
      ok:true,removed:['done'],drifted:[],problems:[],pullRefs:[],moved:[]});
    const lost = inventory({capturedAt:T2,branches:inventory().branches.filter((b:any)=>!['done','orphan'].includes(b.name)),
      pullRefs:inventory().pullRefs.filter((r:any)=>r.number!==1)});
    lost.branches.push(br('surprise',h('1')));
    lost.branches.find((b:any)=>b.name==='main').sha = h('8');
    const q = files(dir,{lost});
    expect(verifyFiles(s1.scope1,p.plan1,p.inv,q.lost)).toEqual({format:'teneral-branch-verify-v1',authorization:'none',
      ok:false,removed:['done'],drifted:[],problems:[['orphan','missing-survivor'],['surprise','unexpected-branch']],pullRefs:[[1,'missing']],moved:['main']});
    expect(code(()=>verifyFiles(s1.scope1,p.plan1,p.fresh,p.inv))).toBe('STALE');
    expect(code(()=>verifyFiles(p.scope,p.plan1,p.inv,p.after))).toBe('SCOPE'); // scope digest differs
    const tampered = files(dir,{t:{...result,authorization:'granted'}});
    expect(code(()=>verifyFiles(p.scope,tampered.t,p.inv,p.after))).toBe('MALFORMED');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('CLI prints JSON, exits 1 on drift and 2 with a fixed code on bad input',()=>{
  const dir = mkdtempSync(join(tmpdir(),'branch-plan-cli-'));
  const bin = join(import.meta.dir,'bin/teneral-github-branch-plan');
  const run = (...args:string[]) => Bun.spawnSync([bin,...args],{cwd:dir,env:{PATH:process.env.PATH!}});
  try {
    const p = files(dir,{scope:scopeRaw({branches:['done']}),inv:inventory(),
      gone:inventory({capturedAt:T2,branches:inventory().branches.filter((b:any)=>b.name!=='done')}),junk:'{"secret": tok'});
    const ok = run('plan',p.scope,p.inv);
    expect(ok.exitCode).toBe(0);
    expect(JSON.parse(ok.stdout.toString()).candidates).toEqual([['done',h('a'),1]]);
    writeFileSync(join(dir,'plan.json'),ok.stdout);
    const drift = run('drift',p.scope,join(dir,'plan.json'),p.gone);
    expect(drift.exitCode).toBe(1);
    expect(JSON.parse(drift.stdout.toString()).drifted).toEqual([['done',h('a'),1,'absent']]);
    const verified = run('verify',p.scope,join(dir,'plan.json'),p.inv,p.gone);
    expect(verified.exitCode).toBe(0);
    expect(JSON.parse(verified.stdout.toString())).toMatchObject({authorization:'none',ok:true});
    expect(run('verify',join(dir,'plan.json'),p.inv,p.gone).stderr.toString()).toContain('[USAGE]');
    const bad = run('plan',p.scope,p.junk);
    expect(bad.exitCode).toBe(2);
    expect(bad.stdout.toString()).toBe('');
    expect(bad.stderr.toString()).toBe('branch-plan failed [MALFORMED]; no plan produced.\n');
    expect(run('plan',p.scope).stderr.toString()).toContain('[USAGE]');
    expect(run('plan',p.scope,join(dir,'missing.json')).stderr.toString()).toContain('[READ]');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('review regressions: verify re-checks eligibility against BEFORE',()=>{
  const dir = mkdtempSync(join(tmpdir(),'branch-plan-re-'));
  try {
    const p = files(dir,{scope:scopeRaw({branches:['done','orphan']}),inv:inventory()});
    const planned = planFiles(p.scope,p.inv);
    writeFileSync(p.plan = join(dir,'plan.json'),JSON.stringify(planned));
    const gone = (inv:any) => ({...inv,capturedAt:T2,branches:inv.branches.filter((b:any)=>b.name!=='done')});
    const verify = (before:any,after:any=gone(before)) => {
      const f = files(dir,{before,after});
      return verifyFiles(p.scope,p.plan,f.before,f.after);
    };
    const newer = (edit:(inv:any)=>void) => { const inv = inventory({capturedAt:'2027-01-01T01:30:00Z'}); edit(inv); return inv; };
    const doneOf = (inv:any) => inv.branches.find((b:any)=>b.name==='done');
    // Eligibility changed between plan and the snapshot the cleanup acted on: verification fails.
    const cases:[string,(inv:any)=>void][] = [
      ['protected',inv=>{ doneOf(inv).protected = true; }],
      ['held',inv=>{ inv.holds.push('done'); }],
      ['deployment',inv=>{ inv.deploymentBranches.push('done'); }],
      ['draft-ancestry-dependent',inv=>{ doneOf(inv).draftAncestry = 'dependent'; }],
      ['open-base',inv=>{ inv.pulls.push(open(40,'topic','done')); }],
      ['pull-ref-missing',inv=>{ inv.pullRefs = inv.pullRefs.filter((r:any)=>r.number!==1); }],
      ['pull-ref-mismatch',inv=>{ inv.pullRefs.find((r:any)=>r.number===1).sha = h('9'); }],
      ['pr-changed',inv=>{ const pr = inv.pulls.find((x:any)=>x.number===1); pr.number = 41;
        inv.pullRefs.find((r:any)=>r.number===1).number = 41; }],
    ];
    for (const [reason,edit] of cases) {
      const out = verify(newer(edit));
      expect(out.ok).toBe(false);
      expect(out.drifted).toEqual([['done',h('a'),1,reason]]);
    }
    expect(verify(newer(()=>{})).ok).toBe(true);
    // Same capture time as the plan: only the plan's own inventory bytes are accepted.
    expect(verify(inventory()).ok).toBe(true);
    const sameTime = inventory(); doneOf(sameTime).protected = true;
    expect(code(()=>verify(sameTime))).toBe('STALE');
    expect(code(()=>verify(inventory({capturedAt:T0})))).toBe('STALE');
    // The plan's own inventory must reproduce the plan exactly.
    const edited = files(dir,{e:{...planned,excluded:[['orphan','held']]}});
    const f = files(dir,{before:inventory(),after:gone(inventory())});
    expect(code(()=>verifyFiles(p.scope,edited.e,f.before,f.after))).toBe('MALFORMED');
    // Tuples outside the reviewed scope are refused outright.
    const outside = files(dir,{o:{...planned,excluded:[...planned.excluded,['busy','open-head']]}});
    expect(code(()=>verifyFiles(p.scope,outside.o,f.before,f.after))).toBe('SCOPE');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('review regressions: malformed plans, merge times and oversized reads fail closed',()=>{
  const dir = mkdtempSync(join(tmpdir(),'branch-plan-bad-'));
  try {
    const p = files(dir,{scope:scopeRaw({branches:['done','orphan']}),inv:inventory(),fresh:inventory({capturedAt:T2})});
    const planned = planFiles(p.scope,p.inv);
    const drift = (over:any) => { const f = files(dir,{plan:{...planned,...over}}); return code(()=>driftFiles(p.scope,f.plan,p.fresh)); };
    expect(drift({})).toBe('none');
    expect(drift({excluded:null})).toBe('MALFORMED');
    expect(drift({excluded:[null]})).toBe('MALFORMED');
    expect(drift({excluded:[['orphan']]})).toBe('MALFORMED');
    expect(drift({excluded:[['orphan','no-pr','x']]})).toBe('MALFORMED');
    expect(drift({excluded:[['orphan','fine']]})).toBe('MALFORMED');
    expect(drift({excluded:[[null,'no-pr']]})).toBe('MALFORMED');
    expect(drift({candidates:[null]})).toBe('MALFORMED');
    expect(drift({candidates:[['done',h('a'),null]]})).toBe('MALFORMED');
    expect(drift({excluded:[['done','no-pr']]})).toBe('AMBIGUOUS'); // overlaps a candidate
    expect(drift({excluded:[['orphan','no-pr'],['orphan','held']]})).toBe('AMBIGUOUS');
    expect(drift({inventorySha256:[planned.inventorySha256]})).toBe('MALFORMED');
    expect(drift({scopeSha256:[planned.scopeSha256]})).toBe('MALFORMED');
    expect(drift({authorization:null})).toBe('MALFORMED');
    // A merge recorded after the snapshot's own capture time.
    expect(code(()=>parseInventory(inventory({capturedAt:T0,
      pulls:[merged(1,'a',h('a'),{mergedAt:T1})],pullRefs:[]})))).toBe('MALFORMED');
    expect(code(()=>parseInventory(inventory({pulls:[merged(1,'a',h('a'),{mergedAt:T1})],pullRefs:[]})))).toBe('none');
    // Size is refused from fstat before any read: a sparse 9 MiB file and a directory.
    truncateSync(p.fresh,9*1024*1024);
    expect(code(()=>planFiles(p.scope,p.fresh))).toBe('READ');
    mkdirSync(join(dir,'d'));
    expect(code(()=>planFiles(p.scope,join(dir,'d')))).toBe('READ');
  } finally { rmSync(dir,{recursive:true,force:true}); }
});

test('module stays offline: no subprocess, network or write APIs',()=>{
  const source = readFileSync(join(import.meta.dir,'branch-plan.mjs'),'utf8');
  const imports = [...source.matchAll(/from '([^']+)'/g)].map(m=>m[1]);
  expect(imports.sort()).toEqual(['node:crypto','node:fs']);
  expect(source).not.toMatch(/child_process|fetch\(|Bun\.spawn|readFileSync|writeFileSync|unlinkSync|process\.env/);
  // The wrapper is one exec of bun on the module, nothing else.
  expect(readFileSync(join(import.meta.dir,'bin/teneral-github-branch-plan'),'utf8'))
    .toBe('#!/bin/sh\nexec bun "$(dirname "$0")/../branch-plan.mjs" "$@"\n');
});
