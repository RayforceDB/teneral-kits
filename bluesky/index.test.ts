import { afterEach, expect, test } from 'bun:test';
import { mkdtemp, mkdir, readdir, readFile, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import kit from './index';
import type { RecordsFetch } from './records';

// A real 1x1 PNG, mock PLC identity and syntactically valid CIDv1/JWT strings.
const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64');
const did = 'did:plc:k7sry5juqpwopzirk3zvdoam', handle = 'writer.example.org';
const cid = 'bafyreia' + 'bcdef'.repeat(10) + 'a';
const blob = { $type: 'blob', mimeType: 'image/png', size: png.length, ref: { $link: "bafkreihipckq7aer5qaqz5omoi555ibhvbjzz5yupt7kdgoc6ztcglonjy" } };
const password = 'aaaa-bbbb-cccc-dddd';
const jwt = (sub = did, scope = 'com.atproto.appPass') => ['eyJhbGciOiJFUzI1NksifQ', Buffer.from(JSON.stringify({sub,scope})).toString('base64url'), 'bm90YXNpZw'].join('.');
const profile = 'app.bsky.actor.profile';
const original = { $type: profile, description: 'old', displayName: 'Writer', labels: { values: [] } };
const dirs: string[] = [];
afterEach(async () => { for (const dir of dirs.splice(0)) await rm(dir, {recursive:true, force:true}); });
async function fixture(mock: { upload429?: boolean; missing?: boolean; profileValue?: Record<string, unknown>; profileConflict?: boolean } = {}) {
  const root = await mkdtemp(join(tmpdir(), 'bluesky-')); dirs.push(root);
  const workspace = join(root, 'work'), privateDir = join(root, 'private');
  await mkdir(workspace); await writeFile(join(workspace,'pixel.png'), png);
  const session = {did, handle: handle.toUpperCase(), accessJwt:jwt(), refreshJwt:'mock-refresh'};
  const settings: Record<string,string> = {did, handle:' @' + handle + ' ', app_password:password};
  const env = {workspace, core:{setting:(n:string)=>settings[n], profile:()=>privateDir, maybeSent:(m:string)=>Error('uncertain: ' + m)}};
  let value: Record<string,unknown> = mock.profileValue ?? original, stored: Record<string,unknown> | undefined;
  const calls: string[] = [];
  const fetcher: RecordsFetch = async (target,init) => {
    const url = new URL(target), route = url.pathname.split('.').pop()!;
    calls.push(route);
    expect(url.origin).toBe('https://bsky.social'); expect(init.redirect).toBe('error'); expect(init.signal).toBeInstanceOf(AbortSignal);
    if (route === 'createSession') {
      expect(url.pathname).toBe('/xrpc/com.atproto.server.createSession');
      expect(JSON.parse(String(init.body))).toEqual({identifier:did, password}); return Response.json(session);
    }
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer ' + jwt());
    const q = Object.fromEntries(url.searchParams);
    const body = init.method === 'POST' && route !== 'uploadBlob' ? JSON.parse(String(init.body)) : q;
    const receipt = {uri:`at://${did}/${body.collection}/${body.rkey}`,cid};
    if (route === 'uploadBlob') {
      expect(init.method).toBe('POST');
      expect(new Headers(init.headers).get('content-type')).toBe('image/png');
      expect(Buffer.from(init.body as Uint8Array)).toEqual(png);
      if (mock.upload429) return Response.json({}, {status:429});
      return Response.json({blob});
    }
    expect(body.repo).toBe(did);
    switch (route) {
      case 'getRecord': if (mock.missing) return Response.json({error:'RecordNotFound'}, {status:400}); return Response.json({...receipt, value: body.collection === profile ? value : stored});
      case 'putRecord':
        expect(body.swapRecord).toBe(cid);
        if (mock.profileConflict) return Response.json({ error: 'InvalidSwap' }, { status: 400 });
        value = body.record;
        return Response.json(receipt);
      case 'createRecord': {
        const name = (await readdir(privateDir)).find(x => /^draft-[a-f0-9]{64}$/.test(x))!;
        expect(JSON.parse(await readFile(join(privateDir,name),'utf8'))).toMatchObject({rkey:body.rkey,createdAt:body.record.createdAt});
        expect(JSON.parse(await readFile(join(privateDir,name + '.attempt'),'utf8'))).toEqual(body.record.embed ? (body.record.embed.images.length > 1 ? {blobs: body.record.embed.images.map(() => blob)} : {blob}) : {});
        stored = body.record; throw Error('lost acknowledgement ' + password);
      }
      default: throw Error('unexpected route');
    }
  };
  // Recreate the kit for each invocation to exercise durable, not in-memory, state.
  const run = (name:string, args:unknown) => kit(env,fetcher).tools.find(t=>t.spec.name==='bluesky_'+name)!.run(args);
  return {run,root,workspace,privateDir,calls,session,settings,stored:()=>stored,value:()=>value};
}
test('only the reading of the profile may be called from a script or a kit',()=>{
  const {tools}=kit({workspace:'/nowhere',core:{setting:()=>undefined,profile:()=>null,maybeSent:(m:string)=>Error(m)}},async()=>{throw Error('unexpected network request');});
  expect(tools.filter(t=>(t as {scripted?:boolean}).scripted===true).map(t=>t.spec.name)).toEqual(['bluesky_profile_view']);
});
test('reads and patches self with one verified session per tool run',async()=>{
  const f=await fixture(); expect(JSON.parse(await f.run('profile_view',{})).value).toEqual(original);
  await f.run('profile_patch',{displayName:'Field notes',bio:'new',avatar:'pixel.png'});
  expect(f.value()).toEqual({...original, displayName:'Field notes', description:'new',avatar:blob});
  expect(f.calls).toEqual(['createSession','getRecord','createSession','uploadBlob','getRecord','putRecord']);
});

test('replaces only the banner through the profile CAS', async () => {
  const previous = { ...original, avatar: blob, banner: { ...blob, size: 128 }, extension: { enabled: true } };
  const f = await fixture({ profileValue: previous });

  const receipt = JSON.parse(await f.run('profile_set_banner', { banner: 'pixel.png' }));

  expect(receipt).toEqual({ uri: `at://${did}/${profile}/self`, cid });
  expect(f.value()).toEqual({ ...previous, banner: blob });
  expect(f.calls).toEqual(['createSession', 'uploadBlob', 'getRecord', 'putRecord']);
});

test('the banner tool accepts only a validated workspace PNG before connecting', async () => {
  const f = await fixture();
  await writeFile(join(f.root, 'outside.png'), png);
  await symlink(join(f.root, 'outside.png'), join(f.workspace, 'linked.png'));
  await writeFile(join(f.workspace, 'large.png'), Buffer.alloc(1_000_001));
  await writeFile(join(f.workspace, 'truncated.png'), png.subarray(0, -1));

  for (const banner of ['../outside.png', 'linked.png', 'large.png', 'truncated.png']) {
    await expect(f.run('profile_set_banner', { banner })).rejects.toThrow('Expected a local workspace PNG');
  }
  for (const args of [{}, { banner: true }, { banner: 'pixel.png', bio: 'extra' }]) {
    await expect(f.run('profile_set_banner', args)).rejects.toThrow('Invalid arguments');
  }
  await expect(f.run('profile_patch', { banner: 'pixel.png' })).rejects.toThrow('Invalid arguments');
  expect(f.calls).toEqual([]);
});

test('reports an unconfirmed banner update without retrying a CAS conflict', async () => {
  const f = await fixture({ profileConflict: true });

  await expect(f.run('profile_set_banner', { banner: 'pixel.png' }))
    .rejects.toThrow('uncertain: Profile change not confirmed. Read the profile before trying another change.');

  expect(f.calls).toEqual(['createSession', 'uploadBlob', 'getRecord', 'putRecord']);
  expect(f.value()).toEqual(original);
});

test('a renamed handle can still patch the pinned account', async () => {
  const f = await fixture();
  f.session.handle = 'renamed.example.org';
  const receipt = JSON.parse(await f.run('profile_patch', { displayName: 'Renamed' }));
  expect(receipt.uri).toBe(`at://${did}/${profile}/self`);
  expect(f.value().displayName).toBe('Renamed');
  expect(f.settings.handle).toBe(' @' + handle + ' ');
  expect(f.calls).toEqual(['createSession', 'getRecord', 'putRecord']);
});

test('a different DID with a valid app session is rejected before any writes', async () => {
  const f = await fixture();
  const wrongDid = 'did:plc:' + 'b'.repeat(24);
  f.session.did = wrongDid;
  f.session.accessJwt = jwt(wrongDid);
  await expect(f.run('profile_patch', { avatar: 'pixel.png' })).rejects.toThrow('previously pinned DID');
  await expect(f.run('post_send', { text: 'Hello', image: 'pixel.png', alt: 'One pixel' })).rejects.toThrow('previously pinned DID');
  expect(f.calls).toEqual(['createSession', 'createSession']);
  expect(await readdir(f.root)).toEqual(['work']);
});

test('missing or malformed pins stop before sign-in', async () => {
  const f = await fixture();
  delete f.settings.did;
  await expect(f.run('profile_view', {})).rejects.toThrow('Run Bluesky setup first');
  f.settings.did = did + '\n';
  await expect(f.run('profile_view', {})).rejects.toThrow('Run Bluesky setup first');
  expect(f.calls).toEqual([]);
});

test('invalid sessions stop before repo access, without echo',async()=>{
  const f=await fixture(), baseline={...f.session};
  for(const override of [{did:'invalid'},{active:false},{accessJwt:jwt('else')},{accessJwt:jwt(did,'com.atproto.appPassPrivileged')}]) {
    Object.assign(f.session,baseline,override);
    const err=await f.run('profile_view',{}).then(()=>'',e=>String(e)); expect(err).not.toBe('');
    for(const secret of [password,f.session.accessJwt,f.session.refreshJwt]) expect(err).not.toContain(secret);
  }
  expect(f.calls).toEqual(Array(4).fill('createSession'));
});
test('local confinement, sizes and alt are checked before uploads or sign-in',async()=>{
  const f=await fixture(); await writeFile(join(f.root,'outside'),png); await symlink(join(f.root,'outside'),join(f.workspace,'escape'));
  await writeFile(join(f.workspace,'large'),Buffer.alloc(1_000_001));
  for(const args of [{image:'escape',alt:'x'},{image:'../outside',alt:'x'},{image:'large',alt:'x'},{image:'pixel.png'},{alt:'orphan'},{text:'x'.repeat(301)}])
    await expect(f.run('post_send',{text:'hello',...args})).rejects.toThrow();
  expect(f.calls).toEqual([]);
});
test('lost create ack: verify exact embedded record, and recheck same draft without re-upload/create',async()=>{
  const f=await fixture(), args={text:'Look',image:'pixel.png',alt:'One pixel'};
  const receipt=await f.run('post_send',args);
  expect(f.stored()).toMatchObject({text:'Look',embed:{$type:'app.bsky.embed.images',images:[{image:blob,alt:'One pixel',aspectRatio:{width:1,height:1}}]}});
  expect(await f.run('post_send',args)).toBe(receipt);
  f.stored()!.text='changed remotely'; await expect(f.run('post_send',args)).rejects.toThrow('uncertain');
  expect(f.calls).toEqual(['createSession','uploadBlob','createRecord','getRecord','createSession','getRecord','createSession','getRecord']);
});
test('two images keep their own alt and shape, and a lost ack is verified against both',async()=>{
  const f=await fixture(); await writeFile(join(f.workspace,'second.png'),png);
  const args={text:'Two',image:'pixel.png',alt:'First',image2:'second.png',alt2:'Second'};
  const receipt=await f.run('post_send',args);
  expect(f.stored()).toMatchObject({text:'Two',embed:{$type:'app.bsky.embed.images',images:[{image:blob,alt:'First',aspectRatio:{width:1,height:1}},{image:blob,alt:'Second',aspectRatio:{width:1,height:1}}]}});
  expect(f.calls.filter(x=>x==='uploadBlob')).toHaveLength(2);
  expect(await f.run('post_send',args)).toBe(receipt);
  expect(f.calls.filter(x=>x==='uploadBlob')).toHaveLength(2);
  expect(f.calls.filter(x=>x==='createRecord')).toHaveLength(1);
  for(const bad of [{image2:'second.png'},{alt2:'orphan'},{image:'pixel.png',alt:'a',image2:'second.png'},{image:'pixel.png',alt:'a',image2:'second.png',alt2:' '}])
    await expect(f.run('post_send',{text:'x',...bad})).rejects.toThrow();
});
test('concurrent identical drafts have at most one writer',async()=>{
  const f=await fixture(); const results=await Promise.allSettled(Array.from({length:5},()=>f.run('post_send',{text:'simultaneous'})));
  expect(results.some(r=>r.status==='fulfilled')).toBe(true); expect(f.calls.filter(x=>x==='createRecord')).toHaveLength(1);
});
test('upload 429 leaves the original key and timestamp retryable',async()=>{
  const mock={upload429:true}, f=await fixture(mock), args={text:'Retry',image:'pixel.png',alt:'pixel'};
  await expect(f.run('post_send',args)).rejects.toThrow('Upload not confirmed');
  const names=await readdir(f.privateDir);
  expect(names).toHaveLength(1);
  const draft=JSON.parse(await readFile(join(f.privateDir,names[0]),'utf8'));
  mock.upload429=false;
  expect(JSON.parse(await f.run('post_send',args)).uri).toBe(`at://${did}/app.bsky.feed.post/${draft.rkey}`);
  expect(f.stored()?.createdAt).toBe(draft.createdAt);
  expect(f.calls).toEqual(['createSession','uploadBlob','createSession','uploadBlob','createRecord','getRecord']);
});
test('missing record after lost ack stays lookup-only until original URI is visible',async()=>{
  const mock={missing:true}, f=await fixture(mock), args={text:'Wait',image:'pixel.png',alt:'pixel'};
  await expect(f.run('post_send',args)).rejects.toThrow('uncertain');
  await expect(f.run('post_send',args)).rejects.toThrow('uncertain');

  const [reservation]=(await readdir(f.privateDir)).filter(x=>!x.includes('.'));
  const {rkey}=JSON.parse(await readFile(join(f.privateDir,reservation),'utf8'));
  await expect(f.run('post_send',args)).rejects.toThrow(`at://${did}/app.bsky.feed.post/${rkey}`);
  mock.missing=false;
  expect(JSON.parse(await f.run('post_send',args))).toEqual({uri:`at://${did}/app.bsky.feed.post/${rkey}`,cid});
  expect(f.calls).toEqual(['createSession','uploadBlob','createRecord','getRecord','createSession','getRecord','createSession','getRecord','createSession','getRecord']);
});
test('unusable private profile stops dispatch before sign-in',async()=>{
  const f=await fixture();
  await writeFile(f.privateDir,'not a directory');
  await expect(f.run('post_send',{text:'hello'})).rejects.toThrow('Could not prepare private profile');
  expect(f.calls).toEqual([]);
});

test('a URL in the text becomes a link facet with UTF-8 byte offsets and no trailing punctuation',async()=>{
  const f=await fixture(), text='Café 🌱 see https://github.com/RayforceDB/rayforce-pg/tree/v0.1.2#run.';
  await f.run('post_send',{text});
  const url='https://github.com/RayforceDB/rayforce-pg/tree/v0.1.2#run', start=new TextEncoder().encode('Café 🌱 see ').length;
  expect(f.stored()).toMatchObject({text,facets:[{index:{byteStart:start,byteEnd:start+new TextEncoder().encode(url).length},features:[{$type:'app.bsky.richtext.facet#link',uri:url}]}]});
  const plain=await fixture(); await plain.run('post_send',{text:'no link here'});
  expect(plain.stored()).not.toHaveProperty('facets');
});
