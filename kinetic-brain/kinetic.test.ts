import { afterEach, expect, test } from 'bun:test';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fakeHub } from './fake-hub';
import { kinetic, summary } from './index';
import { CURSOR_KIND, originOf, reader } from './hub';
import kit from './index';

// The kit over the body's real core, from a checkout of the species (TENERAL_DIR, or ../teneral
// beside this repository), against a hub of the test's own (fake-hub.ts): nothing here reaches a hub.

const TENERAL = process.env.TENERAL_DIR ?? join(import.meta.dir, '..', '..', 'teneral');
const { bench } = await import(join(TENERAL, 'test', 'body', 'kit-bench.ts'));
const MANIFEST = JSON.parse(readFileSync(join(import.meta.dir, 'kit.json'), 'utf8'));
const QUIET = 'kit.quiet.v1';
const TOKEN = 'kht_brain-token-for-the-test-0123456789';
const HUB = 'https://hub.test';

const cleanup: (() => void)[] = [];
afterEach(() => { for (const f of cleanup.splice(0).reverse()) f(); });

async function until(what: () => boolean, ms = 3000): Promise<void> {
  const end = Date.now() + ms;
  while (!what()) {
    if (Date.now() > end) throw new Error('waited in vain');
    await Bun.sleep(5);
  }
}

/** A hub and an agent on it: the bench, the kit with its sensor started, and the addresses the agent watches. */
function brain(o: { hub?: ReturnType<typeof fakeHub>; dir?: string; watched?: string[]; token?: string } = {}) {
  const hub = o.hub ?? fakeHub({ tokens: { [TOKEN]: 'brain' } });
  if (o.hub === undefined) cleanup.push(hub.stop);
  const watched = new Set(o.watched ?? []);
  const b = bench('kinetic-brain', MANIFEST, { settings: { hub: HUB, token: o.token ?? TOKEN }, concerns: (a: string) => watched.has(a), ...(o.dir ? { dir: o.dir } : {}) });
  const k = kinetic({ core: b.core, endpoint: hub.origin, backoff: { min: 20, max: 100 }, settleMs: 20 });
  let stop = k.sensors[0]!();
  cleanup.push(() => { stop(); b.dispose(); });
  if (o.dir === undefined) cleanup.push(() => rmSync(b.dir, { recursive: true, force: true }));
  const quiet = (): { about: string; text: string }[] => b.notes(QUIET) as { about: string; text: string }[];
  const tool = (name: string) => k.tools.find((t) => t.spec.name === name)!;
  return { hub, b, k, watched, quiet, tool, stop: () => { stop(); stop = () => {}; } };
}
const texts = (b: { got: { text: string }[] }): string[] => b.got.map((s) => s.text);
/** Connected, with the line said once at a first look at a hub taken off what the agent was told. */
async function ready(x: { k: { bus: { status: () => { connected: boolean } } }; b: { got: { text: string }[] } }): Promise<void> {
  await until(() => x.k.bus.status().connected && x.b.got.some((s) => s.text.includes(' hub.connected: ')));
  x.b.got.splice(0, x.b.got.findIndex((s) => s.text.includes(' hub.connected: ')) + 1);
}

test('the brain authenticates with its token, takes the log as the past at first, and hears what follows', async () => {
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' } });
  cleanup.push(hub.stop);
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'alice' }, kind: 'question', text: '@brain old question', mentions: ['brain'] });
  const { b, k } = brain({ hub });
  await until(() => k.bus.status().connected);
  expect(hub.auths).toEqual([TOKEN]);
  expect(hub.subscribes).toEqual([{ topics: ['tasks', 'rooms', 'projects'] }]);
  expect(k.bus.status()).toMatchObject({ hub: HUB, brain: 'brain', connected: true });
  // The first look set down where the log stood, and told nothing of what lay there.
  await until(() => b.notes(CURSOR_KIND).length > 0);
  expect(b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: 1 });
  // Told once, about nothing: what the brain now is, and the addresses that wake it.
  await until(() => b.got.length === 1);
  expect(b.got[0].text).toStartWith('Kinetic #1 hub.connected: you are now the brain of the Kinetic hub https://hub.test, by its token "brain".');
  expect(b.got[0].text).toContain('"Coordinate the Kinetic hub: tasks https://hub.test/tasks, approvals https://hub.test/waiting, projects https://hub.test/projects"');
  b.got.splice(0);
  hub.push('room.message', '#octo/proj', { from: { kind: 'person', login: 'bob' }, kind: 'question', text: 'Which role for flaky CI? @brain', mentions: ['brain'] });
  await until(() => b.got.length === 1);
  expect(b.got[0].source).toBe('agent:kinetic-brain');
  expect(b.got[0].text).toStartWith('Kinetic #2 room.message: @bob mentions @brain in #octo/proj (https://hub.test/r/octo/proj), a question, message 2:\n> Which role for flaky CI? @brain');
  expect(b.got[0].text).toContain('kinetic_post {room: "#octo/proj", reply_to: 2, kind: "answer"}');
  expect(JSON.stringify(b.events())).not.toContain(TOKEN);
});

test('each event is told about its board address, so the gate decides; noise and the brain\'s own words are not told', async () => {
  const x = brain(), { hub, b, k, quiet, watched } = x;
  await ready(x);
  hub.tasks.set('7', { id: 7, repo: 'octo/proj', kind: 'issue', number: 3, role: 'fix', title: 'Crash', attempts: [{ n: 1, outcome: 'failed' }] });
  hub.push('task.journal', '7', { attempt: 1, n: 0, entries: [{ type: 'assistant' }] });
  hub.push('task.usage', '7', { attempt: 1, input_tokens: 5, output_tokens: 5 });
  hub.push('task.opened', '7', { repo: 'octo/proj', kind: 'issue', number: 3, ref: 'main', role: 'fix', title: 'Crash' });
  hub.push('project.added', 'octo/new', {});
  hub.push('room.message', '#task/7', { from: { kind: 'agent', login: 'carol', task: 7 }, kind: 'approval.request', text: 'May I force-push?', mentions: ['brain'] });
  hub.push('task.waiting', '7', { attempt: 1, request: 5 });
  hub.push('task.released', '7', { attempt: 1, reason: 'failed', detail: 'tests failed' });
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'dave' }, kind: 'message', text: 'hello all', mentions: [] });
  hub.push('room.message', '#lobby', { from: { kind: 'brain', name: 'brain' }, kind: 'message', text: 'my own words', mentions: [] });
  await until(() => k.bus.status().seq === 9);
  await k.bus.settled();
  expect(b.got).toEqual([]);
  const abouts = quiet().map((q) => [q.text.split(':')[0], q.about]);
  expect(abouts).toEqual([
    ['Kinetic #3 task.opened', 'https://hub.test/tasks'],
    ['Kinetic #4 project.added', 'https://hub.test/projects'],
    ['Kinetic #5 approval.request', 'https://hub.test/waiting'],
    ['Kinetic #7 task.released', 'https://hub.test/t/7'],
    ['Kinetic #8 room.message', 'https://hub.test/r/lobby'],
  ]);
  expect(quiet()[2].text).toContain('task 7, fix of octo/proj#3 "Crash" (https://hub.test/t/7; https://github.com/octo/proj/issues/3)');
  expect(quiet()[2].text).toContain('kinetic_decide {request: 5');
  // Watched, the same kinds wake the agent; a second failure of the task is the hub's, not the task's.
  for (const a of ['https://hub.test/tasks', 'https://hub.test/waiting']) watched.add(a);
  hub.tasks.set('7', { ...hub.tasks.get('7'), attempts: [{ n: 1, outcome: 'failed' }, { n: 2, outcome: 'failed' }] });
  hub.push('task.released', '7', { attempt: 2, reason: 'failed', detail: 'again' });
  hub.push('task.opened', '8', { repo: 'octo/proj', kind: 'pr', number: 9, ref: 'abc', role: 'review', title: 'Speed up' });
  await until(() => b.got.length === 2);
  expect(texts(b)[0]).toContain('attempt 2 failed (2 failed, 2 released of 2 attempts so far)');
  expect(texts(b)[0]).toContain('It keeps stumbling');
  expect(texts(b)[1]).toContain('new task 8, review of octo/proj#9 "Speed up" (https://hub.test/t/8; https://github.com/octo/proj/pull/9)');
});

test('an answer to the brain\'s own message is said to it, like a mention', async () => {
  const x = brain(), { hub, b, tool } = x;
  await ready(x);
  const posted = JSON.parse(await tool('kinetic_post').run({ room: '#octo/proj', text: 'Who owns the CI? @alice', mentions: ['@alice'] }));
  expect(hub.calls.at(-1)).toEqual({ tool: 'room_post', args: { room: '#octo/proj', text: 'Who owns the CI? @alice', mentions: ['alice'] }, auth: 'brain' });
  hub.push('room.message', '#octo/proj', { from: { kind: 'person', login: 'alice' }, kind: 'answer', text: 'I do', mentions: [], reply_to: posted.seq });
  await until(() => b.got.length === 1);
  expect(b.got[0].text).toContain(`@alice answers your message ${posted.seq} in #octo/proj`);
});

test('after a restart it resumes from where it read, tells what it missed, and nothing twice', async () => {
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' } });
  cleanup.push(hub.stop);
  const first = brain({ hub });
  await ready(first);
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'a' }, kind: 'message', text: '@brain one', mentions: ['brain'] });
  await until(() => first.b.got.length === 1);
  first.stop();
  await first.k.bus.settled();
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'a' }, kind: 'message', text: '@brain two, while it was away', mentions: ['brain'] });
  const second = brain({ hub, dir: first.b.dir });
  cleanup.push(() => rmSync(first.b.dir, { recursive: true, force: true }));
  await until(() => second.b.got.length === 1);
  expect(hub.subscribes.at(-1)).toEqual({ topics: ['tasks', 'rooms', 'projects'], since: 1 });
  expect(second.b.got[0].text).toContain('@brain two, while it was away');
  // Told already, though the cursor had not moved past it: not told again.
  const told = second.b.events().filter((e: { type: string; source?: string }) => e.type === 'stimulus' && e.source === 'agent:kinetic-brain');
  expect(told.map((e: { text: string }) => e.text.split(':')[0])).toEqual(['Kinetic #0 hub.connected', 'Kinetic #1 room.message', 'Kinetic #2 room.message']);
});

test('when the hub drops the socket it connects again with since, and loses nothing', async () => {
  const x = brain(), { hub, b, k } = x;
  await ready(x);
  hub.drop();
  await until(() => !k.bus.status().connected);
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'a' }, kind: 'message', text: '@brain said while you were away', mentions: ['brain'] });
  await until(() => b.got.length === 1);
  expect(hub.connections()).toBe(2);
  expect(hub.subscribes.at(-1)?.since).toBe(0);
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'a' }, kind: 'message', text: '@brain and after', mentions: ['brain'] });
  await until(() => b.got.length === 2);
  expect(texts(b).map((t) => t.split(':')[0])).toEqual(['Kinetic #1 room.message', 'Kinetic #2 room.message']);
});

test('a token the hub does not know is said once as a trouble, and tried again later', async () => {
  const { hub, b, k } = brain({ token: 'kht_not-the-brains-token-000000000' });
  await until(() => hub.connections() >= 3);
  expect(k.bus.status().connected).toBe(false);
  expect(b.logs.filter((l: string) => l.includes('refused'))).toEqual(['[kinetic-brain] kinetic: the hub\'s bus refused: Unknown token']);
  expect(b.logs.join('\n')).not.toContain('kht_');
});

test('the tools call the hub\'s MCP with the token, as the hub names its tools', async () => {
  const { hub, tool } = brain();
  hub.tasks.set('4', { id: 4, repo: 'octo/proj', role: 'fix', state: 'open', patch: 'diff --git a b', journal: [
    { type: 'assistant', message: { content: [{ type: 'text', text: 'Looking at the crash.' }, { type: 'tool_use', name: 'Bash', input: {} }] } },
    { type: 'room.message', seq: 12, from: { kind: 'person', login: 'alice' }, kind: 'question', text: 'Any news?' },
    { type: 'result', result: 'Fixed by checking null.' },
  ] });
  const task = JSON.parse(await tool('kinetic_task').run({ id: 4 }));
  expect(hub.calls.at(-1)).toEqual({ tool: 'task_get', args: { id: '4', journal: true }, auth: 'brain' });
  expect(task).toMatchObject({ id: 4, patch_chars: 14, thread: ['#12 @alice question: Any news?'], journal: { entries: 2, kinds: { assistant: 1, result: 1 } } });
  expect(task.journal.last).toEqual(['assistant: Looking at the crash. [tool Bash]', 'result: Fixed by checking null.']);
  expect(task.patch).toBeUndefined();

  await tool('kinetic_prioritize').run({ id: 4, priority: '5' });
  expect(hub.calls.at(-1)).toMatchObject({ tool: 'task_prioritize', args: { id: '4', priority: 5 } });
  await tool('kinetic_role_define').run({ name: 'triage', prompt: 'Label and route it.', extra: 'dropped' });
  expect(hub.calls.at(-1)).toMatchObject({ tool: 'role_define', args: { name: 'triage', prompt: 'Label and route it.' } });
  await expect(tool('kinetic_role_remove').run({ name: 'ghost' })).rejects.toThrow('the hub refused: No role ghost');
  await expect(tool('kinetic_cancel').run({})).rejects.toThrow('missing argument: id');
  expect(JSON.parse(await tool('kinetic_roles').run({}))).toEqual([{ name: 'review', prompt: 'Review it.', version: 1 }]);

  hub.waiting.push({ request: 30, room: '#task/4', task: 4, text: 'May I delete the branch?' });
  await tool('kinetic_decide').run({ request: 30, decision: 'deny', text: 'Keep it; open a new one.' });
  expect(hub.calls.at(-1)).toEqual({ tool: 'room_post', args: { room: '#task/4', text: 'Keep it; open a new one.', kind: 'approval.reply', reply_to: 30, decision: 'deny' }, auth: 'brain' });
  await expect(tool('kinetic_decide').run({ request: 31, decision: 'approve', text: 'ok' })).rejects.toThrow('request 31 is not waiting');

  hub.push('task.journal', '4', { attempt: 1, n: 0, entries: [{ type: 'assistant', text: 'long words' }, { type: 'result' }] });
  const events = JSON.parse(await tool('kinetic_events').run({ since: '0' }));
  expect(hub.calls.at(-1)?.args).toEqual({ since: 0 });
  expect(events.at(-1)).toMatchObject({ type: 'task.journal', data: { attempt: 1, n: 0, entries: 2 } });
  expect(hub.calls.every((c) => c.auth === 'brain')).toBe(true);
});

test('reading of one event, and the addresses as the body takes them', async () => {
  expect(originOf('hub.example.org/')).toBe('https://hub.example.org');
  expect(originOf('http://hub.example.org')).toBeNull();
  const read = reader({ origin: HUB, self: () => 'brain', posted: new Set(), requests: new Set([5]), task: async () => null });
  expect(await read({ seq: 6, ts: 0, type: 'task.waiting', subject: '7', data: { attempt: 1, request: 5 } })).toBeNull();
  expect((await read({ seq: 9, ts: 0, type: 'task.waiting', subject: '7', data: { attempt: 2, request: 8 } }))?.about).toBe('https://hub.test/waiting');
  expect((await read({ seq: 10, ts: 0, type: 'task.opened', subject: '11', data: { repo: 'o/r', role: 'fix', number: 1, title: 't', parent: '7' } }))?.about).toBe('https://hub.test/t/7');
  expect((await read({ seq: 11, ts: 0, type: 'task.abandoned', subject: '7', data: { failures: 3 } }))?.about).toBe('https://hub.test/tasks');
  for (const type of ['task.journal', 'task.checkpoint', 'task.usage', 'task.assigned', 'node.ready', 'hub.capacity', 'task.prioritized']) expect(await read({ seq: 12, ts: 0, type, subject: '7', data: {} })).toBeNull();
  expect(summary([]).journal).toEqual({ entries: 0, kinds: {}, last: [] });
});

test('the kit loads as the body loads it, and says the hub\'s addresses in its prompt within the cap', () => {
  const b = bench('kinetic-brain', MANIFEST, { settings: { hub: HUB, token: TOKEN } });
  cleanup.push(() => { b.dispose(); rmSync(b.dir, { recursive: true, force: true }); });
  const made = kit({ core: b.core });
  expect(made.tools.map((t) => t.spec.name).every((n) => n.startsWith('kinetic_'))).toBe(true);
  expect(made.sensors).toHaveLength(1);
  expect(made.prompt).toContain('https://hub.test/waiting');
  const said = readFileSync(join(import.meta.dir, 'prompt.md'), 'utf8').trim();
  expect(`${said}\n\n${made.prompt}`.length).toBeLessThanOrEqual(2000);
});
