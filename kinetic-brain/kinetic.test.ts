import { afterEach, expect, test } from 'bun:test';
import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { fakeHub } from './fake-hub';
import { contextOf, kinetic, summary } from './index';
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
function brain(o: { hub?: ReturnType<typeof fakeHub>; dir?: string; watched?: string[]; token?: string; digestMs?: number; idleQuietMs?: number } = {}) {
  const hub = o.hub ?? fakeHub({ tokens: { [TOKEN]: 'brain' } });
  if (o.hub === undefined) cleanup.push(hub.stop);
  const watched = new Set(o.watched ?? []);
  const b = bench('kinetic-brain', MANIFEST, { settings: { hub: HUB, token: o.token ?? TOKEN }, concerns: (a: string) => watched.has(a), ...(o.dir ? { dir: o.dir } : {}) });
  const k = kinetic({ core: b.core, endpoint: hub.origin, backoff: { min: 20, max: 100 }, settleMs: 20, digestMs: o.digestMs ?? 60_000, ...(o.idleQuietMs !== undefined ? { idleQuietMs: o.idleQuietMs } : {}) });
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
  hub.projects.push({ repo: 'octo/proj', open: 1, done: 0, assigned: 0 }, { repo: 'octo/lib', open: 0, done: 2, assigned: 0 });
  const { b, k } = brain({ hub });
  await until(() => k.bus.status().connected);
  expect(hub.auths).toEqual([TOKEN]);
  expect(hub.subscribes).toEqual([{ topics: ['tasks', 'rooms', 'projects', 'items', 'results', 'capacity', 'rules'] }]);
  expect(k.bus.status()).toMatchObject({ hub: HUB, lead: 'brain', connected: true });
  // The first look set down where the log stood, and told nothing of what lay there.
  await until(() => b.notes(CURSOR_KIND).length > 0);
  expect(b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: 1 });
  // Told once, about nothing: what the brain now is, and the addresses that wake it.
  await until(() => b.got.length === 1);
  expect(b.got[0].text).toStartWith('Kinetic #1 hub.connected: you are now the lead of the Kinetic hub https://hub.test, by its token "brain", and run it');
  // The intention that watches it all, with each project's board, for the brain to hold.
  expect(b.got[0].text).toContain('"Coordinate the Kinetic hub: tasks https://hub.test/tasks, approvals https://hub.test/waiting, projects and their issues and pull requests https://hub.test/projects"');
  b.got.splice(0);
  hub.push('room.message', '#octo/proj', { from: { kind: 'person', login: 'bob' }, kind: 'question', text: 'Which role for flaky CI? @brain', mentions: ['brain'] });
  await until(() => b.got.length === 1);
  expect(b.got[0].source).toBe('agent:kinetic-brain');
  expect(b.got[0].text).toStartWith('Kinetic #2 room.message: @bob mentions @lead in #octo/proj (https://hub.test/r/octo/proj), a question, message 2:\n> Which role for flaky CI? @brain');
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
  expect(hub.subscribes.at(-1)).toEqual({ topics: ['tasks', 'rooms', 'projects', 'items', 'results', 'capacity', 'rules'], since: 1 });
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
  const x = brain(), { hub, tool } = x;
  await ready(x);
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
  expect(JSON.parse(await tool('kinetic_roles').run({}))).toEqual([{ name: 'review', prompt: 'Review it.', version: 1 }, { name: 'triage', prompt: 'Label and route it.', version: 1 }]);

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
  // A pull request a task published is the task's; an item event without a project or number is not told.
  expect((await read({ seq: 13, ts: 0, type: 'item.opened', subject: 'o/r#5', data: { repo: 'o/r', number: 5, kind: 'pr', title: 't', task: 7 } }))?.about).toBe('https://hub.test/t/7');
  expect(await read({ seq: 14, ts: 0, type: 'item.opened', subject: '', data: { title: 't' } })).toBeNull();
});

test('the kit loads as the body loads it, and says the hub\'s addresses in its prompt within the cap', () => {
  const b = bench('kinetic-brain', MANIFEST, { settings: { hub: HUB, token: TOKEN } });
  cleanup.push(() => { b.dispose(); rmSync(b.dir, { recursive: true, force: true }); });
  const made = kit({ core: b.core });
  expect(made.tools.map((t) => t.spec.name).every((n) => n.startsWith('kinetic_'))).toBe(true);
  expect(made.sensors).toHaveLength(1);
  expect(made.prompt).toContain('https://hub.test/waiting');
  expect(made.prompt).toContain('https://hub.test/projects (every project');
  expect(made.prompt).toContain('@lead');
  const said = readFileSync(join(import.meta.dir, 'prompt.md'), 'utf8').trim();
  expect(`${said}\n\n${made.prompt}`.length).toBeLessThanOrEqual(2000);
  // A hub of a long name still fits: the body refuses a kit whose prompt does not.
  for (const long of [`https://${'k'.repeat(14)}.org`, `https://${'k'.repeat(15)}.org`, `https://${'k'.repeat(32)}.org`, `https://${'k'.repeat(33)}.org`, `https://${'k'.repeat(84)}.org`, `https://${'k'.repeat(240)}.org`]) {
    const prompt = kinetic({ core: { ...b.core, setting: (n: string) => (n === 'hub' ? long : b.core.setting(n)) } }).prompt;
    expect(`${said}\n\n${prompt}`.length).toBeLessThanOrEqual(2000);
  }
});

/** The projects of the tests below: octo/proj with an issue a task works on and one nobody does. */
test('the brain merges, closes, reopens, reviews, labels and updates items through the hub, none of it scriptable, and hears refusals whole', async () => {
  const x = brain({ watched: ['https://hub.test/projects'] }), { hub, b, k, tool } = x;
  withItems(hub);
  hub.items.get('octo/proj')!.push({ number: 12, kind: 'pr', title: 'Fix the crash', state: 'open', labels: [], author: 'kinetic-hub[bot]', checks: 'pending' });
  await ready(x);
  const last = (name: string) => hub.calls.filter((c) => c.tool === name).at(-1);
  const changing = ['kinetic_merge', 'kinetic_close', 'kinetic_reopen_item', 'kinetic_review', 'kinetic_labels', 'kinetic_update_branch'];
  for (const n of changing) expect(tool(n)).toMatchObject({ spec: { name: n } });
  for (const n of changing) expect([tool(n).scripted, tool(n).idempotent]).toEqual([undefined, undefined]);
  // A merge waits on checks unless the owner said to force it; the hub's reason comes back whole.
  await expect(tool('kinetic_merge').run({ repo: 'octo/proj', number: 12, method: 'squash', sha: 'a'.repeat(40) })).rejects.toThrow('the hub refused: octo/proj#12 is not ready: checks pending: test');
  expect(last('item_merge')?.args).toEqual({ repo: 'octo/proj', number: 12, method: 'squash', sha: 'a'.repeat(40) });
  expect(JSON.parse(await tool('kinetic_merge').run({ repo: 'octo/proj', number: '12', force: true, title: 'Fix the crash (#12)', extra: 'dropped' }))).toMatchObject({ merged: true, method: 'squash' });
  expect(last('item_merge')).toEqual({ tool: 'item_merge', args: { repo: 'octo/proj', number: 12, force: true, title: 'Fix the crash (#12)' }, auth: 'brain' });
  await expect(tool('kinetic_merge').run({ repo: 'octo/proj', number: 4 })).rejects.toThrow('is an issue, not a pull request');
  await expect(tool('kinetic_merge').run({ repo: 'octo/proj' })).rejects.toThrow('missing argument: number');
  // Close with a reason; the brain's own words are not told back to it. Reopen.
  expect(JSON.parse(await tool('kinetic_close').run({ repo: 'octo/proj', number: 4, comment: 'Duplicate of #3, which agents are fixing.' }))).toEqual({ repo: 'octo/proj', number: 4, kind: 'issue', state: 'closed' });
  expect(last('item_close')?.args).toEqual({ repo: 'octo/proj', number: 4, comment: 'Duplicate of #3, which agents are fixing.' });
  await expect(tool('kinetic_close').run({ repo: 'octo/proj', number: 4 })).rejects.toThrow('is already closed');
  await tool('kinetic_reopen_item').run({ repo: 'octo/proj', number: 4 });
  expect(last('item_reopen')?.args).toEqual({ repo: 'octo/proj', number: 4 });
  // kinetic_reopen stays the task's.
  await tool('kinetic_reopen').run({ id: '6' });
  expect(last('task_reopen')?.args).toEqual({ id: '6' });
  // Reviews, labels, an update.
  await tool('kinetic_review').run({ repo: 'octo/proj', number: 9, event: 'REQUEST_CHANGES', body: 'Add a benchmark.' });
  expect(last('item_review')?.args).toEqual({ repo: 'octo/proj', number: 9, event: 'REQUEST_CHANGES', body: 'Add a benchmark.' });
  await expect(tool('kinetic_review').run({ repo: 'octo/proj', number: 12, event: 'APPROVE' })).rejects.toThrow('Can not approve your own pull request');
  expect(JSON.parse(await tool('kinetic_labels').run({ repo: 'octo/proj', number: 3, add: ['good first issue'], remove: ['bug'] }))).toMatchObject({ labels: ['kinetic:fix', 'good first issue'], added: ['good first issue'], removed: ['bug'] });
  expect(JSON.parse(await tool('kinetic_update_branch').run({ repo: 'octo/proj', number: 9 }))).toEqual({ repo: 'octo/proj', number: 9, updated: true, message: 'Updating pull request branch.' });
  await until(() => hub.events.length === k.bus.status().seq);
  await k.bus.digest();
  expect(texts(b).some((t) => t.includes('Duplicate of #3'))).toBe(false);
});

test('a task\'s private instructions go apart from the public note, and roles stay reusable', async () => {
  const x = brain({ watched: ['https://hub.test/projects'] }), { hub, tool } = x;
  withItems(hub);
  hub.roles.push({ name: 'fix', prompt: 'Fix it.', version: 1 }, { name: 'parted-append', prompt: 'One-off.', version: 1, project: 'octo/proj' });
  await ready(x);
  const last = (name: string) => hub.calls.filter((c) => c.tool === name).at(-1);
  for (const n of ['kinetic_give', 'kinetic_instruct', 'kinetic_role_remove']) expect([tool(n).scripted, tool(n).idempotent]).toEqual([undefined, undefined]);
  // Given with instructions: they go to the hub, kept until the task opens; only the note is a comment on GitHub.
  const given = JSON.parse(await tool('kinetic_give').run({ repo: 'octo/proj', number: 9, role: 'review', instructions: 'Review only src/io at head abc123; base dev.', note: 'Asked for a review.' }));
  expect(given.instructions).toEqual({ pending: true });
  expect(last('item_give')?.args).toEqual({ repo: 'octo/proj', number: 9, role: 'review', instructions: 'Review only src/io at head abc123; base dev.', note: 'Asked for a review.' });
  expect(hub.pending.get('octo/proj#9 review')).toBe('Review only src/io at head abc123; base dev.');
  // On a live task: replaced, then added to; an ended task refuses.
  expect(JSON.parse(await tool('kinetic_instruct').run({ task: '7', instructions: 'Only the ARM crash; leave storage/ alone.' }))).toMatchObject({ task: '7', delivered: true });
  expect(last('task_instruct')).toEqual({ tool: 'task_instruct', args: { task: '7', instructions: 'Only the ARM crash; leave storage/ alone.' }, auth: 'brain' });
  await tool('kinetic_instruct').run({ task: 7, instructions: 'Done when test/arm passes.', append: true, extra: 'dropped' });
  expect(last('task_instruct')?.args).toEqual({ task: '7', instructions: 'Done when test/arm passes.', append: true });
  expect(hub.tasks.get('7')!.instructions).toBe('Only the ARM crash; leave storage/ alone.\n\nDone when test/arm passes.');
  await expect(tool('kinetic_instruct').run({ task: '6', instructions: 'x' })).rejects.toThrow('the hub refused: Task 6 is done; instructions are for live tasks');
  await expect(tool('kinetic_instruct').run({ task: '7' })).rejects.toThrow('the hub refused: Give instructions, requires, context or some of them');
  // Consolidating: a one-off role of the project goes; one live tasks use is refused.
  expect(JSON.parse(await tool('kinetic_role_remove').run({ name: 'parted-append', project: 'octo/proj' }))).toEqual({ removed: 'parted-append', project: 'octo/proj' });
  await expect(tool('kinetic_role_remove').run({ name: 'fix' })).rejects.toThrow('the hub refused: Role fix has open tasks');
  // The prompt says so.
  const said = readFileSync(join(import.meta.dir, 'prompt.md'), 'utf8');
  for (const words of ['Roles are the catalog', '`instructions`', 'Propose roles only for lasting needs']) expect(said).toContain(words);
});

function withItems(hub: ReturnType<typeof fakeHub>): void {
  hub.projects.push({ repo: 'octo/proj', open: 1, done: 0, assigned: 1 });
  hub.items.set('octo/proj', [
    { number: 3, kind: 'issue', title: 'Crash on start', state: 'open', labels: ['bug', 'kinetic:fix'] },
    { number: 4, kind: 'issue', title: 'Docs typo', state: 'open', labels: [] },
    { number: 9, kind: 'pr', title: 'Speed up', state: 'open', labels: [] },
  ]);
  hub.tasks.set('7', { id: 7, repo: 'octo/proj', kind: 'issue', number: 3, role: 'fix', title: 'Crash on start', state: 'assigned', attempts: [] });
  hub.tasks.set('6', { id: 6, repo: 'octo/proj', kind: 'issue', number: 4, role: 'fix', title: 'Docs typo', state: 'done', attempts: [] });
}

test('issues and pull requests are told about their project, or the task that works on them; results about the task, and merged or closed always', async () => {
  const x = brain(), { hub, b, k, quiet, watched } = x;
  withItems(hub);
  await ready(x);
  const at = k.bus.status().seq;
  hub.push('item.opened', 'octo/proj#10', { repo: 'octo/proj', number: 10, kind: 'issue', title: 'Flaky test', author: 'alice', labels: ['bug'], state: 'open', url: 'https://github.com/octo/proj/issues/10', excerpt: 'It fails one run in five.' });
  hub.push('item.opened', 'octo/proj#11', { repo: 'octo/proj', number: 11, kind: 'pr', title: 'Add retries', author: 'bob', labels: ['kinetic'], state: 'open' });
  hub.push('item.commented', 'octo/proj#3', { repo: 'octo/proj', number: 3, kind: 'issue', title: 'Crash on start', author: 'carol', excerpt: 'Still crashes on ARM.' });
  hub.push('item.commented', 'octo/proj#4', { repo: 'octo/proj', number: 4, kind: 'issue', title: 'Docs typo', author: 'dave', excerpt: 'Who takes this? @brain' });
  hub.push('item.reviewed', 'octo/proj#9', { repo: 'octo/proj', number: 9, kind: 'pr', title: 'Speed up', author: 'erin', state: 'CHANGES_REQUESTED', excerpt: 'Needs a benchmark.', task: 7 });
  hub.push('item.checks', 'octo/proj#9', { repo: 'octo/proj', number: 9, kind: 'pr', title: 'Speed up', conclusion: 'failure', name: 'ci', task: 7 });
  hub.push('result.reviewed', '7', { task: 7, repo: 'octo/proj', number: 12, state: 'APPROVED', by: 'erin' });
  hub.push('result.checks', '7', { task: 7, repo: 'octo/proj', number: 12, conclusion: 'success' });
  hub.push('result.merged', '7', { task: 7, repo: 'octo/proj', number: 12, url: 'https://github.com/octo/proj/pull/12', by: 'erin' });
  hub.push('result.closed', '6', { task: 6, repo: 'octo/proj', number: 13 });
  await until(() => k.bus.status().seq === at + 10);
  await k.bus.settled();
  // Merged and closed results are what the brain learns from: told whatever it watches.
  expect(texts(b).map((t) => t.split(':')[0])).toEqual([`Kinetic #${at + 9} result.merged`, `Kinetic #${at + 10} result.closed`]);
  expect(texts(b)[0]).toContain('the pull request of task 7, role fix "Crash on start" (octo/proj#12, https://github.com/octo/proj/pull/12; https://hub.test/t/7) was merged by @erin');
  expect(texts(b)[0]).toContain('`know` what made it land');
  expect(texts(b)[1]).toContain('task 6, role fix "Docs typo"');
  expect(texts(b)[1]).toContain('was closed without merging');
  expect(quiet().map((q) => [q.text.split(':')[0], q.about])).toEqual([
    [`Kinetic #${at + 1} item.opened`, 'https://hub.test/projects'],
    [`Kinetic #${at + 2} item.opened`, 'https://hub.test/projects'],
    [`Kinetic #${at + 3} item.commented`, 'https://hub.test/t/7'],
    [`Kinetic #${at + 4} item.commented`, 'https://hub.test/projects'],
    [`Kinetic #${at + 5} item.reviewed`, 'https://hub.test/t/7'],
    [`Kinetic #${at + 6} item.checks`, 'https://hub.test/t/7'],
    [`Kinetic #${at + 7} result.reviewed`, 'https://hub.test/t/7'],
    [`Kinetic #${at + 8} result.checks`, 'https://hub.test/t/7'],
  ]);
  const [opened, given, commented] = quiet().map((q) => q.text);
  expect(opened).toContain('@alice opened issue octo/proj#10 "Flaky test" (https://github.com/octo/proj/issues/10), labelled bug.\n> It fails one run in five.');
  expect(opened).toContain('triage first: kinetic_give {repo: "octo/proj", number: 10, role: "triage", why, instructions}');
  // A kinetic label asks for nothing since Kinetic 1.5: the item is told like any other, with triage first.
  expect(given).toContain('labelled kinetic.\nIf it is real work, triage first: kinetic_give {repo: "octo/proj", number: 11');
  expect(given).not.toContain('labelled for agents');
  expect(commented).toContain('@carol commented on issue octo/proj#3 "Crash on start" (https://github.com/octo/proj/issues/3), which task 7 (fix) works on (https://hub.test/t/7):\n> Still crashes on ARM.');
  expect(quiet()[4]?.text).toContain('(changes requested)');
  // Watching the projects, any project's new issues wake the brain, a project that joins later too.
  watched.add('https://hub.test/projects');
  hub.push('item.opened', 'octo/later#14', { repo: 'octo/later', number: 14, kind: 'issue', title: 'Add a flag', author: 'alice', labels: [], state: 'open' });
  await until(() => b.got.length === 3);
  expect(texts(b)[2]).toStartWith(`Kinetic #${at + 11} item.opened: @alice opened issue octo/later#14 "Add a flag" (https://github.com/octo/later/issues/14)`);
  // Talk on an item no task works on: told at once while the item is fresh or the brain is called, gathered otherwise.
  hub.push('item.commented', 'octo/later#14', { repo: 'octo/later', number: 14, kind: 'issue', title: 'Add a flag', author: 'bob', excerpt: 'Also for the CLI?' });
  hub.push('item.reviewed', 'octo/proj#9', { repo: 'octo/proj', number: 9, kind: 'pr', title: 'Speed up', author: 'erin', state: 'COMMENTED', excerpt: 'Looks fine.' });
  hub.push('item.commented', 'octo/proj#9', { repo: 'octo/proj', number: 9, kind: 'pr', title: 'Speed up', author: 'erin', excerpt: 'Ping @coordinator: who reviews this?' });
  hub.push('item.commented', 'octo/proj#4', { repo: 'octo/proj', number: 4, kind: 'issue', title: 'Docs typo', author: 'dave', excerpt: 'Old issue,  old talk.', created_at: '2020-01-01T00:00:00Z' });
  await until(() => b.got.length === 5);
  expect(texts(b).slice(3).map((t) => t.split(':')[0])).toEqual([`Kinetic #${at + 12} item.commented`, `Kinetic #${at + 14} item.commented`]);
  await k.bus.digest();
  await until(() => b.got.length === 6);
  expect(texts(b)[5]).toBe(`Kinetic #${at + 13}-${at + 15} items.digest: 2 changes in octo/proj (https://hub.test/p/octo/proj):\n- #9 "Speed up" reviewed (commented) by @erin: Looks fine.\n- #4 "Docs typo" commented by @dave: Old issue, old talk.`);
});

test('what the brain does to items goes to the hub as its tools name it, and its own comments are not told back', async () => {
  const x = brain({ watched: ['https://hub.test/projects'] }), { hub, b, k, tool } = x;
  withItems(hub);
  await ready(x);
  // The sensor calls the hub too (for the item events the tools cause): each tool's own call is looked at.
  const last = (name: string) => hub.calls.filter((c) => c.tool === name).at(-1);
  expect(JSON.parse(await tool('kinetic_projects').run({}))).toEqual([{ repo: 'octo/proj', open: 1, done: 0, assigned: 1, board: 'https://hub.test/p/octo/proj' }]);
  expect(JSON.parse(await tool('kinetic_items').run({ repo: 'octo/proj', live: false, kind: 'issue' })).map((i: { number: number }) => i.number)).toEqual([4]);
  expect(last('project_items')).toEqual({ tool: 'project_items', args: { repo: 'octo/proj', live: false, kind: 'issue' }, auth: 'brain' });
  expect(JSON.parse(await tool('kinetic_items').run({ repo: 'octo/proj', live: true })).map((i: { number: number }) => i.number)).toEqual([3]);
  // labelled is no filter any more: it does not go to the hub.
  await tool('kinetic_items').run({ repo: 'octo/proj', labelled: true });
  expect(last('project_items')?.args).toEqual({ repo: 'octo/proj' });
  // A hub before Kinetic 1.5 knows no live filter: what it answers is kept to it here.
  hub.answers.set('project_items', () => ({ repo: 'octo/proj', items: [{ number: 3, tasks: [{ id: 7, state: 'assigned' }] }, { number: 4, tasks: [{ id: 6, state: 'done' }] }, { number: 9, tasks: [] }] }));
  expect(JSON.parse(await tool('kinetic_items').run({ repo: 'octo/proj', live: false })).items.map((i: { number: number }) => i.number)).toEqual([4, 9]);
  hub.answers.delete('project_items');
  expect(JSON.parse(await tool('kinetic_item').run({ repo: 'octo/proj', number: '9' }))).toMatchObject({ number: 9, kind: 'pr' });
  expect(last('item_get')?.args).toEqual({ repo: 'octo/proj', number: 9 });
  // A role of the project's own, then the work given with it.
  await tool('kinetic_role_define').run({ name: 'docs', prompt: 'Fix the docs; the site builds with make docs.', project: 'octo/proj' });
  expect(last('role_define')?.args).toEqual({ name: 'docs', prompt: 'Fix the docs; the site builds with make docs.', project: 'octo/proj' });
  await tool('kinetic_give').run({ repo: 'octo/proj', number: 4, role: 'docs', priority: 3, note: 'One word; keep it small.' });
  expect(last('item_give')).toEqual({ tool: 'item_give', args: { repo: 'octo/proj', number: 4, role: 'docs', priority: 3, note: 'One word; keep it small.' }, auth: 'brain' });
  await expect(tool('kinetic_give').run({ repo: 'octo/proj', number: 9, role: 'nope' })).rejects.toThrow('the hub refused: No role nope for octo/proj');
  await expect(tool('kinetic_give').run({ repo: 'octo/proj', number: 9 })).rejects.toThrow('missing argument: role');
  const withdrawn = await tool('kinetic_withdraw').run({ repo: 'octo/proj', number: 4, role: 'docs' });
  expect(last('item_withdraw')?.args).toEqual({ repo: 'octo/proj', number: 4, role: 'docs' });
  expect(withdrawn).toStartWith(`Cancelled on the hub: task ${JSON.parse(withdrawn.slice(withdrawn.indexOf('\n') + 1)).cancelled[0]}. Nothing was written on GitHub.\n`);
  expect(await tool('kinetic_withdraw').run({ repo: 'octo/proj', number: 4 })).toStartWith('Nothing was live to cancel. Nothing was written on GitHub.');
  // Nothing on GitHub: the item keeps its labels as they were.
  expect(hub.items.get('octo/proj')!.find((i) => i.number === 4)!.labels).toEqual([]);
  await tool('kinetic_comment').run({ repo: 'octo/proj', number: 4, text: 'Given to agents with the docs role: a fix comes as a pull request.' });
  expect(last('item_comment')?.args).toEqual({ repo: 'octo/proj', number: 4, text: 'Given to agents with the docs role: a fix comes as a pull request.' });
  // Someone else's comment on the same issue is told; the brain's own, though GitHub tells only its beginning, is not.
  hub.push('item.commented', 'octo/proj#4', { repo: 'octo/proj', number: 4, kind: 'issue', title: 'Docs typo', author: 'dave', excerpt: 'Thanks!' });
  await until(() => hub.events.length === k.bus.status().seq);
  await k.bus.digest();
  await until(() => b.got.some((g: { text: string }) => g.text.includes('Thanks!')));
  expect(texts(b).filter((t) => t.includes('commented by')).length).toBe(1);
  expect(texts(b).some((t) => t.includes('Given to agents'))).toBe(false);

  await tool('kinetic_mute').run({ who: 'spammer' });
  expect(last('mute')).toMatchObject({ tool: 'mute', args: { who: 'spammer' } });
  await tool('kinetic_unmute').run({ who: '@spammer' });
  expect(last('unmute')).toMatchObject({ tool: 'unmute', args: { who: '@spammer' } });
  expect(JSON.parse(await tool('kinetic_token_create').run({ name: 'ops', scope: 'operator' }))).toMatchObject({ name: 'ops', token: expect.stringMatching(/^kht_/) });
  await tool('kinetic_token_revoke').run({ name: 'ops' });
  expect(last('token_revoke')).toMatchObject({ tool: 'token_revoke', args: { name: 'ops' } });
  const status = JSON.parse(await tool('kinetic_status').run({}));
  expect(status.watch).toBe('Coordinate the Kinetic hub: tasks https://hub.test/tasks, approvals https://hub.test/waiting, projects and their issues and pull requests https://hub.test/projects');
});

test('updates, closings and passing checks are gathered into one digest a project, and the cursor waits before them', async () => {
  const x = brain({ watched: ['https://hub.test/projects'] }), { hub, b, k } = x;
  withItems(hub);
  hub.projects.push({ repo: 'octo/lib' });
  await ready(x);
  const at = k.bus.status().seq;
  hub.push('item.updated', 'octo/proj#4', { repo: 'octo/proj', number: 4, kind: 'issue', title: 'Docs typo', labels: ['docs'], state: 'open', changed: ['labels'] });
  hub.push('item.updated', 'octo/proj#9', { repo: 'octo/proj', number: 9, kind: 'pr', title: 'Speed up', labels: [], state: 'open', changed: 'synchronize' });
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'a' }, kind: 'message', text: '@brain in between', mentions: ['brain'] });
  hub.push('item.checks', 'octo/proj#9', { repo: 'octo/proj', number: 9, kind: 'pr', title: 'Speed up', conclusion: 'success' });
  hub.push('item.closed', 'octo/lib#2', { repo: 'octo/lib', number: 2, kind: 'pr', title: 'Old idea', state: 'closed', merged: false, author: 'bob' });
  hub.push('item.closed', 'octo/proj#3', { repo: 'octo/proj', number: 3, kind: 'issue', title: 'Crash on start', state: 'closed', author: 'carol' });
  await until(() => k.bus.status().seq === at + 6);
  await k.bus.settled();
  // Told at once: what is said to the brain, and the closing of an item a task works on.
  expect(texts(b).map((t) => t.split(':')[0])).toEqual([`Kinetic #${at + 3} room.message`]);
  expect(x.quiet().map((q) => [q.text.split(':')[0], q.about])).toEqual([[`Kinetic #${at + 6} item.closed`, 'https://hub.test/t/7']]);
  // Until the digest, the cursor stays before what was gathered.
  await Bun.sleep(60);
  expect(b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: at });
  await k.bus.digest();
  expect(texts(b).slice(1)).toEqual([
    `Kinetic #${at + 1}-${at + 4} items.digest: 3 changes in octo/proj (https://hub.test/p/octo/proj):\n- #4 "Docs typo" updated (labels), labels docs\n- #9 "Speed up" updated (synchronize)\n- #9 checks success`,
    `Kinetic #${at + 5} items.digest: 1 change in octo/lib (https://hub.test/p/octo/lib):\n- #2 "Old idea" closed by @bob`,
  ]);
  expect(b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: at + 6 });
});

test('what was gathered and not yet told is read again after a restart, and told once', async () => {
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' } });
  cleanup.push(hub.stop);
  withItems(hub);
  const first = brain({ hub, watched: ['https://hub.test/projects'] });
  await ready(first);
  const at = first.k.bus.status().seq;
  hub.push('item.updated', 'octo/proj#4', { repo: 'octo/proj', number: 4, title: 'Docs typo', changed: ['title'] });
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'a' }, kind: 'message', text: '@brain told before the stop', mentions: ['brain'] });
  await until(() => first.b.got.length === 1);
  first.stop();
  await first.k.bus.settled();
  await Bun.sleep(30);
  expect(first.b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: at });
  hub.push('item.updated', 'octo/proj#9', { repo: 'octo/proj', number: 9, title: 'Speed up', changed: ['title'] });
  const second = brain({ hub, dir: first.b.dir, watched: ['https://hub.test/projects'], digestMs: 30 });
  cleanup.push(() => rmSync(first.b.dir, { recursive: true, force: true }));
  await until(() => second.b.got.length === 1);
  expect(hub.subscribes.at(-1)?.since).toBe(at);
  expect(second.b.got[0].text).toBe(`Kinetic #${at + 1}-${at + 3} items.digest: 2 changes in octo/proj (https://hub.test/p/octo/proj):\n- #4 "Docs typo" updated (title)\n- #9 "Speed up" updated (title)`);
  await Bun.sleep(80);
  // The message told before the stop is not told again.
  expect(second.b.got).toHaveLength(1);
  await until(() => second.b.notes(CURSOR_KIND).at(-1)?.seq === at + 3);
});

test('a message the hub says is for the brain wakes it whatever it watches, and in a finished task\'s thread asks about the result', async () => {
  const x = brain(), { hub, b, quiet } = x;
  hub.tasks.set('6', { id: 6, repo: 'octo/proj', kind: 'issue', number: 4, role: 'fix', title: 'Docs typo', state: 'done', attempts: [] });
  hub.tasks.set('7', { id: 7, repo: 'octo/proj', kind: 'issue', number: 3, role: 'fix', title: 'Crash', state: 'assigned', attempts: [] });
  await ready(x);
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'alice' }, kind: 'question', text: 'How do I add my repo?', mentions: [], for: 'brain' });
  hub.push('room.message', '#task/6', { from: { kind: 'person', login: 'bob' }, kind: 'question', text: 'Did this land?', mentions: [], for: 'brain' });
  hub.push('room.message', '#task/7', { from: { kind: 'person', login: 'bob' }, kind: 'message', text: 'Hi agent', mentions: [] });
  await until(() => b.got.length === 2);
  await x.k.bus.settled();
  expect(texts(b)[0]).toStartWith('Kinetic #1 room.message: @alice writes to you (no agent or person is there to answer) in #lobby (https://hub.test/r/lobby), a question, message 1:\n> How do I add my repo?');
  expect(texts(b)[0]).toContain('kinetic_post {room: "#lobby", reply_to: 1, kind: "answer"}');
  expect(texts(b)[0]).not.toContain('This is the thread');
  expect(texts(b)[1]).toContain('in #task/6 (https://hub.test/r/task/6)');
  expect(texts(b)[1]).toContain('This is the thread of task 6, which is done: answer about its result (kinetic_task 6');
  // Not for the brain: told about its task, and only while followed.
  expect(quiet().map((q) => q.about)).toEqual(['https://hub.test/t/7']);
});

test('agents idle with nothing to take wake the brain about the tasks, once until they are busy again, and not too often', async () => {
  const x = brain({ watched: ['https://hub.test/tasks'], idleQuietMs: 0 }), { hub, b, k } = x;
  await ready(x);
  hub.push('hub.capacity', 'hub', { agents: 3, nodes: 2 });
  hub.push('hub.idle', 'hub', { free: 2, nodes: 1, queue_open: 0, takeable: 0, agents: { claude: 2 }, any_project: false, projects_with_free_agents: ['rayforce/rayforce', 'rayforce/rayforce-q'] });
  await until(() => b.got.length === 1);
  expect(texts(b)[0]).toBe('Kinetic #2 hub.idle: 2 agents free (claude 2 on nodes choosing rayforce/rayforce, rayforce/rayforce-q), queue empty. Idle is fine: give only real backlog items that fit them, never more work on items in flight. kinetic_capacity says what they may take.');
  // Idle again without busy between: not told twice. Busy is not told; after it, idle is told again.
  hub.push('hub.idle', 'hub', { free: 2, queue_open: 0, agents: { claude: 2 }, projects_with_free_agents: [] });
  hub.push('hub.busy', 'hub', { free: 0, running: 3, queue_open: 0, takeable: 0 });
  hub.push('hub.idle', 'hub', { free: 1, queue_open: 2, agents: {}, any_project: true });
  await until(() => k.bus.status().seq === 5);
  await k.bus.settled();
  expect(texts(b)).toHaveLength(2);
  expect(texts(b)[1]).toBe('Kinetic #5 hub.idle: 1 agent free (on nodes taking any project), 2 open tasks none of them may take. Idle is fine: give only real backlog items that fit them, never more work on items in flight. kinetic_capacity says what they may take.');
  expect(texts(b).join('\n')).not.toMatch(/give work|replenish|keep .* busy/i);
});

test('an idle line is held back for a while after the last, by the events\' time; a hub without the topic is followed without it', async () => {
  const read = reader({ origin: HUB, self: () => 'brain', posted: new Set(), requests: new Set(), task: async () => null, idleQuietMs: 60_000 });
  const idle = (seq: number, ts: number) => read({ seq, ts, type: 'hub.idle', subject: 'hub', data: { free: 1, queue_open: 0, projects_with_free_agents: ['o/r'] } });
  const busy = (seq: number, ts: number) => read({ seq, ts, type: 'hub.busy', subject: 'hub', data: {} });
  expect((await idle(1, 1_000))?.about).toBe('https://hub.test/tasks');
  expect(await busy(2, 2_000)).toBeNull();
  expect(await idle(3, 30_000)).toBeNull();
  expect(await busy(4, 40_000)).toBeNull();
  expect((await idle(5, 61_000))?.text).toBe('Kinetic #5 hub.idle: 1 agent free (on nodes choosing o/r), queue empty. Idle is fine: give only real backlog items that fit them, never more work on items in flight. kinetic_capacity says what they may take.');

  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' }, older: true });
  cleanup.push(hub.stop);
  const x = brain({ hub });
  await ready(x);
  expect(hub.subscribes).toEqual([{ topics: ['tasks', 'rooms', 'projects', 'items', 'results'] }]);
});

test('the brain reads capacity and the nodes from the hub', async () => {
  const x = brain(), { hub, tool } = x;
  await ready(x);
  Object.assign(hub.capacity, { free: 2, idle: true, by_agent: { claude: { ready_on: 1, free: 2 } } });
  hub.nodes.push({ pin: 'ab12', name: 'atlas', login: 'alice', online: true, projects: ['o/r'] });
  expect(JSON.parse(await tool('kinetic_capacity').run({}))).toMatchObject({ free: 2, idle: true, by_agent: { claude: { free: 2 } } });
  expect(hub.calls.at(-1)).toEqual({ tool: 'capacity', args: {}, auth: 'brain' });
  expect(JSON.parse(await tool('kinetic_nodes').run({})).nodes).toEqual([expect.objectContaining({ pin: 'ab12', name: 'atlas' })]);
  expect(hub.calls.at(-1)).toEqual({ tool: 'nodes_list', args: {}, auth: 'brain' });
  expect(JSON.parse(await tool('kinetic_nodes').run({ pin: 'ab12' })).node.pin).toBe('ab12');
  expect(hub.calls.at(-1)).toEqual({ tool: 'node_get', args: { pin: 'ab12' }, auth: 'brain' });
  await expect(tool('kinetic_nodes').run({ pin: 'zz' })).rejects.toThrow('the hub refused: No such node');
  for (const name of ['kinetic_capacity', 'kinetic_nodes']) expect(tool(name)).toMatchObject({ idempotent: true, scripted: true });
});

test('the brain says what a task needs on a node, and sees what the nodes can build', async () => {
  const x = brain({ watched: ['https://hub.test/projects', 'https://hub.test/tasks'], idleQuietMs: 0 }), { hub, b, tool } = x;
  withItems(hub);
  await ready(x);
  const last = (name: string) => hub.calls.filter((c) => c.tool === name).at(-1);
  // Given with requires: kept until the task opens, like the instructions.
  const given = JSON.parse(await tool('kinetic_give').run({ repo: 'octo/proj', number: 9, role: 'review', requires: ['python', 'make'] }));
  expect(given.requires).toEqual({ value: ['python', 'make'], pending: true });
  expect(last('item_give')?.args).toEqual({ repo: 'octo/proj', number: 9, role: 'review', requires: ['python', 'make'] });
  expect(hub.requires.get('octo/proj#9 review')).toEqual(['python', 'make']);
  // Said as text, it is still a list.
  await tool('kinetic_give').run({ repo: 'octo/proj', number: 9, role: 'review', requires: 'cc, make' });
  expect(last('item_give')?.args.requires).toEqual(['cc', 'make']);
  // On a live task, without new instructions.
  expect(JSON.parse(await tool('kinetic_instruct').run({ task: '7', requires: ['rust'] }))).toEqual({ task: '7', requires: ['rust'] });
  expect(last('task_instruct')?.args).toEqual({ task: '7', requires: ['rust'] });
  // A role's default.
  expect(JSON.parse(await tool('kinetic_role_define').run({ name: 'fix', prompt: 'Fix it.', project: 'octo/proj', requires: ['cc', 'make'] })).requires).toEqual(['cc', 'make']);
  expect(JSON.parse(await tool('kinetic_role_define').run({ name: 'fix', prompt: 'Fix it better.', project: 'octo/proj' })).requires).toEqual(['cc', 'make']);
  // Capacity and the nodes carry each node's tools.
  hub.nodes.push({ pin: 'ab12', name: 'atlas', tools: { python3: '3.13.5', gcc: '14.2.0' }, provides: ['python', 'cc'] });
  Object.assign(hub.capacity, { queue: { open: 2, takeable: 0, notes: ['2 open tasks need rust; no free node has it'] } });
  expect(JSON.parse(await tool('kinetic_nodes').run({})).nodes[0]).toMatchObject({ tools: { python3: '3.13.5' }, provides: ['python', 'cc'] });
  expect(JSON.parse(await tool('kinetic_capacity').run({})).queue.notes).toEqual(['2 open tasks need rust; no free node has it']);
  // hub.idle says why open tasks wait.
  hub.push('hub.idle', 'hub', { free: 1, queue_open: 2, agents: { claude: 1 }, any_project: true, notes: ['2 open tasks need rust; no free node has it'] });
  await until(() => texts(b).some((t) => t.includes('hub.idle')));
  expect(texts(b).find((t) => t.includes('hub.idle'))).toContain('2 open tasks none of them may take (2 open tasks need rust; no free node has it). Idle is fine');
  // The prompt says so.
  const said = readFileSync(join(import.meta.dir, 'prompt.md'), 'utf8');
  for (const words of ['`tools`', 'apart from live drafts']) expect(said).toContain(words);
});

test('the brain defines, lists and removes pipeline rules through the hub, and hears them fire', async () => {
  const x = brain({ watched: ['https://hub.test/tasks'] }), { hub, b, k, tool } = x;
  await ready(x);
  expect(hub.subscribes.at(-1)?.topics).toContain('rules');
  const roles = [{ role: 'review' }, { role: 'audit', requires: ['cc', 'make'], instructions: 'Audit memory safety.', priority: 5 }];
  const made = JSON.parse(await tool('kinetic_rule_define').run({ name: 'pr-audits', project: 'octo/proj', on: 'pull_request.kinetic', roles, when: { draft: false }, extra: 'dropped' }));
  expect(made).toMatchObject({ name: 'pr-audits', version: 1 });
  expect(hub.calls.at(-1)).toEqual({ tool: 'rule_define', args: { name: 'pr-audits', project: 'octo/proj', on: ['pull_request.kinetic'], roles, when: { draft: false } }, auth: 'brain' });
  expect(JSON.parse(await tool('kinetic_rules').run({ project: 'octo/proj' })).rules).toEqual([expect.objectContaining({ name: 'pr-audits', on: ['pull_request.kinetic'] })]);
  expect(hub.calls.at(-1)).toEqual({ tool: 'rule_list', args: { project: 'octo/proj' }, auth: 'brain' });
  expect(tool('kinetic_rules')).toMatchObject({ idempotent: true, scripted: true });
  // The rule fires on the hub: told about the tasks, with each task's address and the item.
  hub.push('rule.fired', 'pr-audits', { rule: 'pr-audits', project: 'octo/proj', on: 'pull_request.kinetic', repo: 'octo/proj', number: 12, kind: 'pr', head: 'abcdef0123456789'.repeat(2) + 'abcdef01', url: 'https://github.com/octo/proj/pull/12', opened: ['41', '42'], skipped: [{ role: 'fuzz', reason: 'no-role' }, { role: 'review', reason: 'exists' }] });
  await until(() => texts(b).some((t) => t.includes('rule.fired')));
  const fired = b.got.find((s) => s.text.includes('rule.fired'))!;
  expect(fired.text).toBe('Kinetic #2 rule.fired: rule pr-audits of octo/proj on pull_request.kinetic for octo/proj#12 at abcdef012345 (https://github.com/octo/proj/pull/12): opened task 41 (https://hub.test/t/41), task 42 (https://hub.test/t/42); no role fuzz for octo/proj: kinetic_role_define it, or fix the rule.');
  // Defining and removing are the brain's own doing: not told back.
  expect(texts(b).some((t) => t.includes('rule.defined'))).toBe(false);
  expect(JSON.parse(await tool('kinetic_rule_remove').run({ name: 'pr-audits', project: 'octo/proj' }))).toEqual({ removed: 'pr-audits', project: 'octo/proj' });
  await expect(tool('kinetic_rule_remove').run({ name: 'pr-audits' })).rejects.toThrow('No rule pr-audits');
  await until(() => k.bus.status().seq === 3);
  await k.bus.settled();
  expect(texts(b).filter((t) => t.includes('rule.'))).toHaveLength(1);
  // The prompt says to make routine follow-ups rules, and to replenish at hub.low.
  const said = readFileSync(join(import.meta.dir, 'prompt.md'), 'utf8');
  for (const words of ['rules review each revision']) expect(said).toContain(words);
});

test('open work waiting on what free agents lack wakes the lead about the tasks, and never asks it to make work', async () => {
  const x = brain({ watched: ['https://hub.test/tasks'], idleQuietMs: 0 }), { hub, b } = x;
  await ready(x);
  // A 1.1 hub's "tasks wanted" lines are left out; what open work lacks is told.
  hub.push('hub.low', 'hub', { deficit: 8, free: 10, takeable: 2, open: 10, reason: 'deficit', by_node: [], by_project: [],
    replenish: ['RayforceDB/rayforce: 6 more tasks wanted for 6 free slots on nodes with cc, make', 'ihrfv: 3 open tasks in its projects need rust, which it lacks'] });
  await until(() => b.got.length === 1);
  expect(b.got[0]!.text).toBe('Kinetic #1 hub.low: open work waits on what free agents lack (10 free): ihrfv: 3 open tasks in its projects need rust, which it lacks. '
    + 'Where it is the task\'s `requires` that is wrong, fix it (kinetic_instruct); where a node or a project\'s choice is missing, tell the owner. Do not add work to fill the agents; kinetic_capacity shows it by node and project (https://hub.test/tasks).');
  // Without the hub's words, from the nodes' missing tools; a project's empty slots alone are no call for work.
  hub.push('hub.low', 'hub', { deficit: 3, free: 4, reason: 'slot-freed', by_node: [{ pin: 'p1', name: 'ihrfv', free: 3, takeable: 0, reasons: { missing_tools: { rust: 3 } } }],
    by_project: [{ repo: 'RayforceDB/rayforce', free_slots_choosing_it: 4, open: 1, takeable_tasks: 1, missing: 3, tools: ['cc', 'make'] }] });
  await until(() => b.got.length === 2);
  expect(b.got[1]!.text).toStartWith('Kinetic #2 hub.low: open work waits on what free agents lack (4 free): ihrfv lacks rust. Where');
  for (const t of texts(b)) expect(t).not.toMatch(/wanted|needs 3 tasks|replenish|short of work/i);
  // No deficit, or nothing open that waits: nothing to tell.
  const read = reader({ origin: HUB, self: () => 'brain', posted: new Set(), requests: new Set(), task: async () => null });
  expect(await read({ seq: 9, ts: 0, type: 'hub.low', subject: 'hub', data: { deficit: 0, free: 2 } })).toBeNull();
  expect(await read({ seq: 9, ts: 0, type: 'hub.low', subject: 'hub', data: { deficit: 4, free: 4, replenish: ['o/r: 4 more tasks wanted for 4 free slots'], by_project: [{ repo: 'o/r', missing: 4 }] } })).toBeNull();
  expect((await read({ seq: 10, ts: 0, type: 'task.stale', subject: '7', data: { repo: 'o/r', number: 3, ref: 'a'.repeat(40), head: 'b'.repeat(40) } }))?.about).toBe('https://hub.test/t/7');
});

test('a hub from before pipeline rules is followed without the topic', async () => {
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' }, older: 'rules' });
  cleanup.push(hub.stop);
  const x = brain({ hub });
  await ready(x);
  expect(hub.subscribes).toEqual([{ topics: ['tasks', 'rooms', 'projects', 'items', 'results', 'capacity'] }]);
});

test('the brain reads pull requests\' merge pictures and the hub\'s metrics, and republishes a failed result, through the hub', async () => {
  const x = brain(), { hub, tool } = x;
  withItems(hub);
  await ready(x);
  // One pull request: canned at first, then the test's own.
  const one = JSON.parse(await tool('kinetic_pr_status').run({ repo: 'octo/proj', number: '12', extra: 'dropped' }));
  expect(hub.calls.at(-1)).toEqual({ tool: 'pr_status', args: { repo: 'octo/proj', number: 12 }, auth: 'brain' });
  expect(one).toMatchObject({ repo: 'octo/proj', number: 12, kinetic: true, ready_to_merge: false, missing_roles: ['audit'], blockers: [{ kind: 'missing-role' }] });
  hub.prs.set('octo/proj#12', { ...one, missing_roles: [], blockers: [], ready_to_merge: true });
  expect(JSON.parse(await tool('kinetic_pr_status').run({ repo: 'octo/proj', number: 12 })).ready_to_merge).toBe(true);
  await expect(tool('kinetic_pr_status').run({ repo: 'octo/proj' })).rejects.toThrow('missing argument: number');
  // Every pull request Kinetic is on, of one project or all.
  expect(JSON.parse(await tool('kinetic_prs_status').run({ repo: 'octo/proj', state: 'open' })).prs).toEqual([expect.objectContaining({ number: 12, ready_to_merge: true })]);
  expect(hub.calls.at(-1)).toEqual({ tool: 'prs_status', args: { repo: 'octo/proj', state: 'open' }, auth: 'brain' });
  await tool('kinetic_prs_status').run({});
  expect(hub.calls.at(-1)).toEqual({ tool: 'prs_status', args: {}, auth: 'brain' });
  // A failed publish again, from the hub's patch; refused with the reason for a task not done.
  expect(JSON.parse(await tool('kinetic_republish').run({ task: 6 }))).toEqual({ task: '6', pull_url: 'https://github.com/octo/proj/pull/104', comment_url: null, published: true });
  expect(hub.calls.at(-1)).toEqual({ tool: 'task_republish', args: { task: '6' }, auth: 'brain' });
  await expect(tool('kinetic_republish').run({ task: '7' })).rejects.toThrow('the hub refused: Task 7 is assigned');
  await expect(tool('kinetic_republish').run({})).rejects.toThrow('missing argument: task');
  // What the work came to.
  const m = JSON.parse(await tool('kinetic_metrics').run({ repo: 'octo/proj', since: '1700000000000' }));
  expect(hub.calls.at(-1)).toEqual({ tool: 'metrics', args: { repo: 'octo/proj', since: 1700000000000 }, auth: 'brain' });
  expect(m).toMatchObject({ since: 1700000000000, repo: 'octo/proj', merged_to_default: { count: 3 }, merged_intermediate: { count: 1 }, lead_times: { reviewed_to_merged: { median_ms: 7_200_000 } } });
  await tool('kinetic_metrics').run({});
  expect(hub.calls.at(-1)).toEqual({ tool: 'metrics', args: {}, auth: 'brain' });
  // Reading is scriptable; republishing changes GitHub, so it is not.
  for (const name of ['kinetic_pr_status', 'kinetic_prs_status', 'kinetic_metrics']) expect(tool(name)).toMatchObject({ idempotent: true, scripted: true });
  expect(tool('kinetic_republish').scripted).toBeUndefined();
  // The prompt says so.
  const said = readFileSync(join(import.meta.dir, 'prompt.md'), 'utf8');
  for (const words of ['kinetic_pr_status', 'kinetic_metrics', 'Judge by outcomes', 'not tasks run', '`force` only if the owner said']) expect(said).toContain(words);
});

test('a pull request of Kinetic\'s that turns ready to merge or gains a blocker wakes the brain about the projects; other changes do not', async () => {
  const x = brain({ watched: ['https://hub.test/projects'] }), { hub, b, k, quiet } = x;
  await ready(x);
  const sha = 'abcdef01'.repeat(5);
  const base = { repo: 'octo/proj', number: 12, url: 'https://github.com/octo/proj/pull/12', title: 'Fix the crash on ARM', head: sha, kinetic: true, task: '7' };
  // Turned ready.
  hub.push('pr.status', 'octo/proj#12', { ...base, ready_to_merge: true, blockers: [], was: { ready_to_merge: false, blockers: ['missing-role'] }, added: [], removed: ['missing-role'] });
  await until(() => b.got.length === 1);
  expect(b.got[0]!.text).toBe(`Kinetic #1 pr.status: pull request octo/proj#12 "Fix the crash on ARM" (https://github.com/octo/proj/pull/12; the result of task 7, https://hub.test/t/7) is ready to merge at abcdef01abcd: checks, reviews and roles pass at its head. `
    + `kinetic_pr_status {repo: "octo/proj", number: 12} shows it; merge it with kinetic_merge {repo: "octo/proj", number: 12, sha: "${sha}"} if the project's norms allow.`);
  // A new blocker, with its detail.
  hub.push('pr.status', 'octo/proj#12', { ...base, ready_to_merge: false, blockers: [{ kind: 'checks-failing', detail: 'test (ubuntu)' }], was: { ready_to_merge: true, blockers: [] }, added: ['checks-failing'], removed: [] });
  await until(() => b.got.length === 2);
  expect(b.got[1]!.text).toStartWith('Kinetic #2 pr.status: pull request octo/proj#12 "Fix the crash on ARM" (https://github.com/octo/proj/pull/12; the result of task 7, https://hub.test/t/7) is blocked at abcdef01abcd, no longer ready to merge: checks-failing (test (ubuntu)). kinetic_pr_status {repo: "octo/proj", number: 12} shows what blocks it');
  // Not told: a blocker removed while still blocked, still ready, a PR Kinetic did not open, a first status neither ready nor blocked.
  hub.push('pr.status', 'octo/proj#12', { ...base, ready_to_merge: false, blockers: [{ kind: 'running', detail: 'audit' }], was: { ready_to_merge: false, blockers: ['checks-failing', 'running'] }, added: [], removed: ['checks-failing'] });
  hub.push('pr.status', 'octo/proj#12', { ...base, ready_to_merge: true, blockers: [], was: { ready_to_merge: true, blockers: [] }, added: [], removed: [] });
  hub.push('pr.status', 'octo/proj#30', { ...base, number: 30, kinetic: false, task: undefined, ready_to_merge: true, blockers: [], was: { ready_to_merge: false, blockers: ['checks-pending'] }, added: [], removed: ['checks-pending'] });
  hub.push('pr.status', 'octo/proj#31', { ...base, number: 31, kinetic: false, task: undefined, ready_to_merge: false, blockers: [{ kind: 'conflicts', detail: '' }], was: null, added: ['conflicts'], removed: [] });
  hub.push('pr.status', 'octo/proj#32', { ...base, number: 32, task: undefined, ready_to_merge: false, blockers: [], was: null, added: [], removed: [] });
  // A Kinetic PR seen first already ready (was null) is told, about the projects, without a task.
  hub.push('pr.status', 'octo/proj#33', { ...base, number: 33, url: 'https://github.com/octo/proj/pull/33', task: undefined, head: { sha }, ready_to_merge: true, blockers: [], was: null, added: [], removed: [] });
  await until(() => k.bus.status().seq === 8);
  await k.bus.settled();
  expect(texts(b)).toHaveLength(3);
  expect(b.got[2]!.text).toStartWith('Kinetic #8 pr.status: pull request octo/proj#33 "Fix the crash on ARM" (https://github.com/octo/proj/pull/33) is ready to merge at abcdef01abcd');
  expect(quiet().filter((q) => q.text.includes('pr.status'))).toHaveLength(0);
  // Each about the projects: a brain that watches only the tasks is not woken.
  const read = reader({ origin: HUB, self: () => 'brain', posted: new Set(), requests: new Set(), task: async () => null });
  expect((await read({ seq: 9, ts: 0, type: 'pr.status', subject: 'octo/proj#12', data: { ...base, ready_to_merge: true, was: { ready_to_merge: false, blockers: [] }, added: [] } }))?.about).toBe('https://hub.test/projects');
  expect(await read({ seq: 10, ts: 0, type: 'pr.status', subject: 'octo/proj#12', data: { ...base, ready_to_merge: false, was: { ready_to_merge: false, blockers: ['draft'] }, added: [], removed: ['draft'] } })).toBeNull();
});

test('the lead reads the playbook and drafts, publishes a ready draft with why, and asks a person explicitly', async () => {
  const x = brain(), { hub, b, tool } = x;
  withItems(hub);
  await ready(x);
  // The playbook, with the catalog said as lines.
  const guide = await tool('kinetic_guide').run({});
  expect(hub.calls.at(-1)).toEqual({ tool: 'guide', args: {}, auth: 'brain' });
  expect(guide).toBe('You are the lead of this Kinetic hub.\n\nThe catalog:\n- triage (read): first, for any issue that is not trivial\n- fix (write): the one writer of an item');
  // A draft's status, and its publication with why; why is required, and the hub's refusals come back whole.
  expect(JSON.parse(await tool('kinetic_draft_status').run({ repo: 'octo/proj', number: '3' }))).toMatchObject({ ready: true, rounds: { left: 1 } });
  expect(hub.calls.at(-1)).toEqual({ tool: 'draft_status', args: { repo: 'octo/proj', number: 3 }, auth: 'brain' });
  await expect(tool('kinetic_draft_status').run({ repo: 'octo/proj', number: 4 })).rejects.toThrow('the hub refused: octo/proj#4 has no draft');
  await expect(tool('kinetic_draft_publish').run({ repo: 'octo/proj', number: 3 })).rejects.toThrow('missing argument: why');
  expect(JSON.parse(await tool('kinetic_draft_publish').run({ repo: 'octo/proj', number: 3, why: 'review approved revision 2 with RAN lines' }))).toMatchObject({ published: true, pull_url: 'https://github.com/octo/proj/pull/40' });
  expect(hub.calls.at(-1)).toEqual({ tool: 'draft_publish', args: { repo: 'octo/proj', number: 3, why: 'review approved revision 2 with RAN lines' }, auth: 'brain' });
  // Asking: in the item's room from repo and number; not answered yet, and said so.
  const asked = await tool('kinetic_ask').run({ who: '@alice', text: 'Keep the old flag?', options: ['keep', 'drop'], repo: 'Octo/Proj', number: 3 });
  expect(hub.calls.at(-1)).toEqual({ tool: 'ask', args: { who: 'alice', text: 'Keep the old flag?', options: ['keep', 'drop'], room: '#octo/proj/3' }, auth: 'brain' });
  expect(asked).toStartWith('Asked, not answered yet: question ');
  expect(asked).toContain('Its answer wakes you when it comes.');
  await expect(tool('kinetic_ask').run({ who: 'alice', text: 'Where?' })).rejects.toThrow('give room, repo and number, or task');
  await expect(tool('kinetic_ask').run({ room: '#lobby' })).rejects.toThrow('give who and text, or question');
  // The answer, when it comes, is the lead's whatever it watches.
  const question = JSON.parse(asked.slice(asked.indexOf('\n') + 1)).question;
  hub.push('room.message', '#octo/proj/3', { from: { kind: 'person', login: 'alice' }, kind: 'answer', text: 'drop', mentions: [], reply_to: question });
  await until(() => b.got.length === 1);
  expect(b.got[0]!.text).toContain(`@alice answers your message ${question} in #octo/proj/3`);
  // Reading is scriptable; publishing and asking are not.
  for (const name of ['kinetic_guide', 'kinetic_draft_status']) expect(tool(name)).toMatchObject({ idempotent: true, scripted: true });
  for (const name of ['kinetic_draft_publish', 'kinetic_ask']) expect(tool(name).scripted).toBeUndefined();
});

/** The last call of one hub tool: giving work pushes item events, whose reading looks tasks up meanwhile. */
const lastCall = (hub: ReturnType<typeof fakeHub>, tool: string) => hub.calls.filter((c) => c.tool === tool).at(-1);

test('giving work says why and trivial, and the hub\'s already, overlaps and proposals are said plainly', async () => {
  const x = brain(), { hub, tool } = x;
  withItems(hub);
  hub.roles.push({ name: 'triage', prompt: 'Triage it.', version: 1 }, { name: 'fix', prompt: 'Fix it.', version: 1 });
  await ready(x);
  await tool('kinetic_give').run({ repo: 'octo/proj', number: 4, role: 'fix', why: 'a typo @alice reported', trivial: true, note: 'Fixing the typo.' });
  expect(lastCall(hub, 'item_give')).toEqual({ tool: 'item_give', args: { repo: 'octo/proj', number: 4, role: 'fix', why: 'a typo @alice reported', trivial: true, note: 'Fixing the typo.' }, auth: 'brain' });
  await expect(tool('kinetic_give').run({ repo: 'octo/proj', number: 4, role: 'fix', trivial: true })).rejects.toThrow('trivial needs why');
  // Given again where its result stands: nothing opened, and the result to read.
  hub.answers.set('item_give', (a) => ({ repo: a.repo, number: a.number, role: a.role, already: { task: '8', verdict: 'approve' } }));
  const again = await tool('kinetic_give').run({ repo: 'octo/proj', number: 3, role: 'review', why: 'revision 2' });
  expect(again).toStartWith('Nothing opened: a result of this role already stands for the current revision (task 8, verdict approve). Read it (kinetic_task 8)');
  expect(JSON.parse(again.slice(again.indexOf('\n') + 1))).toMatchObject({ already: { task: '8' } });
  // Opened, touching other live work.
  hub.answers.set('item_give', (a) => ({ repo: a.repo, number: a.number, task: '12', overlaps: { paths: ['src/a.c'], source: 'triage', with: [{ number: 5, task: '10' }, { number: 6 }] } }));
  expect(await tool('kinetic_give').run({ repo: 'octo/proj', number: 4, role: 'fix', why: 'triage done' })).toStartWith('Opened, but its paths touch other live work in the project: #5 (task 10), #6. Merge the items or order them');
  // A plain answer stays plain JSON.
  hub.answers.delete('item_give');
  expect(JSON.parse(await tool('kinetic_give').run({ repo: 'octo/proj', number: 9, role: 'review', why: 'opened by @bob' }))).toMatchObject({ repo: 'octo/proj', number: 9 });
  // A role the lead defines is a proposal the operators decide.
  hub.answers.set('role_define', () => ({ proposed: true, request: 41, room: '#operators' }));
  const proposed = await tool('kinetic_role_define').run({ name: 'fuzz', prompt: 'Fuzz the parser.', project: 'octo/proj', why: 'parser crashes recur' });
  expect(lastCall(hub, 'role_define')).toEqual({ tool: 'role_define', args: { name: 'fuzz', prompt: 'Fuzz the parser.', project: 'octo/proj', why: 'parser crashes recur' }, auth: 'brain' });
  expect(proposed).toStartWith('Proposed, not defined: the operators decide it (request 41 in #operators). The role exists once one approves');
  // Outcomes first, activity last.
  const m = JSON.parse(await tool('kinetic_metrics').run({}));
  expect(Object.keys(m)[0]).toBe('outcomes');
  expect(Object.keys(m).at(-1)).toBe('activity');
  expect(Object.keys(m.projects[0])[0]).toBe('outcomes');
  // A lead token is asked for by the scope both a hub of 1.2 and an older one read as the lead's.
  await tool('kinetic_token_create').run({ name: 'morsel', scope: 'lead' });
  expect(lastCall(hub, 'token_create')).toEqual({ tool: 'token_create', args: { name: 'morsel', scope: 'brain' }, auth: 'brain' });
  await expect(tool('kinetic_token_create').run({ name: 'x', scope: 'root' })).rejects.toThrow('scope is operator or lead');
});

test('on a hub before 1.2 the lead\'s new tools say plainly that it lacks them, and what serves instead', async () => {
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' }, older: true });
  cleanup.push(hub.stop);
  const x = brain({ hub }), { tool } = x;
  withItems(hub);
  await ready(x);
  await expect(tool('kinetic_guide').run({})).rejects.toThrow('this hub has no guide: it is older than Kinetic 1.2');
  await expect(tool('kinetic_draft_status').run({ repo: 'octo/proj', number: 3 })).rejects.toThrow('kinetic_pr_status shows them');
  await expect(tool('kinetic_draft_publish').run({ repo: 'octo/proj', number: 3, why: 'ready' })).rejects.toThrow('this hub has no draft_publish');
  await expect(tool('kinetic_ask').run({ who: 'alice', text: 'ok?', room: '#lobby' })).rejects.toThrow('kinetic_post {kind: "question"}');
  // What it has still works as before.
  expect(JSON.parse(await tool('kinetic_metrics').run({}))).toMatchObject({ merged_to_default: { count: 3 } });
});

test('messages for the lead wake it by for or mention, brain or lead alike; its own words are not told back, the hub\'s notes are', async () => {
  const x = brain(), { hub, b, k, quiet } = x;
  hub.tasks.set('7', { id: 7, repo: 'octo/proj', kind: 'issue', number: 3, role: 'fix', title: 'Crash', state: 'assigned', attempts: [] });
  await ready(x);
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'alice' }, kind: 'question', text: 'How do I join?', mentions: [], for: 'lead' });
  hub.push('room.message', '#octo/proj', { from: { kind: 'person', login: 'bob' }, kind: 'message', text: '@lead which role?', mentions: ['lead'] });
  hub.push('room.message', '#octo/proj', { from: { kind: 'agent', login: 'carol', task: 7 }, kind: 'question', text: '@Lead may I?', mentions: ['@Lead'] });
  // Its own, by either kind: not told.
  hub.push('room.message', '#lobby', { from: { kind: 'lead', name: 'brain' }, kind: 'message', text: 'mine', mentions: [] });
  hub.push('room.message', '#lobby', { from: { kind: 'brain', name: 'brain' }, kind: 'message', text: 'mine too', mentions: [] });
  // In an item's room: the hub's note about a task, told about that task; talk with no task, about the room.
  hub.push('room.message', '#octo/proj/3', { from: { kind: 'brain', name: 'hub' }, kind: 'note', text: 'Revision 2 of the draft.', mentions: [], task: 7 });
  hub.push('room.message', '#octo/proj/4', { from: { kind: 'person', login: 'dave' }, kind: 'message', text: 'hi', mentions: [] });
  await until(() => k.bus.status().seq === 7);
  await k.bus.settled();
  expect(texts(b)).toHaveLength(3);
  expect(texts(b)[0]).toStartWith('Kinetic #1 room.message: @alice writes to you (no agent or person is there to answer) in #lobby');
  expect(texts(b)[1]).toStartWith('Kinetic #2 room.message: @bob mentions @lead in #octo/proj');
  expect(texts(b)[2]).toStartWith('Kinetic #3 room.message: @carol\'s agent on task 7 (@agent:7) mentions @lead in #octo/proj');
  expect(quiet().map((q) => [q.about, q.text.split(',')[0]])).toEqual([
    ['https://hub.test/t/7', 'Kinetic #6 room.message: the hub in #octo/proj/3 (https://hub.test/r/octo/proj/3)'],
    ['https://hub.test/r/octo/proj/4', 'Kinetic #7 room.message: @dave in #octo/proj/4 (https://hub.test/r/octo/proj/4)'],
  ]);
  // A comment on GitHub that calls @lead on an item no task works on is told about the projects at once.
  const read = reader({ origin: HUB, self: () => 'brain', posted: new Set(), requests: new Set(), task: async () => null });
  const said = await read({ seq: 9, ts: Date.now(), type: 'item.commented', subject: 'o/r#5', data: { repo: 'o/r', number: 5, kind: 'issue', title: 't', author: 'eve', excerpt: 'ping @lead', created_at: 0 } });
  expect(said?.about).toBe('https://hub.test/projects');
  expect(said?.digest).toBeUndefined();
});

test('a draft ready to publish or out of rounds wakes the lead whatever it watches; published and closed are set down quietly', async () => {
  const x = brain({ watched: ['https://hub.test/projects', 'https://hub.test/tasks'] }), { hub, b, k, quiet } = x;
  await ready(x);
  hub.push('draft.revised', 'octo/proj#3', { repo: 'octo/proj', number: 3, draft: 1, revision: 2, task: 9 });
  hub.push('draft.ready', 'octo/proj#3', { repo: 'octo/proj', number: 3, draft: 1, revision: 2, verdicts: [{ role: 'review', task: '10', state: 'done', verdict: 'approve', by: 'alice', current: true }] });
  hub.push('draft.asked', 'octo/proj#5', { repo: 'octo/proj', number: 5, draft: 2, question: 40, room: '#octo/proj/5' });
  hub.push('draft.published', 'octo/proj#3', { repo: 'octo/proj', number: 3, draft: 1, revision: 2, url: 'https://github.com/octo/proj/pull/40', kind: 'pull_request' });
  hub.push('draft.closed', 'octo/proj#5', { repo: 'octo/proj', number: 5, draft: 2, why: 'issue closed' });
  hub.push('draft.granted', 'octo/proj#5', { repo: 'octo/proj', number: 5, draft: 2, granted: 1, by: 'bob' });
  await until(() => k.bus.status().seq === 6);
  await k.bus.settled();
  expect(texts(b)).toEqual([
    'Kinetic #2 draft.ready: the draft for octo/proj#3 revision 2 is ready (review approve (task 10)). Publish it with kinetic_draft_publish {repo: "octo/proj", number: 3, why}, or say why not in #octo/proj/3.',
    'Kinetic #3 draft.asked: the draft for octo/proj#5 spent its writer rounds; a person decides now (question 40 in #octo/proj/5, to its maintainers and the operators). Give no more writers to it; publish what is approved (kinetic_draft_status) or wait for their answer.',
  ]);
  expect(quiet().map((q) => [q.about, q.text.split(':')[0]])).toEqual([
    ['https://hub.test/r/octo/proj/3', 'Kinetic #4 draft.published'],
    ['https://hub.test/r/octo/proj/5', 'Kinetic #5 draft.closed'],
  ]);
  // Nothing polls the draft: the kit read no draft_status on its own.
  expect(hub.calls.some((c) => c.tool === 'draft_status')).toBe(false);
  expect(readFileSync(join(import.meta.dir, 'prompt.md'), 'utf8')).toContain('on draft.ready');
});

test('Kinetic 1.5: instructions carry context and scope, the hub\'s notes on them are said first, and a give is told by its task, no label', async () => {
  const x = brain(), { hub, tool } = x;
  withItems(hub);
  hub.roles.push({ name: 'fix', prompt: 'Fix it.', version: 1 });
  await ready(x);
  // Context and scope go to the hub as given; the answer names the task, opened inside Kinetic.
  const context = [{ task: '1917', note: 'the design it follows' }, { item: 'octo/proj#3' }, { message: 40 }];
  const plain = await tool('kinetic_give').run({ repo: 'octo/proj', number: 4, role: 'fix', why: 'triage done', scope: 'partial', context,
    instructions: 'Goal: follow the design. Must not change: results. Done when: make test passes.' });
  expect(lastCall(hub, 'item_give')?.args).toEqual({ repo: 'octo/proj', number: 4, role: 'fix', why: 'triage done', scope: 'partial', context,
    instructions: 'Goal: follow the design. Must not change: results. Done when: make test passes.' });
  const answer = JSON.parse(plain), opened = String(answer.task);
  expect(answer).toMatchObject({ opened: true, scope: 'partial', context });
  expect(opened).toMatch(/^\d+$/);
  expect(answer.label).toBeUndefined();
  expect(hub.tasks.get(opened)).toMatchObject({ scope: 'partial', context });
  // Context said as JSON text, or as plain references, is still a list of entries.
  await tool('kinetic_give').run({ repo: 'octo/proj', number: 9, role: 'review', why: 'opened by @bob', context: JSON.stringify([{ task: 7 }]) });
  expect(lastCall(hub, 'item_give')?.args.context).toEqual([{ task: 7 }]);
  await tool('kinetic_give').run({ repo: 'octo/proj', number: 9, role: 'review', why: 'opened by @bob', context: 'octo/proj#3, task 7, message 40' });
  expect(lastCall(hub, 'item_give')?.args.context).toEqual([{ item: 'octo/proj#3' }, { task: '7' }, { message: 40 }]);
  expect(contextOf([{ message: '12' }, 'octo/lib#2', 'nonsense'])).toEqual([{ message: 12 }, { item: 'octo/lib#2' }, 'nonsense']);
  await expect(tool('kinetic_give').run({ repo: 'octo/proj', number: 4, role: 'fix', why: 'x', scope: 'all' })).rejects.toThrow('the hub refused: scope is partial or fix');
  // Bare references and a SCOPE: line: taken, with the hub's notes said before the answer.
  const noted = await tool('kinetic_give').run({ repo: 'octo/proj', number: 4, role: 'fix', why: 'triage done', instructions: 'Follow design 1884.\nSCOPE: partial' });
  expect(noted).toStartWith('Taken, with notes on the instructions (an agent will find them hard to use; fix them with kinetic_instruct):\n- The instructions refer to "design 1884"');
  expect(noted).toContain('- The instructions contain SCOPE:');
  expect(JSON.parse(noted.slice(noted.indexOf('\n{') + 1)).notes).toHaveLength(2);
  // kinetic_instruct takes context too, and says its notes.
  const told = await tool('kinetic_instruct').run({ task: '7', instructions: 'Keep task 1917 as it is.', context: [{ item: 'octo/proj#4', note: 'the same crash' }] });
  expect(lastCall(hub, 'task_instruct')?.args).toEqual({ task: '7', instructions: 'Keep task 1917 as it is.', context: [{ item: 'octo/proj#4', note: 'the same crash' }] });
  expect(told).toStartWith('Taken, with notes on the instructions');
  expect(told).toContain('"task 1917"');
  expect(JSON.parse(await tool('kinetic_instruct').run({ task: '7', context: [] }))).toEqual({ task: '7', context: [], delivered: true });
  expect(lastCall(hub, 'task_instruct')?.args).toEqual({ task: '7', context: [] });
  // A hub before 1.5 labels the item and names no task: said so, with what did not reach it.
  hub.answers.set('item_give', (a) => ({ repo: a.repo, number: a.number, role: a.role, label: `kinetic:${a.role}` }));
  const older = await tool('kinetic_give').run({ repo: 'octo/proj', number: 9, role: 'review', why: 'opened by @bob', context: [{ task: '7' }] });
  expect(older).toStartWith('Given with the label kinetic:review, but the hub did not name a task: one before Kinetic 1.5 opens it from the label (kinetic_tasks {repo} shows it), and context did not reach it: say it in the instructions.');
  // An older withdraw answer stays plain JSON.
  hub.answers.set('item_withdraw', (a) => ({ repo: a.repo, number: a.number, removed: ['kinetic:review'] }));
  expect(JSON.parse(await tool('kinetic_withdraw').run({ repo: 'octo/proj', number: 9 }))).toEqual({ repo: 'octo/proj', number: 9, removed: ['kinetic:review'] });
  // No tool says a label asks for work.
  for (const t of x.k.tools) expect(t.spec.description).not.toMatch(/label(s)? (it )?kinetic:ROLE|kinetic labels go/);
  expect(tool('kinetic_give').spec.description).toContain('nothing is written on GitHub (no label)');
  expect(tool('kinetic_labels').spec.description).toContain('Labels ask agents for nothing');
  const said = readFileSync(join(import.meta.dir, 'prompt.md'), 'utf8');
  for (const words of ['Goal, Must not change, Done when', '`context`', '`scope` as a field', '`notes`']) expect(said).toContain(words);
});
