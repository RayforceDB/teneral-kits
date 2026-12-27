import {expect,test} from 'bun:test';
import kit,{inspect} from './pr-snapshot.mjs';

const head='a'.repeat(40), live='b'.repeat(40), old='c'.repeat(40), tree='d'.repeat(40);
const args={repo:'example/project',pr:7,reviewedSha:head,requiredChecks:['CI'],integrationEvidence:true};
function commit(oid:string,...parents:string[]) {
  return {oid,tree:{oid:tree},parents:{totalCount:parents.length,pageInfo:{hasNextPage:false},nodes:parents.map(oid=>({oid}))}};
}
function fixture(){
  const contexts={nodes:[{__typename:'CheckRun',name:'CI',status:'COMPLETED',conclusion:'SUCCESS'}],pageInfo:{hasNextPage:false}};
  const p:any={number:7,headRepository:{nameWithOwner:'fork/project',databaseId:20},headRefOid:head,
    state:'OPEN',isDraft:false,mergeable:'MERGEABLE',mergeStateStatus:'CLEAN',reviewDecision:'APPROVED',
    commits:{nodes:[{commit:{oid:head,statusCheckRollup:{contexts}}}]},
    mergeCommit:null,closingIssuesReferences:{nodes:[],totalCount:0,pageInfo:{hasNextPage:false}},
    baseRefName:'main',baseRefOid:live,baseRef:{target:{oid:live}},potentialMergeCommit:commit('e'.repeat(40),live,head),
    mergeQueueEntry:{id:'MQE_1',position:2,state:'AWAITING_CHECKS',baseCommit:{oid:old},headCommit:commit('f'.repeat(40),old)}};
  const repository={nameWithOwner:args.repo,databaseId:10,pullRequest:p};
  const calls:string[][]=[];
  const read=async(argv:string[])=>{
    calls.push(argv);
    if(argv[3]==='graphql') return {data:{repository}};
    if(argv[5].includes('/jobs?')) return {total_count:1,jobs:[{id:1,name:'CI',run_id:42,run_attempt:1,head_sha:head,
      status:'completed',conclusion:'success',runner_id:1,runner_name:'worker',stepCount:1}]};
    return {id:42,run_attempt:1,status:'completed',conclusion:'success',head_sha:head,updated_at:'2025-01-01T00:00:00Z',
      repository:args.repo,head_repository:'fork/project',baseId:10,headId:20,
      pull_requests:[{number:7,sha:head,baseId:10,headId:20}]};
  };
  return {p,repository,calls,read};
}

test('integration is boolean and opt-in; disabled retains single-read clean snapshot',async()=>{
  const f=fixture();
  expect(kit({core:{}}).tools[0].spec.parameters.properties.integrationEvidence).toEqual({type:'boolean'});
  for(const integrationEvidence of ['true',1,null]) await expect(inspect({...args,integrationEvidence},f.read)).rejects.toThrow();
  const result=await inspect({...args,integrationEvidence:false},f.read);
  expect(result.status).toBe('clean');expect(result.integration).toBeUndefined();
  expect(f.calls).toHaveLength(1);expect(f.calls[0][5]).not.toContain('potentialMergeCommit');
});
test('old base metadata does not imply stale merge parents; queue commit has independent topology',async()=>{
  const f=fixture(); f.p.baseRefOid=old;
  const result=await inspect(args,f.read);
  expect(f.calls).toHaveLength(2); expect(f.calls[1]).toEqual(f.calls[0]);
  for(const field of ['baseRefName','baseRefOid','potentialMergeCommit','tree','parents','totalCount','baseCommit','headCommit']) expect(f.calls[0][5]).toContain(field);
  expect(result).toMatchObject({status:'observed',rollupStatus:'clean',baseSha:live,queuePosition:2,integration:{
    baseRefName:'main',baseRefOid:old,liveBaseOid:live,baseMetadata:'stale',potentialMergeParents:'match',
    potentialMergeCommit:{oid:'e'.repeat(40),treeOid:tree,parents:[live,head]},
    mergeQueueEntry:{id:'MQE_1',position:2,state:'AWAITING_CHECKS',baseCommitOid:old,headCommit:{oid:'f'.repeat(40),treeOid:tree,parents:[old]}}}});
  expect(result.ci).toBeUndefined();
});
test('actual parent comparison uses exactly [live tip, reviewed head] in order',async()=>{
  for(const parents of [[old,head],[live,old],[head,live],[live,head,old]]){
    const f=fixture();f.p.potentialMergeCommit=commit('e'.repeat(40),...parents);
    expect(await inspect(args,f.read)).toMatchObject({status:'observed',integration:{baseMetadata:'match',potentialMergeParents:'mismatch',potentialMergeCommit:{parents}}});
  }
});
test('nullable commits and queue are unavailable, not malformed',async()=>{
  const f=fixture(); f.p.potentialMergeCommit=null;f.p.mergeQueueEntry.headCommit=null;f.p.mergeQueueEntry.baseCommit=null;
  expect(await inspect(args,f.read)).toMatchObject({status:'observed',integration:{potentialMergeParents:'unavailable',potentialMergeCommit:null,mergeQueueEntry:{headCommit:null,baseCommitOid:null}}});
  f.p.mergeQueueEntry=null;f.p.baseRef=null;
  expect(await inspect(args,f.read)).toMatchObject({status:'observed',baseSha:null,queuePosition:null,integration:{baseMetadata:'unavailable',mergeQueueEntry:null}});
});
test('same-position queue rebuild or changed base invalidates the entire observation',async()=>{
  for(const change of [(p:any)=>p.mergeQueueEntry.headCommit.oid=old,(p:any)=>p.mergeQueueEntry.id='MQE_2',(p:any)=>p.baseRef.target.oid=old]){
    const f=fixture();
    const result=await inspect(args,async(argv:string[])=>{if(f.calls.length) change(f.p);return f.read(argv)});
    expect(result.status).toBe('unknown');expect(result.integration).toBeUndefined();
  }
});
test('reject missing, malformed, overlong and truncated evidence',async()=>{
  for(const change of [p=>delete p.potentialMergeCommit,p=>p.potentialMergeCommit.parents.pageInfo.hasNextPage=true,
    p=>p.potentialMergeCommit.parents.totalCount++,p=>p.mergeQueueEntry.headCommit.parents.nodes[0]=null,
    p=>delete p.baseRef.target,p=>delete p.mergeQueueEntry.baseCommit,p=>p.mergeQueueEntry.state='',
    p=>p.mergeQueueEntry.headCommit.tree.oid='abc',p=>p.baseRefName='x'.repeat(20000),p=>p.baseRefOid=[old]] as ((p:any)=>unknown)[]){
    const f=fixture();change(f.p);expect((await inspect(args,f.read)).status).toBe('unknown');
  }
});
test('combined fork evidence shares the two GraphQL reads and binds both REST IDs',async()=>{
  for(const mismatch of ['','base','head']){
    const f=fixture();if(mismatch==='base') f.repository.databaseId++;if(mismatch==='head') f.p.headRepository.databaseId++;
    const r=await inspect({...args,ciRunId:42},f.read);
    if(mismatch){expect(r.status).toBe('unknown');expect(r.ci).toBeUndefined();expect(r.integration).toBeUndefined();continue}
    expect(r).toMatchObject({status:'observed',ci:{runId:42},integration:{potentialMergeParents:'match'}});
    expect(f.calls.filter(a=>a[3]==='graphql')).toHaveLength(2);
    expect(f.calls[0][5].match(/databaseId/g)).toHaveLength(2);expect(f.calls.at(-1)).toEqual(f.calls[0]);
  }
});
test('no integration fields escape on an incomplete rollup, changed head or oversized result',async()=>{
  const f=fixture();f.p.headRefOid=old;
  expect((await inspect(args,f.read)).status).toBe('changed-head');
  f.p.headRefOid=head;
  const page=f.p.commits.nodes[0].commit.statusCheckRollup.contexts.pageInfo;
  page.hasNextPage=true;
  const partial=await inspect(args,f.read);
  expect(partial.status).toBe('unknown');expect(partial.integration).toBeUndefined();
  page.hasNextPage=false;
  const requiredChecks=Array.from({length:100},(_,i)=>'check'.repeat(31)+i);
  const large=await inspect({...args,requiredChecks},f.read);
  expect(large.status).toBe('unknown');expect(large.integration).toBeUndefined();
});
test('combining integration evidence with CI still requires a live base',async()=>{
  for(const baseRef of [null,{target:null}]){
    const f=fixture();f.p.baseRef=baseRef;
    const r=await inspect({...args,ciRunId:42},f.read);
    expect(r.status).toBe('unknown');expect(r.ci).toBeUndefined();expect(r.integration).toBeUndefined();
    expect(f.calls).toHaveLength(1);
  }
});

test('queue removal survives a green head and a later successful attempt (#3250)',async()=>{
  const f=fixture();f.p.mergeQueueEntry=null;
  const nodes=['00:40:37','00:56:18','01:11:21','01:21:41'].map((time,i)=>({
    __typename:i%2?'RemovedFromMergeQueueEvent':'AddedToMergeQueueEvent',id:`E${i}`,
    createdAt:`2026-12-26T${time}Z`,...(i%2?{reason:i===1?'failed_checks':'merged'}:{})
  }));
  for(const n of [2,4]){
    f.p.timelineItems={pageInfo:{hasPreviousPage:false},nodes:nodes.slice(0,n)};
    const r=await inspect(args,f.read);
    expect(r.rollupStatus).toBe('clean');
    expect(r.integration.queueHistory.retryReview).toBe('failed-checks');
    expect(r.integration.queueHistory.events).toEqual(nodes.slice(0,n));
  }
  expect(f.calls[0][5]).toContain('REMOVED_FROM_MERGE_QUEUE_EVENT');
});
test('only complete empty history establishes no recorded queue attempts',async()=>{
  const f=fixture();f.p.mergeQueueEntry=null;
  const empty={pageInfo:{hasPreviousPage:false},nodes:[]};
  for(const history of [undefined,null,{...empty,pageInfo:{hasPreviousPage:true}},{...empty,nodes:[null]},
    {...empty,nodes:[{__typename:'RemovedFromMergeQueueEvent',id:'X',createdAt:'2026-12-26T00:56:18Z',reason:null}]}]){
    f.p.timelineItems=history;
    expect((await inspect(args,f.read)).integration.queueHistory.retryReview).toBe('incomplete');
  }
  f.p.timelineItems=empty;
  expect((await inspect(args,f.read)).integration.queueHistory.retryReview).toBe('no-history');
  expect((await inspect(args,async a=>{if(f.calls.length%2) f.p.timelineItems=null;return f.read(a)})).status).toBe('unknown');
});

test('actual squash and visible issue states are independent of test merge and queue',async()=>{
  const f=fixture();
  Object.assign(f.p,{state:'MERGED',mergeQueueEntry:null,mergeCommit:commit(old,live),
    closingIssuesReferences:{totalCount:2,pageInfo:{hasNextPage:false},nodes:[
      {repository:{nameWithOwner:args.repo},number:8,state:'CLOSED',stateReason:'COMPLETED'},
      {repository:{nameWithOwner:'other/project'},number:8,state:'OPEN',stateReason:null}]}});
  expect(await inspect(args,f.read)).toMatchObject({status:'observed',rollupStatus:'not-clean',integration:{
    mergeCommit:{oid:old,treeOid:tree,parents:[live]},potentialMergeCommit:{parents:[live,head]},
    closingIssues:{complete:true,totalCount:2,issues:[{repo:args.repo,number:8,state:'CLOSED',stateReason:'COMPLETED'},
      {repo:'other/project',number:8,state:'OPEN',stateReason:null}]}}});
  expect(f.calls[0][5]).toContain('closingIssuesReferences(first:20)');
  expect(f.calls[0][5]).toContain('mergeCommit {');
});
test('missing merge, partial references, contradictory totals and changing closure',async()=>{
  const f=fixture(); const links=f.p.closingIssuesReferences;
  links.nodes=[{repository:{nameWithOwner:args.repo},number:8,state:'OPEN',stateReason:null}];
  links.totalCount=21; links.pageInfo.hasNextPage=true;
  expect((await inspect(args,f.read)).integration).toMatchObject({mergeCommit:null,closingIssues:{complete:false}});
  links.pageInfo.hasNextPage=false;
  expect((await inspect(args,f.read)).status).toBe('unknown');
  links.totalCount=1;
  let calls=0;
  expect((await inspect(args,async a=>{if(++calls===2) links.nodes[0].state='CLOSED';return f.read(a)})).status).toBe('unknown');
});
