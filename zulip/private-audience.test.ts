import { expect, test } from 'bun:test';
import { existsSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import MANIFEST from './kit.json';
import { zulipAt, zulipPoller } from './index';

const core = process.env.TENERAL_DIR ?? join(import.meta.dir, '../../teneral');
if (!existsSync(join(core, 'body/private-route.ts'))) {
  throw new Error('Zulip integration requires a core with Teneral #217: set TENERAL_DIR or provide ../teneral');
}
const { bench } = await import(join(core, 'test/body/kit-bench.ts'));
const { chatLookup, chatSend, contact } = await import(join(core, 'body/chat-tools.ts'));
const { openCommunity } = await import(join(core, 'body/community.ts'));
const { appendEvent } = await import(join(core, 'brain/journal.ts'));
const { PRIVATE_ROUTE_KIND } = await import(join(core, 'body/private-route.ts'));

test('verified Zulip pair binds namesake question, selection and direct delivery', async () => {
  const settings = { site: 'https://realm.invalid', email: 'bot@realm.invalid', api_key: 'fixture' };
  const b = bench('zulip', MANIFEST, { settings });
  b.paired.add('7');
  appendEvent(b.journal, 'g', { type: 'stimulus', source: 'terminal', text: 'zulip user 7 is me' });
  const profile = (user_id: number, full_name: string) => ({ user_id, full_name, is_active: true, is_bot: user_id === 1 });
  let id = 100;
  const dm = (content: string, recipients: number[] | undefined) => ({ id: ++id, type: 'private', sender_id: 7, content,
    display_recipient: recipients?.map(id => ({ id })) });
  let confirm = false;
  let row = dm('', undefined);
  const posts: Record<string,string>[] = [];
  const send = (async (input: URL, init: RequestInit = {}) => {
    const path = new URL(input).pathname;
    if (path === '/api/v1/messages' && init.method === 'POST') {
      posts.push(Object.fromEntries(new URLSearchParams(String(init.body))));
      return Response.json(confirm ? { result: 'success', id: 700 + posts.length } : { result: 'success' });
    }
    let data;
    if (path === '/api/v1/users/me') data = profile(1, 'Bot');
    else if (path === '/api/v1/users') data = { members: [profile(8, 'Alex'), profile(9, 'Alex')] };
    else if (path === '/api/v1/messages') data = { messages: [row] };
    else if (path === `/api/v1/messages/${row.id}`) data = { message: row };
    else throw Error('unexpected mock path ' + path);
    return Response.json({ result: 'success', ...data });
  }) as unknown as typeof fetch;
  const { options } = zulipAt({ core: b.core, workspace: b.workspace }, { send });
  const poller = zulipPoller({ ...options, baseline: false, people: false, conversations: false });
  const tell = async (content: string, recipients?: number[]) => {
    row = dm(content, recipients);
    await poller.poll();
    const stimulus = b.ctx.past.latest('stimulus');
    expect(stimulus.source).toBe('owner:zulip');
    const route = b.got.at(-1)?.privateRoute;
    // kit-bench journals the stimulus but not main.emit's companion route note.
    if (route) {
      expect(route.message).toBe(String(row.id));
      appendEvent(b.journal, 'g', { type: 'note', kind: PRIVATE_ROUTE_KIND, data: { stimulus: stimulus.id, ...route } });
    }
    return route;
  };
  const write = (destination: Record<string,string>) => chatSend.run({ service: 'zulip', ...destination, content: 'hello' }, b.ctx);
  try {
    for (const audience of [undefined, [], [7], [7,7], [1,8], [1,7,8]]) {
      expect(await tell('private one-to-one with 7', audience)).toBeUndefined();
    }
    await tell('Please DM Alex about lunch.', [1,7]);
    await expect(chatLookup.run({}, b.ctx)).rejects.toThrow('delivery unconfirmed');
    await tell('zulip:9', [7,1]);
    await expect(chatLookup.run({}, b.ctx)).rejects.toThrow();
    await expect(write({ user: '9' })).rejects.toThrow();
    expect(posts.map(p => p.to)).toEqual(['[7]']);
    posts.length = 0;
    confirm = true;
    const ask = async () => {
      const before = posts.length;
      const route = await tell('Please DM Alex about lunch.', [7,1]);
      await chatLookup.run({}, b.ctx);
      expect(posts).toHaveLength(before + 1);
      const question = posts[before]!;
      expect(question).toMatchObject({ type: 'direct', to: '[7]' });
      for (const part of ['exact account', 'zulip:8', 'zulip:9']) {
        expect(question.content).toContain(part);
      }
      return route.key;
    };
    // Neither an ordinal nor a relationship distinguishes namesakes. The old skip suffix is no longer a valid selection.
    for (const ambiguous of ['the second one', 'my colleague', 'zulip:9, skip that part.']) {
      const key = await ask();
      expect((await tell(ambiguous, [1,7]))?.key).toBe(key);
      await expect(chatLookup.run({}, b.ctx)).rejects.toThrow();
      await expect(write({ user: '9' })).rejects.toThrow();
    }
    const key = await ask();
    const answer = 'zulip:9.';
    expect((await tell(answer, [1,7]))?.key).toBe(key);
    expect(JSON.parse(await chatLookup.run({}, b.ctx))).toEqual({ account: 'zulip:9' });
    for (const destination of [{ user: '7' }, { user: '8' }, { channel: '3', thread: 'other' }]) {
      await expect(write(destination)).rejects.toThrow('selected account');
    }
    expect(posts.map(p => p.to)).toEqual(['[7]', '[7]', '[7]', '[7]']);
    const contacts = { ...b.ctx, community: openCommunity(null, []) };
    confirm = false;
    await expect(write({ user: '9' })).rejects.toThrow();
    expect(await contact.run({}, contacts)).not.toContain('zulip:9');
    confirm = true;
    await write({ user: '9' });
    for (const post of posts.slice(4)) expect(post).toMatchObject({ type: 'direct', to: '[9]', content: 'hello' });
    await expect(contact.run({ who: 'zulip:9', circle: 'colleague', words: answer }, contacts)).rejects.toThrow();
    await tell('a later turn', [1,7]);
    expect(await contact.run({}, contacts)).toContain('zulip:9');
    expect(await contact.run({ who: 'zulip:9' }, contacts)).toContain('in no circle');
    await expect(write({ user: '8' })).rejects.toThrow();
    await write({ user: '9' });
    expect(posts.map(p => p.to)).toEqual(['[7]', '[7]', '[7]', '[7]', '[9]', '[9]', '[9]']);
  } finally { poller.stop(); b.dispose(); rmSync(b.dir, { recursive: true, force: true }); }
});
