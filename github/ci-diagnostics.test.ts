import {expect,test} from 'bun:test';
import {ciEvidence,evidenceReason,summarizeCI} from './ci-evidence.mjs';

const base={repo:'example/project',pr:7,reviewedSha:'a'.repeat(40)};
const head='fork/project';
const missing='missing-run-pr-association';
const budget='evidence-budget-exceeded';
const incomplete='incomplete-or-inconsistent-evidence';

// Projected REST responses, including an actual failing job alongside cancellations.
function fixture(cancelled=1) {
  const common={head_sha:base.reviewedSha,run_attempt:1,status:'completed',conclusion:'failure'};
  const run={...common,id:42,repository:base.repo,head_repository:head,baseId:10,headId:20,
    updated_at:'2025-01-01T00:00:00Z',pull_requests:[{number:7,sha:base.reviewedSha,baseId:10,headId:20}]};
  const failed={...common,id:1,name:'build',run_id:42,runner_id:5,runner_name:'worker',stepCount:3};
  const jobs=[failed,...Array.from({length:cancelled},(_,i)=>({...failed,id:i+2,name:`test-${i}`,
    conclusion:'cancelled',runner_id:0,runner_name:'',stepCount:0,
    check_run_url:`https://api.github.com/repos/${base.repo}/check-runs/${i+2}`}))];
  const options={count:1,total:jobs.length,fail:false};
  const calls:string[]=[];
  const read=async (argv:string[])=>{
    const path=argv[5]; calls.push(path);
    if(path.endsWith('/runs/42')) return run;
    if(path.includes('/jobs?')) {
      const end=25*Number(path.split('=').at(-1));
      return {total_count:options.total,jobs:jobs.slice(end-25,end)};
    }
    if(path.includes('/annotations?')) {
      if(options.fail) throw Object.assign(Error('private stderr'),{reason:missing,ci:jobs});
      return ['unacquired'];
    }
    return {id:Number(path.split('/').at(-1)),head_sha:base.reviewedSha,conclusion:'cancelled',count:options.count};
  };
  return {run,options,calls,collect:()=>ciEvidence(base,head,42,read)};
}
async function rejects(f:ReturnType<typeof fixture>,reason:string) {
  const error=await f.collect().then(()=>{throw Error('unexpected success')},(e:unknown)=>e);
  expect(evidenceReason(error)).toBe(reason);
  expect(JSON.stringify(error)).toBe('{}');
  expect(String(error)).not.toContain('private');
  expect(error).not.toHaveProperty('cause');
}

test('unacquired marker does not mask a real failure',async()=>{
  const f=fixture();
  const ci=summarizeCI(await f.collect());
  expect(ci.conclusion).toBe('failure');
  expect(ci.attempts[0].jobs).toEqual([
    {id:1,name:'build',conclusion:'failure',runnerId:5,runnerName:'worker',stepCount:3},
    {id:2,name:'test-0',conclusion:'cancelled',runnerId:0,runnerName:'',stepCount:0,
      annotations:{checkRunId:2,unacquired:1,cancelled:0,other:0}}
  ]);
});
test('only an empty association gets the missing diagnostic; no fork SHA fallback',async()=>{
  const f=fixture(); f.run.pull_requests=[];
  await rejects(f,missing);
  expect(f.calls).toHaveLength(1);
  const wrong=fixture(); wrong.run.pull_requests[0].headId++;
  await rejects(wrong,incomplete);
  const malformed=fixture(); Reflect.deleteProperty(malformed.run,'pull_requests');
  await rejects(malformed,incomplete);
});
test('capacity limits are distinct from inconsistent counts',async()=>{
  const attempts=fixture(); attempts.run.run_attempt=11; await rejects(attempts,budget);
  const jobs=fixture(); jobs.options.total=101; await rejects(jobs,budget);
  const annotations=fixture(); annotations.options.count=501; await rejects(annotations,budget);
  const short=fixture(); short.options.count=2; await rejects(short,incomplete);
});
test('both REST passes fit below 200 requests including two PR reads',async()=>{
  const f=fixture(47);
  await f.collect(); await f.collect();
  expect(f.calls.length+2).toBe(198);
  const overflow=fixture(48);
  await rejects(overflow,budget);
  expect(overflow.calls).toHaveLength(98);
});
test('late read errors leak neither partial jobs nor diagnostics; foreign reasons are ignored',async()=>{
  const f=fixture(); f.options.fail=true;
  await rejects(f,incomplete);
  for(const error of [null,undefined,missing,Error(budget),{reason:incomplete},Object.assign(Error(missing),{code:missing})])
    expect(evidenceReason(error)).toBeUndefined();
});
