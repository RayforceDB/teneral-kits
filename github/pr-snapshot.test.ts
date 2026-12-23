import {expect,test} from 'bun:test';
import kit,{inspect} from './pr-snapshot.mjs';
const sha='a'.repeat(40), other='b'.repeat(40);
const args={repo:'example/project',pr:7,reviewedSha:sha,requiredChecks:['CI','lint']};
function fixture(){
  const run={__typename:'CheckRun',name:'CI',status:'COMPLETED',conclusion:'SUCCESS'};
  const legacy={__typename:'StatusContext',context:'lint',state:'SUCCESS'};
  const contexts={nodes:[run,legacy],pageInfo:{hasNextPage:false}};
  const commit={oid:sha,statusCheckRollup:{contexts}};
  const pr={headRefOid:sha,state:'OPEN',isDraft:false,mergeable:'MERGEABLE',mergeStateStatus:'CLEAN',reviewDecision:'APPROVED',commits:{nodes:[{commit}]}};
  return {pr,commit,run,contexts,read:async()=>({data:{repository:{pullRequest:pr}}})};
}
test('clean requires both check types on the exact commit; fixed query and variables',async()=>{
  const f=fixture(); let seen:string[]=[];
  const result=await inspect(args,async(argv:string[])=>{seen=argv;return f.read()});
  expect(seen.slice(0,5)).toEqual(['api','--hostname','github.com','graphql','-f']);
  expect(seen[5]).toStartWith('query=query Snapshot('); expect(seen[5]).not.toContain('mutation');
  expect(seen.slice(6)).toEqual(['-f','owner=example','-f','repo=project','-F','pr=7']);
  expect(result.status).toBe('clean');expect(result.checks.map(x=>x.result)).toEqual(['passed','passed']);
});
test('changed head takes precedence over passing rollup',async()=>{const f=fixture(); f.pr.headRefOid=other;expect(await inspect(args,f.read)).toMatchObject({status:'changed-head',head:other})});
test('wrong rollup commit is unknown',async()=>{const f=fixture();f.commit.oid=other;expect((await inspect(args,f.read)).status).toBe('unknown')});
for(const kind of ['missing','pending','not-passed','ambiguous']) test(kind,async()=>{
  const f=fixture();if(kind==='missing')f.contexts.nodes.shift();if(kind==='pending')f.run.status='QUEUED';if(kind==='not-passed')f.run.conclusion='FAILURE';if(kind==='ambiguous')f.contexts.nodes.push(f.run);
  const r=await inspect(args,f.read);expect(r.status).toBe('not-clean');expect(r.checks[0].result).toBe(kind);
});
for(const change of [{reviewDecision:'CHANGES_REQUESTED'},{reviewDecision:'REVIEW_REQUIRED'},{mergeStateStatus:'BLOCKED'},{mergeable:'CONFLICTING'},{isDraft:true},{state:'CLOSED'}]) test(JSON.stringify(change),async()=>{
  const f=fixture();Object.assign(f.pr,change);expect((await inspect(args,f.read)).status).toBe('not-clean');
});
test('partial pages and gh errors cannot yield clean or expose stderr',async()=>{
  const f=fixture();f.contexts.pageInfo.hasNextPage=true;expect((await inspect(args,f.read)).status).toBe('unknown');
  const r=await inspect(args,async()=>{throw Error('raw stderr')});expect(r.status).toBe('unknown');expect(JSON.stringify(r)).not.toContain('raw stderr');
});
test('kit rejects invalid inputs before any process starts',async()=>{
  for(const change of [{repo:'--help'},{pr:'7; id'},{reviewedSha:'aaaa'},{requiredChecks:[]}]) await expect(kit({core:{}}).tools[0].run({...args,...change})).rejects.toThrow('Expected');
});

test('shell adapter sends the fixed GraphQL operation and accepts only successful JSON output',async()=>{
  const data=await fixture().read();
  for(const [output,status] of [[`exit 0\n${JSON.stringify(data)}`,'clean'],['exit 1\nprivate diagnostic','unknown'],['exit 0\ninvalid','unknown']]) {
    const calls: string[]=[];
    const tool=kit({core:{call:async(name:string,{command}:{command:string})=>{
      expect(name).toBe('bash'); calls.push(command);return output;
    }}}).tools[0];
    const result=await tool.run(args);
    expect(JSON.parse(result).status).toBe(status); expect(result).not.toContain('private diagnostic');
    expect(calls.length).toBe(1); expect(calls[0]).toStartWith("gh 'api' '--hostname' 'github.com' 'graphql' '-f' 'query=query Snapshot($owner:");
    expect(calls[0]).toEndWith("'-f' 'owner=example' '-f' 'repo=project' '-F' 'pr=7'");
    expect(calls[0]).not.toContain(sha);
  }
});

// Synthetic REST fixtures. Run the actual --jq projections locally; no gh,
// credentials, or network. A later page contains the only unacquired marker.
import {execFileSync} from 'node:child_process';
function evidence(pr=3107) {
  const f=fixture();
  const input={...args,pr,ciRunId:42};
  const repo={id:10,full_name:args.repo};
  const headRepo={id:20,full_name:"fork/project"};
  const pullRequest={...f.pr,number:pr,headRepository:{nameWithOwner:headRepo.full_name},
    baseRef:{target:{oid:other}},mergeQueueEntry:pr===3107?null:{position:2}};
  const repository={nameWithOwner:args.repo,pullRequest};
  const run={id:42,run_attempt:pr===3107?2:1,head_sha:sha,status:'completed',conclusion:'success',
    updated_at:'2025-01-01T00:00:00Z',repository:repo,head_repository:headRepo,
    pull_requests:[{number:pr,base:{repo:{id:10}},head:{sha,repo:{id:20}}}]};
  const success={id:1,name:'CI',status:'completed',conclusion:'success',run_id:42,run_attempt:1,
    head_sha:sha,runner_id:5,runner_name:'worker',steps:[{},{}]};
  const cancelled={...success,id:99,name:'test',conclusion:'cancelled',runner_id:0,runner_name:'',steps:[],
    check_run_url:`https://api.github.com/repos/${args.repo}/check-runs/777`};
  const check={id:777,head_sha:sha,conclusion:'cancelled',output:{annotations_count:101}};
  const annotations=[...Array(100).fill({message:'private arbitrary text',title:'private',raw_details:'private'}),
    {message:'The job was not acquired by Runner of type hosted even after multiple attempts'}];
  const jobs:any[]=pr===3107?[cancelled]:[...Array.from({length:25},(_,i)=>({...success,id:i+1})),cancelled];
  const calls:string[]=[];
  const read=async (argv:string[])=>{
    calls.push(argv[3]==='graphql'?'graphql':argv[5]);
    if(argv[3]==='graphql') return {data:{repository}};
    if(argv.slice(0,5).join(' ')!=='api --hostname github.com --method GET' || argv[6]!=='--jq') throw Error();
    const path=argv[5].slice(`repos/${args.repo}/`.length);
    let data:unknown;
    switch(path){
      case 'actions/runs/42': data=run; break;
      case 'actions/runs/42/attempts/1': data={...run,run_attempt:1,conclusion:'cancelled'}; break;
      case 'actions/runs/42/attempts/1/jobs?per_page=25&page=1': data={total_count:jobs.length,jobs:jobs.slice(0,25)};break;
      case 'actions/runs/42/attempts/1/jobs?per_page=25&page=2': data={total_count:jobs.length,jobs:jobs.slice(25)};break;
      case 'actions/runs/42/attempts/2/jobs?per_page=25&page=1': data={total_count:1,jobs:[{...success,run_attempt:2}]};break;
      case 'check-runs/777': data=check; break;
      case 'check-runs/777/annotations?per_page=100&page=1': data=annotations.slice(0,100); break;
      case 'check-runs/777/annotations?per_page=100&page=2': data=annotations.slice(100); break;
      default: throw Error(path);
    }
    const output=execFileSync('jq',['-c',argv[7]],{input:JSON.stringify(data),encoding:'utf8'});
    if(output.includes('private')) throw Error();
    return JSON.parse(output);
  };
  return {input,repository,pullRequest,run,jobs,cancelled,check,annotations,calls,read,contexts:f.contexts};
}
test('synthetic associated run: cancelled unacquired job and successful retry remain separate',async()=>{
  const f=evidence();const r=await inspect(f.input,f.read);
  expect(r).toMatchObject({status:'observed',baseSha:other,queuePosition:null,ci:{attempt:2,runId:42,conclusion:'success'}});
  expect(r.ci.attempts[0]).toMatchObject({attempt:1,conclusion:'cancelled',jobs:[{runnerId:0,stepCount:0,
    annotations:{unacquired:1,other:100,cancelled:0}}]});
  expect(r.ci.attempts[1].jobs[0]).toMatchObject({runnerName:'worker',stepCount:2,conclusion:'success'});
  expect(JSON.stringify(r)).not.toContain('private');
});
test('#3112: green aggregate does not hide cancellation on second jobs page or authorize merge',async()=>{
  const f=evidence(3112);const r=await inspect(f.input,f.read);
  expect(r).toMatchObject({status:'observed',queuePosition:2,rollupStatus:'clean'});
  expect(r.ci.attempts[0].jobs[25].annotations.unacquired).toBe(1);
  expect(JSON.stringify(r).length).toBeLessThan(16000);
});
test('reject invalid run IDs and path segments before reading',async()=>{
  const f=evidence();
  for(const ciRunId of ['42',null,-1,0,1.5,Number.MAX_SAFE_INTEGER+1,'1;id'])
    await expect(inspect({...args,ciRunId},f.read)).rejects.toThrow('Expected');
  await expect(inspect({...f.input,repo:'example/..'},f.read)).rejects.toThrow('Expected');
  expect(f.calls).toEqual([]);
});
test('ambiguous, mismatched, partial and over-limit reads discard evidence',async()=>{
  for (const change of [
    f=>f.repository.nameWithOwner='wrong/project', f=>f.pullRequest.number++, f=>delete f.pullRequest.mergeQueueEntry,
    f=>f.contexts.nodes.push(f.contexts.nodes[0]), f=>f.run.id++,f=>f.run.run_attempt=11,
    f=>f.run.head_sha=other, f=>f.run.repository.full_name='wrong/project',f=>f.run.head_repository={full_name:'wrong/project'},
    f=>f.run.pull_requests=[], f=>f.run.pull_requests.push(f.run.pull_requests[0]),f=>f.run.pull_requests[0].number++,
    f=>f.cancelled.run_attempt++, f=>f.cancelled.run_id++,f=>f.cancelled.head_sha=other,
    f=>f.jobs.push(f.cancelled),f=>delete f.cancelled.steps,f=>f.cancelled.check_run_url='https://invalid/777',
    f=>f.check.head_sha=other,f=>f.check.output.annotations_count=501,f=>f.annotations.pop(),f=>f.annotations[0]={},
  ] as ((f:any)=>unknown)[]) {
    const f=evidence();change(f);
    const r=await inspect(f.input,f.read);expect(r.status).toBe('unknown');expect(r.ci).toBeUndefined();
  }
});
test('fail closed on changed observations or failed later pages',async()=>{
  for (const what of ['base','queue','attempt','job','annotation','error','short','count']) {
    const f=evidence(3112);
    const r=await inspect(f.input,async(argv:string[])=>{
      const data=await f.read(argv);const path=f.calls.at(-1)!;
      if(path.includes('jobs?per_page=25&page=2')) {
        if(what==='short') data.jobs=[];
        if(what==='count') data.total_count++;
      }
      if(path.includes('annotations?per_page=100&page=2') && what==='error') throw Error('private');
      if(f.calls.filter(x=>x===path).length===2){
        if(what==='base') f.pullRequest.baseRef.target.oid=sha;
        if(what==='queue') f.pullRequest.mergeQueueEntry!.position++;
        if(what==='attempt' && path.endsWith('runs/42')) data.run_attempt++;
        if(what==='job' && data.jobs) data.jobs[0].name='changed';
        if(what==='annotation' && Array.isArray(data)) data[0]='cancelled';
      }
      return data;
    });
    expect(r.status).toBe('unknown');expect(JSON.stringify(r)).not.toContain('private');
  }
});
test('no runner or steps is not itself an unacquired annotation; zero is distinct from missing',async()=>{
  const f=evidence();f.check.output.annotations_count=0;
  const r=await inspect(f.input,f.read);
  expect(r.ci.attempts[0].jobs[0].annotations).toEqual({checkRunId:777,unacquired:0,other:0,cancelled:0});
  expect(f.calls.some(x=>x.includes('/annotations'))).toBe(false);
});
test('oversize evidence is not silently sampled',async()=>{
  const f=evidence(3112);
  for(const job of f.jobs) {job.name='x'.repeat(160);job.runner_name='x'.repeat(160)}
  f.jobs.unshift(...Array.from({length:24},(_,i)=>({...f.jobs[0],id:100+i})));
  const r=await inspect(f.input,f.read);
  expect(r.status).toBe('unknown');expect(r.ci).toBeUndefined();
});
test('historical #3107: empty run association remains unknown even with matching SHA',async()=>{
  const f=evidence();f.run.pull_requests=[];
  const r=await inspect(f.input,f.read);
  expect(r.reason).toBe("missing-run-pr-association");
  expect(r.status).toBe('unknown');expect(r.ci).toBeUndefined();
});
for(const side of ['base','head'] as const) {
  for(const problem of ['missing run ID','missing PR ID','contradiction','nonpositive IDs']) {
    test(`${side} repository: ${problem}`,async()=>{
      const f=evidence();
      const runRepo=side==='base'?f.run.repository:f.run.head_repository;
      const prRepo=f.run.pull_requests[0][side].repo;
      if(problem==='missing run ID') Reflect.deleteProperty(runRepo,'id');
      if(problem==='missing PR ID') Reflect.deleteProperty(prRepo,'id');
      if(problem==='contradiction') prRepo.id++;
      if(problem==='nonpositive IDs') runRepo.id=prRepo.id=0;
      const r=await inspect(f.input,f.read);
      expect(r.status).toBe('unknown');expect(r.ci).toBeUndefined();
    });
  }
}
for(const stamp of ['yesterday','2025-02-29T00:00:00Z','2025-01-01T24:00:00Z','2025-01-01T00:00:00+00:00']) {
  test(`invalid GitHub updated_at: ${stamp}`,async()=>{
    const f=evidence();f.run.updated_at=stamp;
    const r=await inspect(f.input,f.read);
    expect(r.status).toBe('unknown');expect(r.ci).toBeUndefined();
  });
}
test('reordered annotation classes across pages invalidate equal counts',async()=>{
  const f=evidence();
  const r=await inspect(f.input,async(argv:string[])=>{
    const data=await f.read(argv);
    if(argv[5]?.endsWith('annotations?per_page=100&page=2')) f.annotations.reverse();
    return data;
  });
  expect(r.status).toBe('unknown');expect(r.ci).toBeUndefined();
});
