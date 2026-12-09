import { expect, test } from 'bun:test';
import { createRecords, type RecordsFetch } from './records';

const did = 'did:plc:' + 'a'.repeat(24), session = { did, accessToken: 'mock-access' };
const profile = 'app.bsky.actor.profile', post = 'app.bsky.feed.post';
// A complete 1×1 RGB PNG (white pixel), with its known raw CID below.
const bytes = new Uint8Array(Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4//8/AAX+Av4N70a4AAAAAElFTkSuQmCC', 'base64'));
const cid = 'bafyrei' + 'a'.repeat(52), blob = { $type: 'blob' as const, size: 69, mimeType: 'image/png' as const, ref: { $link: "bafkreihipckq7aer5qaqz5omoi555ibhvbjzz5yupt7kdgoc6ztcglonjy" } };
const draft = { rkey: '3m22222222222', text: '👩‍🔬', createdAt: '2025-01-01T00:00:00.000Z' };
const prof = { uri: `at://${did}/${profile}/self`, cid };
const posted = { uri: `at://${did}/${post}/${draft.rkey}`, cid };
const absent = () => Response.json({ error: 'RecordNotFound' }, { status: 400 });
function fixture(...queue: (Response | Error)[]) {
  const calls: { url: URL; init: RequestInit }[] = [];
  const fetcher: RecordsFetch = async (url, init) => {
    calls.push({ url: new URL(url), init });
    const response = queue.shift();
    if (!response || response instanceof Error) throw response;
    return response;
  };
  const routes = () => calls.map(({url, init}) => {
    expect(url.origin).toBe('https://bsky.social');
    expect(new Headers(init.headers).get('authorization')).toBe('Bearer mock-access');
    expect(init.redirect).toBe('error');
    expect(init.signal).toBeInstanceOf(AbortSignal);
    expect(url.pathname.startsWith('/xrpc/com.atproto.repo.')).toBe(true);
    return url.pathname.split('.').pop();
  });
  return { api: createRecords(session, did, fetcher), calls, routes, body: (i: number) => JSON.parse(String(calls[i].init.body)) };
}
test('pins the verified session before handling credentials', () => {
  expect(() => createRecords(session, did + 'b', async () => { throw Error(); })).toThrow('Invalid hosted session');
});
test('profile writes preserve extension fields and compare the CID read from self', async () => {
  const value = { $type: profile, extension: { hidden: true }, description: 'keep' };
  const f = fixture(Response.json({ ...prof, value }), Response.json(prof));
  expect(await f.api.updateProfile({ displayName: 'new' })).toEqual(prof);
  expect(f.routes()).toEqual(['getRecord','putRecord']);
  expect(Object.fromEntries(f.calls[0].url.searchParams)).toEqual({ repo: did, collection: profile, rkey: 'self' });
  expect(f.body(1)).toEqual({ repo: did, collection: profile, rkey: 'self', swapRecord: cid, record: { ...value, displayName: 'new' } });
});
test('an absent profile is create-only; unreadable profiles are never treated as absent', async () => {
  const f = fixture(absent(), Response.json(prof));
  await f.api.updateProfile({ avatar: blob });
  expect(f.routes()).toEqual(['getRecord','createRecord']);
  expect(f.body(1).record).toEqual({ $type: profile, avatar: blob });
  for (const response of [new Response('', { status: 404 }), Response.json({ ...prof, uri: 'at://elsewhere', value: { $type: profile } }), Response.json({ ...prof, cid: 'bogus', value: { $type: profile } })]) {
    const f = fixture(response);
    await expect(f.api.updateProfile({ description: '' })).rejects.toThrow();
    expect(f.routes()).toEqual(['getRecord']);
  }
});
test('CAS conflicts fail closed and never expose upstream messages', async () => {
  const f = fixture(Response.json({ ...prof, value: { $type: profile } }), Response.json({ error: 'InvalidSwap', message: session.accessToken }, { status: 400 }));
  await expect(f.api.updateProfile({ banner: blob })).rejects.toThrow('Profile update not confirmed');
  expect(f.routes()).toEqual(['getRecord','putRecord']);
});
test('uploads PNG bytes and checks the blob receipt', async () => {
  const f = fixture(Response.json({ blob }), Response.json({ blob: { ...blob, size: 9 } }), Response.json({ blob: { ...blob, ref: { $link: "bafkrei" + "a".repeat(52) } } }));
  expect(await f.api.uploadPng(bytes)).toEqual(blob);
  expect(new Headers(f.calls[0].init.headers).get('Content-Type')).toBe('image/png');
  expect(f.calls[0].init.body).toEqual(bytes);
  await expect(f.api.uploadPng(bytes)).rejects.toThrow();
  await expect(f.api.uploadPng(bytes)).rejects.toThrow('Incorrect blob CID');
  await expect(f.api.uploadPng(Uint8Array.of(1))).rejects.toThrow();
  expect(f.routes()).toEqual(['uploadBlob','uploadBlob','uploadBlob']);
});
test('incomplete reads of a normal PNG never reach uploadBlob', async () => {
  const f = fixture();
  for (const length of [8, 32, 33, bytes.length - 12, bytes.length - 1]) {
    await expect(f.api.uploadPng(bytes.subarray(0, length))).rejects.toThrow('Invalid PNG input');
  }
  expect(f.calls).toHaveLength(0);
});
test('creates an image post with alt text at the explicit key', async () => {
  const f = fixture(Response.json(posted));
  expect(await f.api.createPost({ ...draft, image: { blob, alt: 'A diagram' } })).toEqual(posted);
  expect(f.body(0)).toEqual({ repo: did, collection: post, rkey: draft.rkey, record: { $type: post, createdAt: draft.createdAt, text: draft.text, embed: { $type: 'app.bsky.embed.images', images: [{ image: blob, alt: 'A diagram' }] } } });
  expect(f.routes()).toEqual(['createRecord']);
});
test('lost acknowledgement requires matching content at exactly the same key', async () => {
  const value = { text: draft.text, $type: post, createdAt: draft.createdAt };
  for (const first of [new Error(session.accessToken), Response.json({ ...posted, cid: 'bad' }), new Response('', { status: 502 })]) {
    const f = fixture(first, Response.json({ ...posted, value }));
    expect(await f.api.createPost(draft)).toEqual(posted);
    expect(f.routes()).toEqual(['createRecord','getRecord']);
    expect(Object.fromEntries(f.calls[1].url.searchParams)).toEqual({ repo: did, collection: post, rkey: draft.rkey });
  }
  for (const lookup of [absent(), Response.json({ ...posted, value: { ...value, text: 'collision' } })]) {
    const f = fixture(new Error(session.accessToken), lookup);
    await expect(f.api.createPost(draft)).rejects.toThrow('Post not confirmed at draft key');
    expect(f.routes()).toEqual(['createRecord','getRecord']);
  }
});
test('grapheme and byte limits apply before network I/O', async () => {
  const f = fixture(Response.json(posted));
  await f.api.createPost({ ...draft, text: 'e\u0301'.repeat(300) });
  for (const patch of [{ text: 'e\u0301'.repeat(301) }, { text: 'a' + '\u0301'.repeat(1600) }, { rkey: '../key' }, { image: { blob, alt: ' ' } }]) {
    await expect(f.api.createPost({ ...draft, ...patch })).rejects.toThrow();
  }
  await expect(f.api.updateProfile({ displayName: 'x'.repeat(65) })).rejects.toThrow();
  expect(f.routes()).toEqual(['createRecord']);
});
test('deletes a post only after reading it, guards with its CID and confirms it is gone', async () => {
  const f = fixture(Response.json({ ...posted, value: { $type: post, text: 'x', createdAt: draft.createdAt } }), Response.json({}), absent());
  expect(await f.api.deletePost(draft.rkey)).toEqual({ uri: posted.uri, deleted: true });
  expect(f.routes()).toEqual(['getRecord', 'deleteRecord', 'getRecord']);
  expect(f.body(1)).toEqual({ repo: did, collection: post, rkey: draft.rkey, swapRecord: cid });
});
test('delete refuses a bad key, a missing post, a rejected swap and a post that survives', async () => {
  const there = () => Response.json({ ...posted, value: { $type: post, text: 'x', createdAt: draft.createdAt } });
  const bad = fixture();
  await expect(bad.api.deletePost('../self')).rejects.toThrow('Invalid post key');
  expect(bad.calls.length).toBe(0);
  const gone = fixture(absent());
  await expect(gone.api.deletePost(draft.rkey)).rejects.toThrow('Post not found');
  expect(gone.routes()).toEqual(['getRecord']);
  const swap = fixture(there(), Response.json({ error: 'InvalidSwap' }, { status: 400 }));
  await expect(swap.api.deletePost(draft.rkey)).rejects.toThrow('Delete not confirmed');
  const stays = fixture(there(), Response.json({}), there());
  await expect(stays.api.deletePost(draft.rkey)).rejects.toThrow('still present');
});
