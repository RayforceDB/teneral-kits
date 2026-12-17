import {expect, test} from 'bun:test';
import kit from './index';
const at = (n:number) => new Date(n).toISOString();
const id = (n:number) => `00000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const args = {name:'look',since:at(10),until:at(20)};
function row(n:number, t:number, callId='call_1', ok?:string) {
  return {id:id(n), ts:at(t), callId, type:ok===undefined?'tool.intent':'tool.result', name:ok===undefined?'look':'',ok};
}
function run(data:ReturnType<typeof row>[], bounds = {}) {
  const core = {async call(tool:string,q:any) {
    if (tool!=='events'||q.has?.length>6||q.has?.some((h:string)=>h.length<2||h.length>200)) throw Error('invalid query');
    const rows=data.filter(r=>r.type===q.type && r.ts>=q.since && r.ts<q.until && (!q.source||q.source.includes(r.name)) && (!q.has||q.has.some((h:string)=>r.callId.includes(h))));
    if(q.count) return `${rows.length} counted.`;
    if(!q.strict || q.limit>500) throw Error('bad limits');
    return rows.slice(0,q.limit).map(r=>[`${r.ts.slice(0,19).replace('T',' ')}  ${r.id}  ${r.type}`,...q.fields.filter((k:keyof typeof r)=>r[k]).map((k:keyof typeof r)=>`    ${k}: ${r[k]}`)].join('\n')).join('\n');
  }};
  return kit({core}).tools[0]!.run({...args,...bounds}).then(JSON.parse);
}
test('adjacent windows retain result horizon and exclude child calls',async()=>{
  const rows=[row(1,9),row(2,10),row(3,19,'call_1/1','false'),row(4,20,'call_1','true'),row(5,20,'call_2'),row(6,21,'call_2','false')];
  expect((await run(rows)).unmatched).toEqual([{id:id(2),reason:'missing'}]);
  expect((await run(rows,{resultsUntil:at(22)})).passed).toEqual([[id(2),id(4)]]);
  expect((await run(rows,{since:at(20),until:at(22)})).failed).toEqual([[id(5),id(6)]]);
});
test('empty, invalid, missing and ambiguous evidence',async()=>{
  expect((await run([])).total).toBe(0);
  const intent=row(1,10), result=row(2,11,'call_1','true');
  for(const [reason,data] of [ ['missing',[intent]],['invalid-intent',[row(3,10,'')]],['invalid-intent',[row(4,10,'c')]],['duplicate-intent',[intent,row(5,10)]],['invalid-result',[intent,row(6,11,'call_1','')]],['duplicate-result',[intent,result,row(7,12,'call_1','false')]] ] as const){
    const audit=await run([...data]); expect(audit.matched).toBe(0);expect(audit.unmatched[0].reason).toBe(reason);
  }
});
test('busy windows and malformed bounds',async()=>{
  const data=Array.from({length:101},(_,i)=>row(i,12,`call_${i}`));
  await expect(run(data)).rejects.toThrow('split');
  expect((await run(data.slice(0,100))).unmatched).toHaveLength(100);
  await expect(run([],{resultsUntil:at(19)})).rejects.toThrow();
  await expect(run([],{since:'2020-02-31T00:00:00Z'})).rejects.toThrow();
});
