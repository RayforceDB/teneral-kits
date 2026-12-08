import {expect, test} from 'bun:test';
import {join} from 'node:path';
import {rm} from 'node:fs/promises';
import kit from './index';
import manifest from './kit.json';
import type {RecordsFetch} from './records';

const root = process.env.TENERAL_DIR ?? join(import.meta.dir, '..', '..', 'teneral');

test('loads the five tools with the real kit core and validates input before connecting', async () => {
  const {bench} = await import(join(root, 'test/body/kit-bench.ts'));
  const b = bench('bluesky', manifest);
  try {
    let requests = 0;
    const {tools} = kit(b, async () => { requests++; throw Error('unexpected network request'); });
    expect(tools.map(t => t.spec.name)).toEqual(['bluesky_profile_view','bluesky_profile_patch','bluesky_profile_set_banner','bluesky_post_send','bluesky_post_text']);
    await expect(tools[0]!.run({}, b.ctx)).rejects.toThrow('setup');
    await expect(tools[2]!.run({}, b.ctx)).rejects.toThrow('Invalid arguments');
    await expect(tools[3]!.run({text:'\uD800'}, b.ctx)).rejects.toThrow('Unicode');
    await expect(tools[1]!.run({bio:'Café 🌱'}, b.ctx)).rejects.toThrow('setup');
    const textTool = tools[4]!;
    expect(textTool.spec.parameters).toEqual({
      type: 'object', additionalProperties: false, required: ['text'],
      properties: {text: {type: 'string', description: 'Nonblank post text.'}},
    });
    for (const args of [{}, {text: 1}, {text: 'Hello', image: 'pixel.png'}, {text: 'Hello', alt: 'pixel'}, {text: 'Hello', extra: ''}]) {
      await expect(textTool.run(args, b.ctx)).rejects.toThrow('Invalid arguments');
    }
    await expect(textTool.run({text: ' \n'}, b.ctx)).rejects.toThrow('Specify post text');
    await expect(textTool.run({text: '\uD800'}, b.ctx)).rejects.toThrow('Unicode');
    await expect(textTool.run({text: 'x'.repeat(301)}, b.ctx)).rejects.toThrow('Text is too long');
    await expect(textTool.run({text: 'a' + '\u0301'.repeat(1500)}, b.ctx)).rejects.toThrow('Text is too long');
    expect(requests).toBe(0);
  } finally { b.dispose(); await rm(b.dir, {recursive:true, force:true}); }
});

test.each([
  ['bluesky_post_text', 'bluesky_post_send'],
  ['bluesky_post_send', 'bluesky_post_text'],
])('%s and %s recover the same text-only draft after a lost acknowledgement', async (first, second) => {
  const {bench} = await import(join(root, 'test/body/kit-bench.ts'));
  const {MaybeSent} = await import(join(root, 'body/chat-tools.ts'));
  const did = 'did:plc:k7sry5juqpwopzirk3zvdoam';
  const accessJwt = 'mock.' + Buffer.from(JSON.stringify({sub: did, scope: 'com.atproto.appPass'})).toString('base64url') + '.mock';
  const cid = 'bafyreia' + 'bcdef'.repeat(10) + 'a';
  const collection = 'app.bsky.feed.post';
  const args = {text: 'Café 🌱'};
  const b = bench('bluesky', manifest, {settings: {did, app_password: 'mock-mock-mock-mock'}});
  try {
    let stored: {rkey: string; uri: string; value: unknown} | undefined;
    let visible = false;
    const routes: string[] = [];
    const fetcher: RecordsFetch = async (target, init) => {
      const url = new URL(target);
      expect(url.origin).toBe('https://bsky.social');
      const route = url.pathname.split('.').at(-1)!;
      routes.push(route);
      switch (route) {
        case 'createSession': return Response.json({did, accessJwt});
        case 'createRecord': {
          const {repo, collection: type, rkey, record} = JSON.parse(String(init.body));
          expect({repo, type, record}).toEqual({
            repo: did, type: collection,
            record: {$type: collection, text: args.text, createdAt: expect.any(String)},
          });
          stored = {rkey, uri: `at://${did}/${collection}/${rkey}`, value: record};
          throw Error('lost acknowledgement');
        }
        case 'getRecord': {
          expect(stored).toBeDefined();
          expect(Object.fromEntries(url.searchParams)).toEqual({repo: did, collection, rkey: stored!.rkey});
          return visible ? Response.json({uri: stored!.uri, cid, value: stored!.value})
            : Response.json({error: 'RecordNotFound'}, {status: 400});
        }
        default: throw Error('Unexpected mocked route: ' + route);
      }
    };
    const run = (name: string) => kit(b, fetcher).tools.find(t => t.spec.name === name)!.run(args, b.ctx);

    await expect(run(first)).rejects.toBeInstanceOf(MaybeSent);
    await expect(run(second)).rejects.toThrow(stored!.uri);
    visible = true;
    expect(JSON.parse(await run(second))).toEqual({uri: stored!.uri, cid});
    expect(routes).toEqual(['createSession', 'createRecord', 'getRecord', 'createSession', 'getRecord', 'createSession', 'getRecord']);
  } finally { b.dispose(); await rm(b.dir, {recursive:true, force:true}); }
});
