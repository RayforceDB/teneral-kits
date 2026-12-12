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
