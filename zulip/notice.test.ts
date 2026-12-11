import {expect, test} from 'bun:test';
import {zulipAt} from './index';
test('a notice binds exactly one send to the verified private peer',async()=>{
 let service:any,owner=true; const posts:string[]=[];
 const dm={id:44,sender_id:7,type:'private',display_recipient:[{id:7},{id:1}]}; let msg:any=dm;
 zulipAt({workspace:'',core:{chat(s:any){service=s.service;return {isOwner:(id:string)=>owner&&id==='7'}}} as any},{credentials:()=>({site:'https://test.invalid',email:'test@invalid',api_key:'fixture'}),send:(async(u:URL,o:RequestInit)=>{
 if(o.method==='POST'){posts.push(String(o.body));return Response.json({result:'success',id:55})}return Response.json({result:'success',...(u.pathname.endsWith('/me')?{user_id:1}:{message:msg})})}) as any});
 const sig=new AbortController().signal,get=()=>service.noticeTarget('44',sig);
 for(const row of [{...dm,id:43},{...dm,type:'stream'},{...dm,sender_id:8},{...dm,display_recipient:null},{...dm,display_recipient:[{id:7},{id:2}]},{...dm,display_recipient:[...dm.display_recipient,{id:8}]}]){msg=row;expect(await get()).toBeUndefined()}
 msg=dm;const first=await get();owner=false;await expect(first.send('notice',sig)).rejects.toThrow();expect(posts.length).toBe(0);owner=true;
 const target=await get();expect(target.route.conversationId).toBe(JSON.stringify(['https://test.invalid',1,7]));await target.send('notice',sig);await expect(target.send('notice',sig)).rejects.toThrow();expect(posts.map(p=>Object.fromEntries(new URLSearchParams(p)))).toEqual([{type:'direct',to:'[7]',content:'notice'}]);
});
