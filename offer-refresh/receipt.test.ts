import {test,expect} from 'bun:test';
import {mkdtempSync,writeFileSync,rmSync} from 'node:fs';
import {tmpdir} from 'node:os';
test('same repo receipt and footer require independent pins',()=>{
 const d=mkdtempSync(tmpdir()+'/receipt-');try{
 const a='a'.repeat(40),b='b'.repeat(40),target='contrib/example/test',repo={full_name:'RayforceDB/teneral'};
 const ref={ref:'refs/heads/'+target,object:{type:'commit',sha:a}};
 const pr={number:1,head:{repo,ref:target,sha:a},base:{repo,ref:'main'},state:'open',body:'Offered by teneral individual `example` (fixture). Commit `'+a+'`, on the species at `'+b.slice(0,12)+'`.'};
 writeFileSync(d+"/git","#!/bin/sh\ncase \"$1\" in check-ref-format) exit 0;; rev-parse) echo \"${LOCAL%% *}\";; -c) echo \"$LOCAL\";; *) exit 1;; esac",{mode:0o755});
 writeFileSync(d+'/gh',`#!/bin/sh
case "$*" in
 'api repos/RayforceDB/teneral/git/ref/heads/contrib/example/test') echo "$REF";;
 'api repos/RayforceDB/teneral/pulls/1') printf %s "$PR";;
 *) exit 1;;esac`,{mode:0o755});
 function check(p:any=pr,r:any=ref,l=a+' '+b){return Bun.spawnSync([process.execPath,import.meta.dir+'/bin/offer-receipt','offer/test','1',target,a,b],{env:{PATH:d+':'+process.env.PATH,PR:JSON.stringify(p),REF:JSON.stringify(r),LOCAL:l}}).stdout.toString()}
 expect(check()).toContain('receipt-matched footer-pins-match');
 expect(check({...pr,body:''})).toContain('metadata-old');
 for(const body of [pr.body.replace(a,b),pr.body.replace(b.slice(0,12),a.slice(0,12)),pr.body.replace("example","other"),pr.body.replace(a,b)+" "+pr.body,pr.body+"\n"+pr.body]) expect(check({...pr,body})).toContain("metadata-old");
 expect(check({},ref)).toContain('unknown');
 for(const x of [check({...pr,state:'closed'}),check({...pr,head:{...pr.head,repo:{full_name:'elsewhere'}}}),check({...pr,base:{repo,ref:'dev'}}),check(pr,{...ref,object:{type:'commit',sha:b}}),check(pr,ref,b+' '+a)])expect(x).toContain('diverged');
 }finally{rmSync(d,{recursive:true,force:true})}
});
test('real git: exact ref, no signature noise, malformed names, merges, moving head',()=>{
 const d=mkdtempSync(tmpdir()+'/receipt-git-');try{
 const env={...process.env,PATH:d+'/bin:'+process.env.PATH,GIT_CONFIG_GLOBAL:d+'/gc',GIT_CONFIG_SYSTEM:'/dev/null',GIT_AUTHOR_NAME:'t',GIT_AUTHOR_EMAIL:'t@t',GIT_COMMITTER_NAME:'t',GIT_COMMITTER_EMAIL:'t@t'};
 const g=(...a:string[])=>{const p=Bun.spawnSync(['git',...a],{cwd:d+'/r',env});return p.stdout.toString().trim()};
 Bun.spawnSync(['mkdir','-p',d+'/bin',d+'/r']);
 // signature config that would emit noise / fail if honored; gpg stub never signs or verifies
 writeFileSync(d+'/bin/fakegpg','#!/bin/sh\necho NOISE-GPG-OUTPUT >&2\necho "[GNUPG:] GOODSIG x"\nexit 0',{mode:0o755});
 writeFileSync(d+'/gc','[log]\n\tshowSignature = true\n[gpg]\n\tprogram = '+d+'/bin/fakegpg\n');
 g('init','-q','-b','main');g('commit','-q','--allow-empty','-m','p');const P=g('rev-parse','HEAD');
 g('checkout','-q','-b','offer/test');g('commit','-q','--allow-empty','-m','c');const C=g('rev-parse','HEAD');
 const target='contrib/example/test',repo={full_name:'RayforceDB/teneral'};
 const pr={number:1,head:{repo,ref:target,sha:C},base:{repo,ref:'main'},state:'open',body:'Offered by teneral individual `example` (fixture). Commit `'+C+'`, on the species at `'+P.slice(0,12)+'`.'};
 const ref={ref:'refs/heads/'+target,object:{type:'commit',sha:C}};
 writeFileSync(d+'/bin/gh',`#!/bin/sh
[ -n "$MOVE" ] && git update-ref refs/heads/offer/test "$MOVE"
case "$*" in
 'api repos/RayforceDB/teneral/git/ref/heads/contrib/example/test') echo "$REF";;
 'api repos/RayforceDB/teneral/pulls/1') printf %s "$PR";;
 *) exit 1;;esac`,{mode:0o755});
 const run=(br='offer/test',e:any={})=>Bun.spawnSync([process.execPath,import.meta.dir+'/bin/offer-receipt',br,'1',target,C,P],{cwd:d+'/r',env:{...env,PR:JSON.stringify(pr),REF:JSON.stringify(ref),...e}}).stdout.toString();
 expect(run()).toContain('receipt-matched footer-pins-match');
 expect(run()).not.toContain('NOISE');
 // range-like / malformed / lock names are unknown (usage) and never resolved
 for(const b of ['offer/x..y','offer/x.lock','offer/a.lock/b','offer/x.'])expect(run(b)).toMatch(/usage|unknown/);
 // ambiguous short name: a tag named like the branch must not matter
 g('tag','offer/test',P);expect(run()).toContain('receipt-matched');
 // merge commit: extra parent => diverged
 g('checkout','-q','-b','other',P);g('commit','-q','--allow-empty','-m','o');
 g('checkout','-q','offer/test');g('merge','-q','--no-ff','other','-m','m');const M=g('rev-parse','HEAD');
 g('update-ref','refs/heads/offer/test',C);
 expect(run('offer/test',{MOVE:M})).toContain('diverged');
 g('update-ref','refs/heads/offer/test',M);expect(run()).toContain('diverged');
 // head changed mid-read
 g('update-ref','refs/heads/offer/test',C);
 expect(run('offer/test',{MOVE:P})).toContain('diverged');
 }finally{rmSync(d,{recursive:true,force:true})}
});
