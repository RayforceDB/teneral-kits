import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { afterEach, expect, test } from 'bun:test';
import { readFileSync, rmSync, statSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fakeHub } from './fake-hub';
import { contextOf, kinetic, summary } from './index';
import { CURSOR_KIND, connection, originOf, reader } from './hub';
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
function brain(o: { hub?: ReturnType<typeof fakeHub>; dir?: string; watched?: string[]; token?: string; digestMs?: number; idleQuietMs?: number; wakeMs?: number; soonMs?: number } = {}) {
  const hub = o.hub ?? fakeHub({ tokens: { [TOKEN]: 'brain' } });
  if (o.hub === undefined) cleanup.push(hub.stop);
  const watched = new Set(o.watched ?? []);
  const b = bench('kinetic-brain', MANIFEST, { settings: { hub: HUB, token: o.token ?? TOKEN }, concerns: (a: string) => watched.has(a), ...(o.dir ? { dir: o.dir } : {}) });
  const k = kinetic({ core: b.core, endpoint: hub.origin, backoff: { min: 20, max: 100 }, settleMs: 20, digestMs: o.digestMs ?? 60_000, wakeMs: o.wakeMs ?? 20, ...(o.soonMs !== undefined ? { soonMs: o.soonMs } : {}), ...(o.idleQuietMs !== undefined ? { idleQuietMs: o.idleQuietMs } : {}) });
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
  // What wakes it needs no intention; the rest is set down below /log.
  expect(b.got[0].text).toContain('You are woken only for what needs your judgement');
  expect(b.got[0].text).toContain('set down quietly, about https://hub.test/log/...');
  b.got.splice(0);
  hub.push('room.message', '#octo/proj', { from: { kind: 'person', login: 'bob' }, kind: 'question', text: 'Which role for flaky CI? @brain', mentions: ['brain'] });
  await until(() => b.got.length === 1);
  expect(b.got[0].source).toBe('agent:kinetic-brain');
  expect(b.got[0].text).toStartWith('Kinetic #2 room.message: @bob mentions @lead in #octo/proj (https://hub.test/r/octo/proj), a question, message 2:\n> Which role for flaky CI? @brain');
  expect(b.got[0].text).toContain('kinetic_post {room: "#octo/proj", reply_to: 2, kind: "answer"}');
  expect(JSON.stringify(b.events())).not.toContain(TOKEN);
});

test('what needs the lead wakes it whatever it watches; the rest is set down below /log whatever it watches', async () => {
  const x = brain(), { hub, b, k, quiet, watched } = x;
  await ready(x);
  // Even an intention naming the board's addresses does not wake it for what is routine.
  for (const a of ['https://hub.test/tasks', 'https://hub.test/projects', 'https://hub.test/t/7', 'https://hub.test/r/lobby']) watched.add(a);
  hub.tasks.set('7', { id: 7, repo: 'octo/proj', kind: 'issue', number: 3, role: 'fix', title: 'Crash', attempts: [{ n: 1, outcome: 'failed' }] });
  hub.push('task.journal', '7', { attempt: 1, n: 0, entries: [{ type: 'assistant' }] });
  hub.push('task.usage', '7', { attempt: 1, input_tokens: 5, output_tokens: 5 });
  hub.push('task.opened', '7', { repo: 'octo/proj', kind: 'issue', number: 3, ref: 'main', role: 'fix', title: 'Crash', origin: 'hub' });
  hub.push('project.added', 'octo/new', {});
  hub.push('room.message', '#task/7', { from: { kind: 'agent', login: 'carol', task: 7 }, kind: 'approval.request', text: 'May I force-push?', mentions: ['brain'] });
  hub.push('task.waiting', '7', { attempt: 1, request: 5 });
  hub.push('task.released', '7', { attempt: 1, reason: 'failed', detail: 'tests failed' });
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'dave' }, kind: 'message', text: 'hello all', mentions: [] });
  hub.push('room.message', '#lobby', { from: { kind: 'brain', name: 'brain' }, kind: 'message', text: 'my own words', mentions: [] });
  await until(() => k.bus.status().seq === 9);
  await k.bus.settled();
  expect(quiet().map((q) => [q.text.split(':')[0], q.about])).toEqual([
    ['Kinetic #3 task.opened', 'https://hub.test/log/tasks'],
    ['Kinetic #4 project.added', 'https://hub.test/log/projects'],
    ['Kinetic #7 task.released', 'https://hub.test/log/t/7'],
    ['Kinetic #8 room.message', 'https://hub.test/log/r/lobby'],
  ]);
  expect(quiet()[0]!.text).toContain('given by hub');
  // An agent waiting on an approval: woken, with how to decide it.
  await until(() => b.got.length === 1);
  expect(texts(b)[0]).toStartWith('Kinetic #5 approval.request: @carol\'s agent on task 7 (@agent:7) asks a person to approve before it goes on, request 5 in #task/7; task 7, fix of octo/proj#3 "Crash"');
  expect(texts(b)[0]).toContain('kinetic_decide {request: 5');
  // A second failure of the task wakes it; a task abandoned too.
  hub.tasks.set('7', { ...hub.tasks.get('7'), attempts: [{ n: 1, outcome: 'failed' }, { n: 2, outcome: 'failed' }] });
  hub.push('task.released', '7', { attempt: 2, reason: 'failed', detail: 'again' });
  hub.push('task.opened', '8', { repo: 'octo/proj', kind: 'pr', number: 9, ref: 'abc', role: 'review', title: 'Speed up' });
  hub.push('task.abandoned', '7', { failures: 3 });
  await until(() => b.got.length === 2);
  expect(texts(b)[1]).toContain('Kinetic #10 task.released: task 7');
  expect(texts(b)[1]).toContain('attempt 2 failed (2 failed, 2 released of 2 attempts so far)');
  expect(texts(b)[1]).toContain('It keeps stumbling');
  expect(texts(b)[1]).toContain('\n\nKinetic #12 task.abandoned: task 7');
  expect(texts(b)[1]).not.toContain('task.opened');
  expect(quiet().at(-1)!.text).toStartWith('Kinetic #11 task.opened: new task 8');
});

test('an answer to the brain\'s own message is said to it, like a mention', async () => {
  const x = brain(), { hub, b, tool } = x;
  await ready(x);
  const posted = JSON.parse(await tool('kinetic_post').run({ full: true, room: '#octo/proj', text: 'Who owns the CI? @alice', mentions: ['@alice'] }));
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
  const task = JSON.parse(await tool('kinetic_task').run({ full: true, id: 4 }));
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
  expect(JSON.parse(await tool('kinetic_roles').run({ full: true }))).toEqual([{ name: 'review', prompt: 'Review it.', version: 1 }, { name: 'triage', prompt: 'Label and route it.', version: 1 }]);

  hub.waiting.push({ request: 30, room: '#task/4', task: 4, text: 'May I delete the branch?' });
  await tool('kinetic_decide').run({ request: 30, decision: 'deny', text: 'Keep it; open a new one.' });
  expect(hub.calls.at(-1)).toEqual({ tool: 'room_post', args: { room: '#task/4', text: 'Keep it; open a new one.', kind: 'approval.reply', reply_to: 30, decision: 'deny' }, auth: 'brain' });
  await expect(tool('kinetic_decide').run({ request: 31, decision: 'approve', text: 'ok' })).rejects.toThrow('request 31 is not waiting');

  hub.push('task.journal', '4', { attempt: 1, n: 0, entries: [{ type: 'assistant', text: 'long words' }, { type: 'result' }] });
  const events = JSON.parse(await tool('kinetic_events').run({ full: true, since: '0' }));
  expect(hub.calls.at(-1)?.args).toEqual({ since: 0 });
  expect(events.at(-1)).toMatchObject({ type: 'task.journal', data: { attempt: 1, n: 0, entries: 2 } });
  expect(hub.calls.every((c) => c.auth === 'brain')).toBe(true);
});

test('reading of one event, and the addresses as the body takes them', async () => {
  expect(originOf('hub.example.org/')).toBe('https://hub.example.org');
  expect(originOf('http://hub.example.org')).toBeNull();
  const read = reader({ origin: HUB, self: () => 'brain', posted: new Set(), requests: new Set([5]), task: async () => null });
  expect(await read({ seq: 6, ts: 0, type: 'task.waiting', subject: '7', data: { attempt: 1, request: 5 } })).toBeNull();
  expect((await read({ seq: 9, ts: 0, type: 'task.waiting', subject: '7', data: { attempt: 2, request: 8 } }))?.about).toBe('https://hub.test/log/waiting');
  expect((await read({ seq: 10, ts: 0, type: 'task.opened', subject: '11', data: { repo: 'o/r', role: 'fix', number: 1, title: 't', parent: '7' } }))?.about).toBe('https://hub.test/log/t/7');
  expect(await read({ seq: 11, ts: 0, type: 'task.abandoned', subject: '7', data: { failures: 3 } })).toMatchObject({ wake: true });
  for (const type of ['task.journal', 'task.checkpoint', 'task.usage', 'task.assigned', 'node.ready', 'hub.capacity', 'task.prioritized']) expect(await read({ seq: 12, ts: 0, type, subject: '7', data: {} })).toBeNull();
  expect(summary([]).journal).toEqual({ entries: 0, kinds: {}, last: [] });
  // A pull request a task published is the task's; an item event without a project or number is not told.
  expect((await read({ seq: 13, ts: 0, type: 'item.opened', subject: 'o/r#5', data: { repo: 'o/r', number: 5, kind: 'pr', title: 't', task: 7 } }))?.about).toBe('https://hub.test/log/t/7');
  expect(await read({ seq: 14, ts: 0, type: 'item.opened', subject: '', data: { title: 't' } })).toBeNull();
});

test('the kit loads as the body loads it, and says the hub in its prompt within the cap, the same on every turn', () => {
  const b = bench('kinetic-brain', MANIFEST, { settings: { hub: HUB, token: TOKEN } });
  cleanup.push(() => { b.dispose(); rmSync(b.dir, { recursive: true, force: true }); });
  const made = kit({ core: b.core });
  expect(made.tools.map((t) => t.spec.name).every((n) => n.startsWith('kinetic_'))).toBe(true);
  expect(made.sensors).toHaveLength(1);
  expect(made.prompt).toBe('The hub is https://hub.test. Its events wake you only for what needs your judgement, gathered into one message; the rest is set down quietly (kinetic_events reads it).');
  // Nothing in what the kit adds to every request changes between turns: no count, seq or time.
  expect(kit({ core: b.core }).prompt).toBe(made.prompt);
  expect(`${readFileSync(join(import.meta.dir, 'prompt.md'), 'utf8')}${made.prompt}`).not.toMatch(/#\d|\d{4}-\d\d|seq \d/);
  // Every tool takes full, kept here: never sent to the hub.
  for (const t of made.tools) expect((t.spec.parameters as { properties: Record<string, unknown> }).properties.full).toBeDefined();
  const said = readFileSync(join(import.meta.dir, 'prompt.md'), 'utf8').trim();
  expect(`${said}\n\n${made.prompt}`.length).toBeLessThanOrEqual(2000);
  // Leaving the code to executors is how the lead works unless its owner says otherwise, not a ban that stands over the owner's word.
  expect(said).toMatch(/Write, push or fix code only if the owner lets you/);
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
  expect(JSON.parse(await tool('kinetic_merge').run({ full: true, repo: 'octo/proj', number: '12', force: true, title: 'Fix the crash (#12)', extra: 'dropped' }))).toMatchObject({ merged: true, method: 'squash' });
  expect(last('item_merge')).toEqual({ tool: 'item_merge', args: { repo: 'octo/proj', number: 12, force: true, title: 'Fix the crash (#12)' }, auth: 'brain' });
  await expect(tool('kinetic_merge').run({ repo: 'octo/proj', number: 4 })).rejects.toThrow('is an issue, not a pull request');
  await expect(tool('kinetic_merge').run({ repo: 'octo/proj' })).rejects.toThrow('missing argument: number');
  // Close with a reason; the brain's own words are not told back to it. Reopen.
  expect(JSON.parse(await tool('kinetic_close').run({ full: true, repo: 'octo/proj', number: 4, comment: 'Duplicate of #3, which agents are fixing.' }))).toEqual({ repo: 'octo/proj', number: 4, kind: 'issue', state: 'closed' });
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
  expect(JSON.parse(await tool('kinetic_labels').run({ full: true, repo: 'octo/proj', number: 3, add: ['good first issue'], remove: ['bug'] }))).toMatchObject({ labels: ['kinetic:fix', 'good first issue'], added: ['good first issue'], removed: ['bug'] });
  expect(JSON.parse(await tool('kinetic_update_branch').run({ full: true, repo: 'octo/proj', number: 9 }))).toEqual({ repo: 'octo/proj', number: 9, updated: true, message: 'Updating pull request branch.' });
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
  const given = JSON.parse(await tool('kinetic_give').run({ full: true, repo: 'octo/proj', number: 9, role: 'review', instructions: 'Review only src/io at head abc123; base dev.', note: 'Asked for a review.' }));
  expect(given.instructions).toEqual({ pending: true });
  expect(last('item_give')?.args).toEqual({ repo: 'octo/proj', number: 9, role: 'review', instructions: 'Review only src/io at head abc123; base dev.', note: 'Asked for a review.' });
  expect(hub.pending.get('octo/proj#9 review')).toBe('Review only src/io at head abc123; base dev.');
  // On a live task: replaced, then added to; an ended task refuses.
  expect(JSON.parse(await tool('kinetic_instruct').run({ full: true, task: '7', instructions: 'Only the ARM crash; leave storage/ alone.' }))).toMatchObject({ task: '7', delivered: true });
  expect(last('task_instruct')).toEqual({ tool: 'task_instruct', args: { task: '7', instructions: 'Only the ARM crash; leave storage/ alone.' }, auth: 'brain' });
  await tool('kinetic_instruct').run({ task: 7, instructions: 'Done when test/arm passes.', append: true, extra: 'dropped' });
  expect(last('task_instruct')?.args).toEqual({ task: '7', instructions: 'Done when test/arm passes.', append: true });
  expect(hub.tasks.get('7')!.instructions).toBe('Only the ARM crash; leave storage/ alone.\n\nDone when test/arm passes.');
  await expect(tool('kinetic_instruct').run({ task: '6', instructions: 'x' })).rejects.toThrow('the hub refused: Task 6 is done; instructions are for live tasks');
  await expect(tool('kinetic_instruct').run({ task: '7' })).rejects.toThrow('the hub refused: Give instructions, requires, context or some of them');
  // Consolidating: a one-off role of the project goes; one live tasks use is refused.
  expect(JSON.parse(await tool('kinetic_role_remove').run({ full: true, name: 'parted-append', project: 'octo/proj' }))).toEqual({ removed: 'parted-append', project: 'octo/proj' });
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

test('new issues and pull requests, talk, checks and results are set down quietly; a comment that calls @lead wakes it', async () => {
  const x = brain({ watched: ['https://hub.test/projects', 'https://hub.test/t/7'] }), { hub, b, k, quiet } = x;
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
  await until(() => b.got.length === 1);
  // Only the comment that calls the lead wakes it.
  expect(texts(b)[0]).toStartWith(`Kinetic #${at + 4} item.commented: @dave commented on issue octo/proj#4 "Docs typo" (https://github.com/octo/proj/issues/4):\n> Who takes this? @brain\nkinetic_comment {repo: "octo/proj", number: 4, text} answers on GitHub`);
  expect(quiet().map((q) => [q.text.split(':')[0], q.about])).toEqual([
    [`Kinetic #${at + 1} item.opened`, 'https://hub.test/log/projects'],
    [`Kinetic #${at + 2} item.opened`, 'https://hub.test/log/projects'],
    [`Kinetic #${at + 5} item.reviewed`, 'https://hub.test/log/t/7'],
    [`Kinetic #${at + 6} item.checks`, 'https://hub.test/log/t/7'],
    [`Kinetic #${at + 7} result.reviewed`, 'https://hub.test/log/t/7'],
    [`Kinetic #${at + 8} result.checks`, 'https://hub.test/log/t/7'],
    [`Kinetic #${at + 9} result.merged`, 'https://hub.test/log/t/7'],
    [`Kinetic #${at + 10} result.closed`, 'https://hub.test/log/t/6'],
  ]);
  const [opened, given] = quiet().map((q) => q.text);
  expect(opened).toBe('Kinetic #' + (at + 1) + ' item.opened: @alice opened issue octo/proj#10 "Flaky test" (https://github.com/octo/proj/issues/10), labelled bug.\n> It fails one run in five.');
  // A kinetic label asks for nothing since Kinetic 1.5, and the hub triages: no call to give it.
  expect(given).not.toContain('kinetic_give');
  expect(quiet()[2]?.text).toContain('(changes requested), which task 7 (fix) works on');
  expect(quiet()[6]?.text).toContain('the pull request of task 7, role fix "Crash on start" (octo/proj#12, https://github.com/octo/proj/pull/12; https://hub.test/t/7) was merged by @erin');
  expect(quiet()[7]?.text).toContain('was closed without merging');
  // Talk on an item no task names is gathered into the project's digest.
  await k.bus.digest();
  expect(quiet().at(-1)).toMatchObject({ about: 'https://hub.test/log/projects', text: `Kinetic #${at + 3} items.digest: 1 change in octo/proj (https://hub.test/p/octo/proj):\n- #3 "Crash on start" commented by @carol: Still crashes on ARM.` });
  expect(b.got).toHaveLength(1);
  // As the hub sends them: the check in a row of its own, and all the checks of the head beside it.
  hub.push('result.checks', '7', { task: '7', repo: 'octo/proj', number: 12, check: { source: 'check_suite', name: 'github-actions', conclusion: 'success' }, checks: 'pending', failing: [] });
  hub.push('result.checks', '7', { task: '7', repo: 'octo/proj', number: 12, check: { name: 'lint', conclusion: 'failure' }, checks: 'failure', failing: ['lint'] });
  hub.push('item.checks', 'octo/proj#9', { repo: 'octo/proj', number: 9, kind: 'pr', title: 'Speed up', task: 7, check: { name: 'lint', conclusion: 'timed_out' }, checks: 'failure' });
  hub.push('item.checks', 'octo/proj#4', { repo: 'octo/proj', number: 4, kind: 'pr', title: 'Other', check: { name: 'build', conclusion: 'success' }, checks: 'pending' });
  await until(() => k.bus.status().seq === at + 14);
  await k.bus.settled();
  expect(quiet().at(-3)?.text).toEndWith('check github-actions ended success; all its checks: pending.');
  expect(quiet().at(-2)?.text).toEndWith('check lint ended failure; all its checks: failure.');
  expect(quiet().at(-1)).toMatchObject({ about: 'https://hub.test/log/t/7' });
  expect(quiet().at(-1)?.text).toEndWith('check lint ended timed_out; all its checks: failure.');
  await k.bus.digest();
  expect(quiet().at(-1)?.text).toContain('- #4 check build ended success; all its checks: pending');
});

test('what the brain does to items goes to the hub as its tools name it, and its own comments are not told back', async () => {
  const x = brain({ watched: ['https://hub.test/projects'] }), { hub, b, k, tool } = x;
  withItems(hub);
  await ready(x);
  // The sensor calls the hub too (for the item events the tools cause): each tool's own call is looked at.
  const last = (name: string) => hub.calls.filter((c) => c.tool === name).at(-1);
  expect(JSON.parse(await tool('kinetic_projects').run({ full: true }))).toEqual([{ repo: 'octo/proj', open: 1, done: 0, assigned: 1, board: 'https://hub.test/p/octo/proj' }]);
  expect(JSON.parse(await tool('kinetic_items').run({ full: true, repo: 'octo/proj', live: false, kind: 'issue' })).map((i: { number: number }) => i.number)).toEqual([4]);
  expect(last('project_items')).toEqual({ tool: 'project_items', args: { repo: 'octo/proj', live: false, kind: 'issue' }, auth: 'brain' });
  expect(JSON.parse(await tool('kinetic_items').run({ full: true, repo: 'octo/proj', live: true })).map((i: { number: number }) => i.number)).toEqual([3]);
  // labelled is no filter any more: it does not go to the hub.
  await tool('kinetic_items').run({ repo: 'octo/proj', labelled: true });
  expect(last('project_items')?.args).toEqual({ repo: 'octo/proj' });
  // A hub before Kinetic 1.5 knows no live filter: what it answers is kept to it here.
  hub.answers.set('project_items', () => ({ repo: 'octo/proj', items: [{ number: 3, tasks: [{ id: 7, state: 'assigned' }] }, { number: 4, tasks: [{ id: 6, state: 'done' }] }, { number: 9, tasks: [] }] }));
  expect(JSON.parse(await tool('kinetic_items').run({ full: true, repo: 'octo/proj', live: false })).items.map((i: { number: number }) => i.number)).toEqual([4, 9]);
  hub.answers.delete('project_items');
  expect(JSON.parse(await tool('kinetic_item').run({ full: true, repo: 'octo/proj', number: '9' }))).toMatchObject({ number: 9, kind: 'pr' });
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
  expect(withdrawn).toMatch(/^Cancelled on the hub: task \d+\. Nothing was written on GitHub\.\nrepo: octo\/proj\nnumber: 4\ncancelled: \d+$/);
  expect(await tool('kinetic_withdraw').run({ repo: 'octo/proj', number: 4 })).toStartWith('Nothing was live to cancel. Nothing was written on GitHub.');
  // Nothing on GitHub: the item keeps its labels as they were.
  expect(hub.items.get('octo/proj')!.find((i) => i.number === 4)!.labels).toEqual([]);
  await tool('kinetic_comment').run({ repo: 'octo/proj', number: 4, text: 'Given to agents with the docs role: a fix comes as a pull request.' });
  expect(last('item_comment')?.args).toEqual({ repo: 'octo/proj', number: 4, text: 'Given to agents with the docs role: a fix comes as a pull request.' });
  // Someone else's comment on the same issue is told; the brain's own, though GitHub tells only its beginning, is not.
  hub.push('item.commented', 'octo/proj#4', { repo: 'octo/proj', number: 4, kind: 'issue', title: 'Docs typo', author: 'dave', excerpt: 'Thanks!' });
  await until(() => hub.events.length === k.bus.status().seq);
  await k.bus.digest();
  await until(() => x.quiet().some((g) => g.text.includes('Thanks!')));
  expect(x.quiet().filter((q) => q.text.includes('commented by')).length).toBe(1);
  expect([...texts(b), ...x.quiet().map((q) => q.text)].some((t) => t.includes('Given to agents'))).toBe(false);

  await tool('kinetic_mute').run({ who: 'spammer' });
  expect(last('mute')).toMatchObject({ tool: 'mute', args: { who: 'spammer' } });
  await tool('kinetic_unmute').run({ who: '@spammer' });
  expect(last('unmute')).toMatchObject({ tool: 'unmute', args: { who: '@spammer' } });
  expect(JSON.parse(await tool('kinetic_token_create').run({ full: true, name: 'ops', scope: 'operator' }))).toMatchObject({ name: 'ops', token: expect.stringMatching(/^kht_/) });
  await tool('kinetic_token_revoke').run({ name: 'ops' });
  expect(last('token_revoke')).toMatchObject({ tool: 'token_revoke', args: { name: 'ops' } });
  const status = JSON.parse(await tool('kinetic_status').run({ full: true }));
  expect(status.addresses.quiet).toBe('https://hub.test/log');
});

test('updates, closings and passing checks are gathered into one quiet digest a project, and the cursor waits before them', async () => {
  const x = brain({ watched: ['https://hub.test/projects'] }), { hub, b, k } = x;
  withItems(hub);
  hub.projects.push({ repo: 'octo/lib' });
  await ready(x);
  const at = k.bus.status().seq;
  hub.push('item.updated', 'octo/proj#4', { repo: 'octo/proj', number: 4, kind: 'issue', title: 'Docs typo', labels: ['docs'], state: 'open', changed: ['labels'] });
  hub.push('item.updated', 'octo/proj#9', { repo: 'octo/proj', number: 9, kind: 'pr', title: 'Speed up', labels: [], state: 'open', changed: 'synchronize' });
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'a' }, kind: 'message', text: '@brain in between', mentions: ['brain'] });
  hub.push('item.checks', 'octo/proj#9', { repo: 'octo/proj', number: 9, kind: 'pr', title: 'Speed up', conclusion: 'success' });
  hub.push('item.closed', 'octo/lib#2', { repo: 'octo/lib', number: 2, kind: 'pr', title: 'Old idea', state: 'closed', merged: true, author: 'bob', by: 'erin' });
  hub.push('item.closed', 'octo/proj#3', { repo: 'octo/proj', number: 3, kind: 'issue', title: 'Crash on start', state: 'closed', author: 'carol', task: 7 });
  await until(() => k.bus.status().seq === at + 6);
  await k.bus.settled();
  await until(() => b.got.length === 1);
  // Woken: what is said to the lead. Set down: the closing of an item a task works on.
  expect(texts(b).map((t) => t.split(':')[0])).toEqual([`Kinetic #${at + 3} room.message`]);
  expect(x.quiet().map((q) => [q.text.split(':')[0], q.about])).toEqual([[`Kinetic #${at + 6} item.closed`, 'https://hub.test/log/t/7']]);
  // The hub did not say who closed it: no one is named, its author least of all.
  expect(x.quiet()[0]!.text).toContain('was closed, which task 7');
  // Until the digest, the cursor stays before what was gathered.
  await Bun.sleep(60);
  expect(b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: at });
  await k.bus.digest();
  expect(x.quiet().slice(1).map((q) => [q.about, q.text])).toEqual([
    ['https://hub.test/log/projects', `Kinetic #${at + 1}-${at + 4} items.digest: [seq ${at + 1},${at + 2},${at + 4}] 3 changes in octo/proj (https://hub.test/p/octo/proj):\n- #4 "Docs typo" updated (labels), labels docs\n- #9 "Speed up" updated (synchronize)\n- #9 checks ended success`],
    ['https://hub.test/log/projects', `Kinetic #${at + 5} items.digest: 1 change in octo/lib (https://hub.test/p/octo/lib):\n- #2 "Old idea" merged by @erin`],
  ]);
  expect(b.got).toHaveLength(1);
  expect(b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: at + 6 });
});

test('what was gathered and not yet told is read again after a restart, and told once', async () => {
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' } });
  cleanup.push(hub.stop);
  withItems(hub);
  const first = brain({ hub });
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
  const second = brain({ hub, dir: first.b.dir, digestMs: 30 });
  cleanup.push(() => rmSync(first.b.dir, { recursive: true, force: true }));
  await until(() => second.quiet().some((q) => q.text.includes('items.digest')));
  expect(hub.subscribes.at(-1)?.since).toBe(at);
  expect(second.quiet().find((q) => q.text.includes('items.digest'))!.text).toBe(`Kinetic #${at + 1}-${at + 3} items.digest: [seq ${at + 1},${at + 3}] 2 changes in octo/proj (https://hub.test/p/octo/proj):\n- #4 "Docs typo" updated (title)\n- #9 "Speed up" updated (title)`);
  await Bun.sleep(80);
  // The message told before the stop is not told again.
  expect(second.b.got).toHaveLength(0);
  await until(() => second.b.notes(CURSOR_KIND).at(-1)?.seq === at + 3);
});

test('what wakes the lead in a burst is told as one line after the window; a stop before it loses nothing and tells nothing twice', async () => {
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' } });
  cleanup.push(hub.stop);
  const first = brain({ hub, wakeMs: 60_000 });
  await ready(first);
  const at = first.k.bus.status().seq;
  const say = (text: string) => hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'a' }, kind: 'message', text, mentions: ['lead'] });
  say('@lead one'); say('@lead two');
  hub.push('task.opened', '9', { repo: 'o/r', kind: 'issue', number: 1, role: 'triage', title: 't' });
  say('@lead three');
  await until(() => first.k.bus.status().seq === at + 4);
  await first.k.bus.settled();
  // Within the window nothing is told, and the cursor stays before the first that waits.
  expect(first.b.got).toHaveLength(0);
  await Bun.sleep(40);
  expect(first.b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: at });
  // Stopped before the window ended: read again at the next start, and told there as one line.
  first.stop();
  await first.k.bus.settled();
  const second = brain({ hub, dir: first.b.dir, wakeMs: 60_000 });
  cleanup.push(() => rmSync(first.b.dir, { recursive: true, force: true }));
  await until(() => second.k.bus.status().seq === at + 4);
  await second.k.bus.settled();
  expect(second.b.got).toHaveLength(0);
  await second.k.bus.wake();
  expect(second.b.got).toHaveLength(1);
  const told = second.b.got[0]!.text;
  expect(told.split('\n\n').map((t: string) => t.split(':')[0])).toEqual([`Kinetic #${at + 1} room.message`, `Kinetic #${at + 2} room.message`, `Kinetic #${at + 4} room.message`]);
  // The quiet one was set down once, though read twice (both read one journal).
  expect(second.quiet().filter((q) => q.text.includes('task.opened'))).toHaveLength(1);
  await until(() => second.b.notes(CURSOR_KIND).at(-1)?.seq === at + 4);
  // A third start tells none of it again: each event of the line is known as told.
  second.stop();
  await second.k.bus.settled();
  const third = brain({ hub, dir: first.b.dir });
  await until(() => third.k.bus.status().connected);
  say('@lead four');
  await until(() => third.b.got.length === 1);
  expect(third.b.got[0]!.text).toStartWith(`Kinetic #${at + 5} room.message`);
});

test('a message the hub says is for the brain wakes it whatever it watches, and in a finished task\'s thread asks about the result', async () => {
  const x = brain(), { hub, b, quiet } = x;
  hub.tasks.set('6', { id: 6, repo: 'octo/proj', kind: 'issue', number: 4, role: 'fix', title: 'Docs typo', state: 'done', attempts: [] });
  hub.tasks.set('7', { id: 7, repo: 'octo/proj', kind: 'issue', number: 3, role: 'fix', title: 'Crash', state: 'assigned', attempts: [] });
  await ready(x);
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'alice' }, kind: 'question', text: 'How do I add my repo?', mentions: [], for: 'brain' });
  hub.push('room.message', '#task/6', { from: { kind: 'person', login: 'bob' }, kind: 'question', text: 'Did this land?', mentions: [], for: 'brain' });
  hub.push('room.message', '#task/7', { from: { kind: 'person', login: 'bob' }, kind: 'message', text: 'Hi agent', mentions: [] });
  await until(() => b.got.length === 1);
  await x.k.bus.settled();
  // Both in one line: one turn.
  b.got.splice(0, 1, ...b.got[0]!.text.split('\n\n').map((text: string) => ({ ...b.got[0], text })));
  expect(texts(b)[0]).toStartWith('Kinetic #1 room.message: @alice writes to you (no agent or person is there to answer) in #lobby (https://hub.test/r/lobby), a question, message 1:\n> How do I add my repo?');
  expect(texts(b)[0]).toContain('kinetic_post {room: "#lobby", reply_to: 1, kind: "answer"}');
  expect(texts(b)[0]).not.toContain('This is the thread');
  expect(texts(b)[1]).toContain('in #task/6 (https://hub.test/r/task/6)');
  expect(texts(b)[1]).toContain('This is the thread of task 6, which is done: answer about its result (kinetic_task 6');
  // Not for the lead: set down about its task.
  expect(quiet().map((q) => q.about)).toEqual(['https://hub.test/log/t/7']);
});

test('agents idle with nothing to take are set down quietly, once until they are busy again, and never ask for work', async () => {
  const x = brain({ watched: ['https://hub.test/tasks'], idleQuietMs: 0 }), { hub, b, k, quiet } = x;
  await ready(x);
  hub.push('hub.capacity', 'hub', { agents: 3, nodes: 2 });
  hub.push('hub.idle', 'hub', { free: 2, nodes: 1, queue_open: 0, takeable: 0, agents: { claude: 2 }, any_project: false, projects_with_free_agents: ['rayforce/rayforce', 'rayforce/rayforce-q'] });
  hub.push('hub.idle', 'hub', { free: 2, queue_open: 0, agents: { claude: 2 }, projects_with_free_agents: [] });
  hub.push('hub.busy', 'hub', { free: 0, running: 3, queue_open: 0, takeable: 0 });
  hub.push('hub.idle', 'hub', { free: 1, queue_open: 2, agents: {}, any_project: true, notes: ['2 open tasks need rust; no free node has it'] });
  await until(() => k.bus.status().seq === 5);
  await k.bus.settled();
  await Bun.sleep(40);
  expect(b.got).toHaveLength(0);
  expect(quiet().map((q) => [q.about, q.text])).toEqual([
    ['https://hub.test/log/tasks', 'Kinetic #2 hub.idle: 2 agents free (claude 2 on nodes choosing rayforce/rayforce, rayforce/rayforce-q), queue empty, nothing real in the backlog for them. Idle is fine.'],
    ['https://hub.test/log/tasks', 'Kinetic #5 hub.idle: 1 agent free (on nodes taking any project), 2 open tasks none of them may take (2 open tasks need rust; no free node has it), nothing real in the backlog for them. Idle is fine.'],
  ]);
  expect(quiet().map((q) => q.text).join('\n')).not.toMatch(/give work|replenish|keep .* busy/i);
});

test('agents idle beside follow-ups only the lead takes further wake it: new ones at once, the same ones again after an hour', async () => {
  const read = reader({ origin: HUB, self: () => 'brain', posted: new Set(), requests: new Set(), task: async () => null, idleQuietMs: 10 * 60_000 });
  let seq = 0;
  const idle = (minute: number, open: number, fresh: number) => read({ seq: ++seq, ts: minute * 60_000, type: 'hub.idle', subject: 'hub', data: { free: 14, queue_open: 0, agents: { claude: 14 }, projects_with_free_agents: ['o/r'], lead_actions: { open, new: fresh } } });
  const busy = (minute: number) => read({ seq: ++seq, ts: minute * 60_000, type: 'hub.busy', subject: 'hub', data: {} });
  // Followed for the first time: what is open is told although the hub told it before.
  const first = await idle(0, 7, 0);
  expect(first?.wake).toBe(true);
  expect(first?.text).toBe('Kinetic #1 hub.idle: 14 agents free (claude 14 on nodes choosing o/r), queue empty, nothing in the backlog for them, but 7 follow-ups only you take further. '
    + 'kinetic_lead_actions lists each with why and its next step: act on it or decide it now, or put it to a person with kinetic_ask. An empty backlog does not mean there is nothing to do.');
  // Free again soon after, with nothing new: no second wake.
  await busy(1);
  expect((await idle(20, 7, 0))?.wake).toBeUndefined();
  // A new one wakes, also within the time an idle line is held back.
  await busy(21);
  const fresh = await idle(22, 1, 1);
  expect(fresh?.wake).toBe(true);
  expect(fresh?.text).toContain('but 1 follow-up (1 new) only you take further');
  // Still open an hour after the lead was last told.
  await busy(23);
  expect((await idle(81, 1, 0))?.wake).toBeUndefined();
  await busy(82);
  expect((await idle(83, 1, 0))?.wake).toBe(true);
  // None open: idle is fine, set down quietly.
  await busy(150);
  const none = await idle(151, 0, 0);
  expect(none?.wake).toBeUndefined();
  expect(none?.text).toEndWith('nothing real in the backlog for them. Idle is fine.');
});

test('the lead reads its follow-ups in brief or whole, and acknowledges one', async () => {
  const x = brain(), { hub, tool } = x;
  await ready(x);
  expect(await tool('kinetic_lead_actions').run({})).toBe('no follow-ups: nothing waits on you alone.');
  hub.leadActions.push({ id: 492297, repo: 'o/r', number: 87, reason: 'out-of-rounds', detail: 'the draft used its writer rounds (3)', next: 'Review the findings and decide whether another round is justified.', upstream: [{ path: ['item:o/r#87', 'item:o/r#90'], state: 'open' }], evidence: { merged: [90] }, acknowledged: false, age_ms: 7_200_000 });
  const said = await tool('kinetic_lead_actions').run({});
  expect(said).toContain('1 follow-up only you take further');
  expect(said).toContain('- o/r#87 out-of-rounds (id 492297): the draft used its writer rounds (3). Next: Review the findings and decide whether another round is justified.');
  expect(said).toContain('Waits on: item:o/r#90 (open).');
  expect(said).toContain('{"merged":[90]}');
  expect(JSON.parse(await tool('kinetic_lead_actions').run({ full: true })).actions[0].id).toBe(492297);
  expect(await tool('kinetic_lead_actions').run({ ack: 492297 })).toContain('acknowledged');
  expect(hub.calls.at(-1)).toEqual({ tool: 'lead_actions', args: { ack: 492297 }, auth: 'brain' });
});

test('an idle line is held back for a while after the last, by the events\' time; a hub without the topic is followed without it', async () => {
  const read = reader({ origin: HUB, self: () => 'brain', posted: new Set(), requests: new Set(), task: async () => null, idleQuietMs: 60_000 });
  const idle = (seq: number, ts: number) => read({ seq, ts, type: 'hub.idle', subject: 'hub', data: { free: 1, queue_open: 0, projects_with_free_agents: ['o/r'] } });
  const busy = (seq: number, ts: number) => read({ seq, ts, type: 'hub.busy', subject: 'hub', data: {} });
  expect((await idle(1, 1_000))?.about).toBe('https://hub.test/log/tasks');
  expect(await busy(2, 2_000)).toBeNull();
  expect(await idle(3, 30_000)).toBeNull();
  expect(await busy(4, 40_000)).toBeNull();
  expect((await idle(5, 61_000))?.text).toBe('Kinetic #5 hub.idle: 1 agent free (on nodes choosing o/r), queue empty, nothing real in the backlog for them. Idle is fine.');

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
  expect(JSON.parse(await tool('kinetic_capacity').run({ full: true }))).toMatchObject({ free: 2, idle: true, by_agent: { claude: { free: 2 } } });
  expect(hub.calls.at(-1)).toEqual({ tool: 'capacity', args: {}, auth: 'brain' });
  expect(JSON.parse(await tool('kinetic_nodes').run({ full: true })).nodes).toEqual([expect.objectContaining({ pin: 'ab12', name: 'atlas' })]);
  expect(hub.calls.at(-1)).toEqual({ tool: 'nodes_list', args: {}, auth: 'brain' });
  expect(JSON.parse(await tool('kinetic_nodes').run({ full: true, pin: 'ab12' })).node.pin).toBe('ab12');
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
  const given = JSON.parse(await tool('kinetic_give').run({ full: true, repo: 'octo/proj', number: 9, role: 'review', requires: ['python', 'make'] }));
  expect(given.requires).toEqual({ value: ['python', 'make'], pending: true });
  expect(last('item_give')?.args).toEqual({ repo: 'octo/proj', number: 9, role: 'review', requires: ['python', 'make'] });
  expect(hub.requires.get('octo/proj#9 review')).toEqual(['python', 'make']);
  // Said as text, it is still a list.
  await tool('kinetic_give').run({ repo: 'octo/proj', number: 9, role: 'review', requires: 'cc, make' });
  expect(last('item_give')?.args.requires).toEqual(['cc', 'make']);
  // On a live task, without new instructions.
  expect(JSON.parse(await tool('kinetic_instruct').run({ full: true, task: '7', requires: ['rust'] }))).toEqual({ task: '7', requires: ['rust'] });
  expect(last('task_instruct')?.args).toEqual({ task: '7', requires: ['rust'] });
  // A role's default.
  expect(JSON.parse(await tool('kinetic_role_define').run({ full: true, name: 'fix', prompt: 'Fix it.', project: 'octo/proj', requires: ['cc', 'make'] })).requires).toEqual(['cc', 'make']);
  expect(JSON.parse(await tool('kinetic_role_define').run({ full: true, name: 'fix', prompt: 'Fix it better.', project: 'octo/proj' })).requires).toEqual(['cc', 'make']);
  // Capacity and the nodes carry each node's tools.
  hub.nodes.push({ pin: 'ab12', name: 'atlas', tools: { python3: '3.13.5', gcc: '14.2.0' }, provides: ['python', 'cc'] });
  Object.assign(hub.capacity, { queue: { open: 2, takeable: 0, notes: ['2 open tasks need rust; no free node has it'] } });
  expect(JSON.parse(await tool('kinetic_nodes').run({ full: true })).nodes[0]).toMatchObject({ tools: { python3: '3.13.5' }, provides: ['python', 'cc'] });
  expect(JSON.parse(await tool('kinetic_capacity').run({ full: true })).queue.notes).toEqual(['2 open tasks need rust; no free node has it']);
  // hub.idle says why open tasks wait, quietly.
  hub.push('hub.idle', 'hub', { free: 1, queue_open: 2, agents: { claude: 1 }, any_project: true, notes: ['2 open tasks need rust; no free node has it'] });
  await until(() => x.quiet().some((q) => q.text.includes('hub.idle')));
  expect(x.quiet().find((q) => q.text.includes('hub.idle'))!.text).toContain('2 open tasks none of them may take (2 open tasks need rust; no free node has it)');
  expect(texts(b).some((t) => t.includes('hub.idle'))).toBe(false);
});

test('the brain defines, lists and removes pipeline rules through the hub, and hears them fire', async () => {
  const x = brain({ watched: ['https://hub.test/tasks'] }), { hub, b, k, tool } = x;
  await ready(x);
  expect(hub.subscribes.at(-1)?.topics).toContain('rules');
  const roles = [{ role: 'review' }, { role: 'audit', requires: ['cc', 'make'], instructions: 'Audit memory safety.', priority: 5 }];
  const made = JSON.parse(await tool('kinetic_rule_define').run({ full: true, name: 'pr-audits', project: 'octo/proj', on: 'pull_request.kinetic', roles, when: { draft: false }, extra: 'dropped' }));
  expect(made).toMatchObject({ name: 'pr-audits', version: 1 });
  expect(hub.calls.at(-1)).toEqual({ tool: 'rule_define', args: { name: 'pr-audits', project: 'octo/proj', on: ['pull_request.kinetic'], roles, when: { draft: false } }, auth: 'brain' });
  expect(JSON.parse(await tool('kinetic_rules').run({ full: true, project: 'octo/proj' })).rules).toEqual([expect.objectContaining({ name: 'pr-audits', on: ['pull_request.kinetic'] })]);
  expect(hub.calls.at(-1)).toEqual({ tool: 'rule_list', args: { project: 'octo/proj' }, auth: 'brain' });
  expect(tool('kinetic_rules')).toMatchObject({ idempotent: true, scripted: true });
  // The rule fires on the hub: set down quietly, with the tasks it opened and the roles it lacked.
  hub.push('rule.fired', 'pr-audits', { rule: 'pr-audits', project: 'octo/proj', on: 'pull_request.kinetic', repo: 'octo/proj', number: 12, kind: 'pr', head: 'abcdef0123456789'.repeat(2) + 'abcdef01', url: 'https://github.com/octo/proj/pull/12', opened: ['41', '42'], skipped: [{ role: 'fuzz', reason: 'no-role' }, { role: 'review', reason: 'exists' }] });
  await until(() => x.quiet().some((q) => q.text.includes('rule.fired')));
  expect(x.quiet().find((q) => q.text.includes('rule.fired'))).toMatchObject({ about: 'https://hub.test/log/tasks', text: 'Kinetic #2 rule.fired: rule pr-audits on pull_request.kinetic for octo/proj#12: opened task 41, task 42; no role fuzz for octo/proj.' });
  // Defining and removing are the brain's own doing: not told back.
  expect(texts(b).some((t) => t.includes('rule.defined'))).toBe(false);
  expect(JSON.parse(await tool('kinetic_rule_remove').run({ full: true, name: 'pr-audits', project: 'octo/proj' }))).toEqual({ removed: 'pr-audits', project: 'octo/proj' });
  await expect(tool('kinetic_rule_remove').run({ name: 'pr-audits' })).rejects.toThrow('No rule pr-audits');
  await until(() => k.bus.status().seq === 3);
  await k.bus.settled();
  expect(x.quiet().filter((q) => q.text.includes('rule.'))).toHaveLength(1);
  expect(b.got).toHaveLength(0);
});

test('open work waiting on what free agents lack is set down quietly, and never asks the lead to make work', async () => {
  const x = brain({ watched: ['https://hub.test/tasks'], idleQuietMs: 0 }), { hub, b, quiet } = x;
  await ready(x);
  // A 1.1 hub's "tasks wanted" lines are left out; what open work lacks is told.
  hub.push('hub.low', 'hub', { deficit: 8, free: 10, takeable: 2, open: 10, reason: 'deficit', by_node: [], by_project: [],
    replenish: ['RayforceDB/rayforce: 6 more tasks wanted for 6 free slots on nodes with cc, make', 'ihrfv: 3 open tasks in its projects need rust, which it lacks'] });
  await until(() => quiet().length === 1);
  expect(quiet()[0]).toMatchObject({ about: 'https://hub.test/log/tasks', text: 'Kinetic #1 hub.low: open work waits on what free agents lack (10 free): ihrfv: 3 open tasks in its projects need rust, which it lacks. '
    + 'Where a task\'s `requires` is wrong, fix it (kinetic_instruct); where a node or a project\'s choice is missing, tell the owner.' });
  // Without the hub's words, from the nodes' missing tools; a project's empty slots alone are no call for work.
  hub.push('hub.low', 'hub', { deficit: 3, free: 4, reason: 'slot-freed', by_node: [{ pin: 'p1', name: 'ihrfv', free: 3, takeable: 0, reasons: { missing_tools: { rust: 3 } } }],
    by_project: [{ repo: 'RayforceDB/rayforce', free_slots_choosing_it: 4, open: 1, takeable_tasks: 1, missing: 3, tools: ['cc', 'make'] }] });
  await until(() => quiet().length === 2);
  expect(quiet()[1]!.text).toStartWith('Kinetic #2 hub.low: open work waits on what free agents lack (4 free): ihrfv lacks rust. Where');
  for (const q of quiet()) expect(q.text).not.toMatch(/wanted|needs 3 tasks|replenish|short of work/i);
  expect(b.got).toHaveLength(0);
  // No deficit, or nothing open that waits: nothing to tell.
  const read = reader({ origin: HUB, self: () => 'brain', posted: new Set(), requests: new Set(), task: async () => null });
  expect(await read({ seq: 9, ts: 0, type: 'hub.low', subject: 'hub', data: { deficit: 0, free: 2 } })).toBeNull();
  expect(await read({ seq: 9, ts: 0, type: 'hub.low', subject: 'hub', data: { deficit: 4, free: 4, replenish: ['o/r: 4 more tasks wanted for 4 free slots'], by_project: [{ repo: 'o/r', missing: 4 }] } })).toBeNull();
  expect((await read({ seq: 10, ts: 0, type: 'task.stale', subject: '7', data: { repo: 'o/r', number: 3, ref: 'a'.repeat(40), head: 'b'.repeat(40) } }))?.about).toBe('https://hub.test/log/t/7');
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
  const one = JSON.parse(await tool('kinetic_pr_status').run({ full: true, repo: 'octo/proj', number: '12', extra: 'dropped' }));
  expect(hub.calls.at(-1)).toEqual({ tool: 'pr_status', args: { repo: 'octo/proj', number: 12 }, auth: 'brain' });
  expect(one).toMatchObject({ repo: 'octo/proj', number: 12, kinetic: true, ready_to_merge: false, missing_roles: ['audit'], blockers: [{ kind: 'missing-role' }] });
  hub.prs.set('octo/proj#12', { ...one, missing_roles: [], blockers: [], ready_to_merge: true });
  expect(JSON.parse(await tool('kinetic_pr_status').run({ full: true, repo: 'octo/proj', number: 12 })).ready_to_merge).toBe(true);
  await expect(tool('kinetic_pr_status').run({ repo: 'octo/proj' })).rejects.toThrow('missing argument: number');
  // Every pull request Kinetic is on, of one project or all.
  expect(JSON.parse(await tool('kinetic_prs_status').run({ full: true, repo: 'octo/proj', state: 'open' })).prs).toEqual([expect.objectContaining({ number: 12, ready_to_merge: true })]);
  expect(hub.calls.at(-1)).toEqual({ tool: 'prs_status', args: { repo: 'octo/proj', state: 'open' }, auth: 'brain' });
  await tool('kinetic_prs_status').run({});
  expect(hub.calls.at(-1)).toEqual({ tool: 'prs_status', args: {}, auth: 'brain' });
  // A failed publish again, from the hub's patch; refused with the reason for a task not done.
  expect(JSON.parse(await tool('kinetic_republish').run({ full: true, task: 6 }))).toEqual({ task: '6', pull_url: 'https://github.com/octo/proj/pull/104', comment_url: null, published: true });
  expect(hub.calls.at(-1)).toEqual({ tool: 'task_republish', args: { task: '6' }, auth: 'brain' });
  await expect(tool('kinetic_republish').run({ task: '7' })).rejects.toThrow('the hub refused: Task 7 is assigned');
  await expect(tool('kinetic_republish').run({})).rejects.toThrow('missing argument: task');
  // What the work came to.
  const m = JSON.parse(await tool('kinetic_metrics').run({ full: true, repo: 'octo/proj', since: '1700000000000' }));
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

test('only the canonical PR URL wakes for non-Kinetic readiness, not checks, blockers or repeated readiness', async () => {
  const url = 'https://github.com/octo/proj/pull/4';
  const x = brain({ watched: [url] }), { hub, b, k, quiet } = x;
  await ready(x);
  const pr = { repo: 'octo/proj', number: 4, title: 'Synthetic change', kinetic: false };
  const turned = { ...pr, ready_to_merge: true, was: { ready_to_merge: false }, removed: ['checks-pending'] };
  hub.push('item.checks', 'octo/proj#4', { ...pr, kind: 'pr', check: { name: 'build', conclusion: 'success' }, checks: 'success' });
  hub.push('pr.status', 'octo/proj#4', { ...turned, url: 'https://other.test/changed' });
  hub.push('pr.status', 'octo/proj#4', { ...turned, was: { ready_to_merge: true }, removed: [] });
  hub.push('pr.status', 'octo/proj#4', { ...pr, ready_to_merge: false, was: { ready_to_merge: true }, added: ['checks-failing'] });
  // Another PR cannot wake the lead by supplying the watched link.
  hub.push('pr.status', 'octo/proj#5', { ...turned, number: 5, url });
  hub.push('pr.status', 'invalid', { ...turned, repo: 'octo/..', url });
  hub.push('pr.status', 'invalid', { ...turned, number: -4, url });
  await until(() => k.bus.status().seq === 7);
  await k.bus.settled();
  await k.bus.digest();
  expect(texts(b)).toHaveLength(1);
  expect(texts(b)[0]).toStartWith('Kinetic #2 pr.status: pull request octo/proj#4');
  expect(quiet().map((q) => [q.about, q.text.split(':')[0]])).toEqual([
    ['https://hub.test/log/projects', 'Kinetic #4 pr.status'],
    ['https://github.com/octo/proj/pull/5', 'Kinetic #5 pr.status'],
    ['https://hub.test/log/projects', 'Kinetic #6 pr.status'],
    ['https://hub.test/log/projects', 'Kinetic #7 pr.status'],
    ['https://hub.test/log/projects', 'Kinetic #1 items.digest'],
  ]);
  expect(quiet().at(-1)?.text).toContain('#4 check build ended success');
});

test('a pull request of Kinetic\'s that turns ready to merge wakes the lead; a blocker and the rest are set down quietly', async () => {
  const x = brain({ watched: ['https://hub.test/projects'] }), { hub, b, k, quiet } = x;
  await ready(x);
  const sha = 'abcdef01'.repeat(5);
  const base = { repo: 'octo/proj', number: 12, url: 'https://github.com/octo/proj/pull/12', title: 'Fix the crash on ARM', head: sha, kinetic: true, task: '7' };
  // Turned ready.
  hub.push('pr.status', 'octo/proj#12', { ...base, ready_to_merge: true, blockers: [], was: { ready_to_merge: false, blockers: ['missing-role'] }, added: [], removed: ['missing-role'] });
  await until(() => b.got.length === 1);
  expect(b.got[0]!.text).toBe(`Kinetic #1 pr.status: pull request octo/proj#12 "Fix the crash on ARM" (https://github.com/octo/proj/pull/12; the result of task 7, https://hub.test/t/7) is ready to merge at abcdef01abcd: checks, reviews and roles pass at its head. `
    + `Read kinetic_pr_status {repo: "octo/proj", number: 12} (its attention: what people said since the head); merge it with kinetic_merge {repo: "octo/proj", number: 12, sha: "${sha}"} if the project's norms allow, or kinetic_hold it with why while something must be settled.`);
  // A new blocker, with its detail: set down.
  hub.push('pr.status', 'octo/proj#12', { ...base, ready_to_merge: false, blockers: [{ kind: 'checks-failing', detail: 'test (ubuntu)' }], was: { ready_to_merge: true, blockers: [] }, added: ['checks-failing'], removed: [] });
  // Not told: a blocker removed while still blocked, still ready, a first status neither ready nor blocked.
  hub.push('pr.status', 'octo/proj#12', { ...base, ready_to_merge: false, blockers: [{ kind: 'running', detail: 'audit' }], was: { ready_to_merge: false, blockers: ['checks-failing', 'running'] }, added: [], removed: ['checks-failing'] });
  hub.push('pr.status', 'octo/proj#12', { ...base, ready_to_merge: true, blockers: [], was: { ready_to_merge: true, blockers: [] }, added: [], removed: [] });
  hub.push('pr.status', 'octo/proj#32', { ...base, number: 32, task: undefined, ready_to_merge: false, blockers: [], was: null, added: [], removed: [] });
  // A pull request Kinetic did not open, ready: set down; a Kinetic one seen first already ready (was null): woken.
  hub.push('pr.status', 'octo/proj#30', { ...base, number: 30, kinetic: false, task: undefined, ready_to_merge: true, blockers: [], was: { ready_to_merge: false, blockers: ['checks-pending'] }, added: [], removed: ['checks-pending'] });
  hub.push('pr.status', 'octo/proj#33', { ...base, number: 33, url: 'https://github.com/octo/proj/pull/33', task: undefined, head: { sha }, ready_to_merge: true, blockers: [], was: null, added: [], removed: [] });
  await until(() => k.bus.status().seq === 7);
  await k.bus.settled();
  await until(() => b.got.length === 2);
  expect(b.got[1]!.text).toStartWith('Kinetic #7 pr.status: pull request octo/proj#33 "Fix the crash on ARM" (https://github.com/octo/proj/pull/33) is ready to merge at abcdef01abcd');
  expect(quiet().map((q) => [q.about, q.text.split(' "')[0]])).toEqual([
    ['https://hub.test/log/projects', 'Kinetic #2 pr.status: pull request octo/proj#12'],
    ['https://github.com/octo/proj/pull/30', 'Kinetic #6 pr.status: pull request octo/proj#30'],
  ]);
  expect(quiet()[0]!.text).toContain('is blocked at abcdef01abcd, no longer ready to merge: checks-failing (test (ubuntu)).');
});

test('the default branch going red and hub.underused entries left to the lead wake it, each once; routine ones and hub.used do not', async () => {
  const x = brain({ watched: ['https://hub.test/tasks', 'https://hub.test/projects'] }), { hub, b, k, quiet } = x;
  await ready(x);
  hub.push('project.ci_failed', 'octo/proj', { repo: 'octo/proj', branch: 'main', sha: 'c0ffee00'.repeat(5), failing: ['test (ubuntu)', 'lint'], question: 77 });
  const entry = (number: number, step: string, not: string, extra: Record<string, unknown> = {}) => ({ repo: 'octo/proj', number, kind: 'issue', title: `Item ${number}`, step, next_role: step === 'triage' ? 'triage' : step === 'review' ? 'review' : 'fix',
    why: `why of ${number}`, takers: [{ pin: 'p1', name: 'atlas' }], assign: { pin: 'p1', name: 'atlas' }, not_autofilled: not, ...extra });
  const top = [
    entry(9, 'review', 'lead-decides'), entry(3, 'round', 'lead-decides', { round: { from: 'checks', pull: 40 } }), entry(4, 'fix', 'overlaps', { overlaps: [{ number: 3, paths: ['src/'] }] }),
    entry(5, 'triage', 'failed', { detail: 'No role triage for octo/proj' }), entry(6, 'fix', 'no-free-slot'), entry(7, 'triage', 'project-autofill-off'),
  ];
  hub.push('hub.underused', 'hub', { free: 3, takeable_backlog: 6, fillable: 3, backlog_total: 8, top });
  await until(() => k.bus.status().seq === 2);
  await k.bus.settled();
  await until(() => b.got.length === 1);
  const [red, under] = b.got[0]!.text.split('\n\n');
  expect(red).toBe('Kinetic #1 project.ci_failed: the default branch main of octo/proj is red at c0ffee00c0ff (test (ubuntu), lint); the hub asked its maintainers and the operators (question 77 in #octo/proj). '
    + 'Find what broke it (kinetic_prs_status, kinetic_events: a recent merge). If Kinetic\'s work did, give a fix on its issue (kinetic_give, why: the red commit) and kinetic_hold what would land on top; otherwise leave it to the people asked. Never fix it yourself.');
  expect(under).toStartWith('Kinetic #2 hub.underused: 3 free agents; the hub left 4 backlog entries to you:\n'
    + '- octo/proj#9 review -> review: why of 9 [lead-decides]; takers atlas\n'
    + '- octo/proj#3 round from checks -> fix: why of 3 [lead-decides]; takers atlas\n'
    + '- octo/proj#4 fix -> fix: why of 4 [overlaps] overlaps #3; takers atlas\n'
    + '- octo/proj#5 triage -> triage: why of 5 [failed: No role triage for octo/proj]; takers atlas\n');
  expect(under).toContain('kinetic_give {repo, number, role: next_role, why: the entry\'s why} (step round: kinetic_draft_round {repo, number, from, why})');
  expect(under).toContain('overlaps: skip unless you can order or merge');
  expect(under).toContain('Never more work on items in flight.');
  expect(under).not.toContain('#6');
  // The same entries again, with a routine change: set down. A new exception wakes, with only itself. hub.used is not told.
  hub.push('hub.underused', 'hub', { free: 2, takeable_backlog: 5, top: top.slice(0, 5) });
  hub.push('hub.used', 'hub', { free: 0, running: 5, takeable_backlog: 0, reason: 'no-free' });
  hub.push('action.autofill', 'octo/proj#7', { repo: 'octo/proj', number: 7, kind: 'issue', role: 'triage', step: 'triage', task: '55', why: 'Auto-fill from the backlog: untriaged', by: { token: 'hub' } });
  hub.push('hub.underused', 'hub', { free: 1, takeable_backlog: 5, top: [...top.slice(0, 2), entry(8, 'relook', 'lead-decides')] });
  await until(() => k.bus.status().seq === 6);
  await k.bus.settled();
  await until(() => b.got.length === 2);
  expect(b.got[1]!.text).toStartWith('Kinetic #6 hub.underused: 1 free agent; the hub left 1 backlog entry to you:\n- octo/proj#8 relook -> fix: why of 8 [lead-decides]');
  // action.autofill is not on the lead's topics; read as one, it is set down.
  expect(quiet().map((q) => [q.about, q.text.split(':')[0]])).toEqual([['https://hub.test/log/tasks', 'Kinetic #3 hub.underused']]);
  const read = reader({ origin: HUB, self: () => 'brain', posted: new Set(), requests: new Set(), task: async () => null });
  expect(await read(hub.events[4]!)).toMatchObject({ about: 'https://hub.test/log/tasks', text: 'Kinetic #5 action.autofill: the hub gave octo/proj#7 triage (task 55): Auto-fill from the backlog: untriaged' });
  expect(await read(hub.events[3]!)).toBeNull();
  expect(quiet()[0]!.text).toBe('Kinetic #3 hub.underused: 2 free agents beside 5 takeable backlog entries; 1 routine (the hub fills them), 4 left to you, told before.');
});

test('a hub that asks what free agents do next wakes the lead each time it asks, with every entry, and not in between', async () => {
  const x = brain(), { hub, b, k, quiet } = x;
  await ready(x);
  const entry = (number: number, not: string, extra: Record<string, unknown> = {}) => ({ repo: 'octo/proj', number, step: 'fix', next_role: 'fix', people: true, why: `why of ${number}`, takers: [{ pin: 'p1', name: 'atlas' }], assign: { pin: 'p1', name: 'atlas' }, not_autofilled: not, ...extra });
  const top = [entry(3, 'lead-first', { detail: 'the hub gives it itself after 2026-12-17T18:00Z if the lead has not answered' }),
    entry(4, 'overlaps', { overlaps: [{ number: 9, paths: ['src/'] }], was: { decision: 'defer', until: ['octo/proj#8'], why: 'The same file.', by: 'brain', at: 1 } })];
  hub.push('hub.underused', 'hub', { free: 20, takeable_backlog: 2, ask: { entries: 2, again: 0 }, top });
  await until(() => b.got.length === 1);
  expect(b.got[0]!.text).toStartWith('Kinetic #1 hub.underused: 20 free agents wait on you. 2 backlog entries have no answer from you:\n- octo/proj#3 fix -> fix (a person waits): why of 3');
  expect(b.got[0]!.text).toContain('the hub gives it itself after 2026-12-17T18:00Z');
  expect(b.got[0]!.text).toContain('overlaps #9; assign atlas; you decided defer until octo/proj#8: The same file., and that is over');
  expect(b.got[0]!.text).toContain('kinetic_backlog_decide');
  // The free slots change: news, set down. The same entries asked again: woken again.
  hub.push('hub.underused', 'hub', { free: 21, takeable_backlog: 2, ask: null, top });
  hub.push('hub.underused', 'hub', { free: 21, takeable_backlog: 2, ask: { entries: 2, again: 2 }, top });
  await until(() => b.got.length === 2);
  expect(b.got[1]!.text).toStartWith('Kinetic #3 hub.underused: 21 free agents wait on you. 2 backlog entries have no answer from you (2 asked before):');
  expect(quiet().map((q) => q.text)).toEqual(['Kinetic #2 hub.underused: 21 free agents beside 2 takeable backlog entries; the hub asks you about them when it is time.']);
  await k.bus.settled();
});

const capacityEntry = (number: number, step = 'fix') => ({ repo: 'o/r', number, step, next_role: step, why: `work ${number}` });

test('a legacy ask survives a root opening and restart without launch evidence', async () => {
  const first = brain({ wakeMs: 60_000 }), { hub } = first;
  await ready(first);
  hub.push('hub.underused', 'hub', { free: 1, ask: { entries: 1 }, top: [capacityEntry(1, 'triage')] });
  hub.push('task.opened', '21', { repo: 'o/r', number: 1, role: 'triage' });
  await until(() => first.k.bus.status().seq === 2);
  expect(first.b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: 0 });
  first.stop();
  await first.k.bus.settled();
  const second = brain({ hub, dir: first.b.dir, wakeMs: 60_000 });
  await until(() => second.k.bus.status().seq === 2);
  expect(second.b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: 0 });
  await second.k.bus.wake();
  expect(second.b.got).toHaveLength(1);
  expect(second.quiet().filter((q) => q.text.includes('task.opened'))).toHaveLength(1);
  expect(second.b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: 2 });
});

test('legacy capacity rows stay; siblings, other wakes and fresh asks stay in order', async () => {
  const x = brain({ wakeMs: 60_000 }), { hub, b, k } = x;
  await ready(x);
  const ask = (...top: ReturnType<typeof capacityEntry>[]) => hub.push('hub.underused', 'hub', { free: 2, ask: { entries: top.length, again: top.length }, top });
  ask(capacityEntry(1));
  ask(capacityEntry(1), capacityEntry(2));
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'a' }, text: '@lead hello', mentions: ['lead'] });
  hub.push('task.opened', '22', { repo: 'o/r', number: 1, role: 'fix' });
  ask(capacityEntry(1));
  await until(() => k.bus.status().seq === 5);
  await k.bus.wake();
  expect(b.got).toHaveLength(1);
  const lines = b.got[0]!.text.split('\n\n');
  expect(lines).toHaveLength(4);
  expect(lines[0]).toContain("o/r#1 fix");
  expect(lines[1]).toContain("2 backlog entries");
  expect(lines[1]).toContain("o/r#2 fix");
  expect(lines[2]).toStartWith("Kinetic #3 room.message");
  expect(lines[3]).toContain("o/r#1 fix");
  expect(b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: 5 });
});

test('children, starts, ambiguous steps and incomplete or different identities do not answer asks', async () => {
  const x = brain({ wakeMs: 60_000 }), { hub, b, k } = x;
  await ready(x);
  const top = [capacityEntry(1), capacityEntry(2), capacityEntry(2), capacityEntry(3, 'review'),
    { ...capacityEntry(4), step: 'relook' }, { ...capacityEntry(5), step: 'unknown' }, { ...capacityEntry(6), next_role: null }];
  hub.push('hub.underused', 'hub', { free: 2, ask: { entries: top.length }, top });
  const d = { repo: 'o/r', number: 1, role: 'fix' };
  hub.push('task.started', '20', d);
  const controls = [{ parent: '8' }, { parent: 8 }, { repo: 'o/s' }, { role: 'triage' }, { role: null }, { number: '1' },
    { number: 2 }, { number: 3, role: 'review' }, { number: 4 }, { number: 5 }, { number: 6 }];
  controls.forEach((extra, i) => hub.push('task.opened', String(21 + i), { ...d, ...extra }));
  await until(() => k.bus.status().seq === 2 + controls.length);
  await k.bus.wake();
  expect(b.got[0]!.text).toContain('7 backlog entries have');
});

test('legacy capacity wakes and quiet ask:null do not participate in opening matches', async () => {
  const x = brain({ wakeMs: 60_000 }), { hub, b, k } = x;
  await ready(x);
  const data = { free: 1, top: [{ ...capacityEntry(1), not_autofilled: 'lead-decides' }] };
  hub.push('hub.underused', 'hub', data);
  hub.push('hub.underused', 'hub', { ...data, ask: null });
  hub.push('hub.underused', 'hub', { ...data, ask: { entries: 1 } });
  hub.push('task.opened', '40', { repo: 'o/r', number: 1, role: 'fix' });
  await until(() => k.bus.status().seq === 4);
  await k.bus.wake();
  expect(b.got).toHaveLength(1);
  expect(b.got[0]!.text).toStartWith('Kinetic #1 hub.underused: 1 free agent; the hub left 1 backlog entry to you:');
  expect(b.got[0]!.text).toContain('wait on you');
  expect(x.quiet()[0]!.text).toStartWith('Kinetic #2 hub.underused:');
});

test('filtering precedes the thirty-row display limit, without guessing a partial repeat count', async () => {
  const x = brain({ wakeMs: 60_000 }), { hub, b, k } = x;
  await ready(x);
  const top = Array.from({ length: 32 }, (_, i) => i === 0 ? exactEntry : capacityEntry(i + 1));
  hub.push('hub.underused', 'hub', { as_of: 0, free: 1, ask: { entries: 32, again: 12 }, top });
  hub.push("backlog.decided", "hub", {});
  hub.push("hub.answered", "hub", { v: 1, identity: firstStep, question: 1, answer: { kind: "skip", decided: 2 } });
  await until(() => k.bus.status().seq === 3);
  await k.bus.wake();
  const text = b.got[0]!.text;
  expect(text).toContain('31 backlog entries have no answer from you:');
  expect(text.match(/^- o\/r#/gm)).toHaveLength(30);
  expect(text).toContain('o/r#31 fix');
  expect(text).not.toContain('o/r#32 fix');
});

test('the lead answers backlog entries at once, hears which were not taken, and an older hub says what it lacks', async () => {
  const { hub, tool } = brain();
  const decide = tool('kinetic_backlog_decide');
  const decisions = [{ repo: 'octo/proj', number: 3, decision: 'defer', until: ['#9'], why: 'After #9.' }, { repo: 'octo/proj', number: 4, decision: 'defer', why: 'Later.' }, { repo: 'octo/proj', number: 5, decision: 'skip', why: 'Not ours.' }];
  const said = '- octo/proj#3: defer until #9 (fix)\n- octo/proj#4: NOT taken: defer needs until\n- octo/proj#5: skip (fix)';
  expect(await decide.run({ decisions })).toBe(said);
  expect(hub.calls.at(-1)).toMatchObject({ tool: 'backlog_decide', args: { decisions } });
  // A model may say the list as text.
  expect(await decide.run({ decisions: JSON.stringify(decisions) })).toBe(said);
  for (const bad of [{}, { decisions: [] }, { decisions: 'soon' }, { decisions: ['#3'] }]) await expect(decide.run(bad)).rejects.toThrow('decisions is a list');
  const old = fakeHub({ tokens: { [TOKEN]: 'brain' }, lacks: ['backlog_decide'] }); cleanup.push(old.stop);
  await expect(brain({ hub: old }).tool('kinetic_backlog_decide').run({ decisions })).rejects.toThrow('older than Kinetic 1.8');
});

const stays = { revision: 2, index: 1, digest: 'b'.repeat(64) };
const retired = { revision: 1, index: 2, digest: 'a'.repeat(64), superseded_by: stays };
const correction = { repo: 'octo/proj', number: 3, revision: 2, replaces: [retired], why: 'checked revision 2 replaces the old advice' };

const publishedCorrection = { ...correction, repo: 'RayforceDB/rayforce', head: 'a'.repeat(40), tree: 'b'.repeat(40) };

test('published draft_breaking sends both pins once, without retry or fallback on refusal', async () => {
  const { hub, tool } = brain();
  const correct = tool('kinetic_draft_breaking');
  const sha = { type: 'string', pattern: '^[0-9a-f]{40}$' };
  expect(correct.spec.parameters).toMatchObject({ required: ['repo', 'number', 'revision', 'why', 'replaces'], properties: { head: sha, tree: sha } });
  const args = { ...publishedCorrection, replaces: [retired, { ...retired, index: 3 }] };
  await correct.run({ ...args, full: true });
  expect(hub.calls).toEqual([{ tool: 'tools/list', args: {}, auth: 'brain' }, { tool: 'draft_breaking', args, auth: 'brain' }]);
  await expect(correct.run({ ...args, revision: 3 })).rejects.toThrow('stale draft revision');
  expect(hub.calls.slice(2).map(c => c.tool)).toEqual(['tools/list', 'draft_breaking']);
});

test('published draft_breaking rejects incomplete, malformed or conflicting pins locally', async () => {
  const { hub, tool } = brain();
  const { head, tree } = publishedCorrection;
  const reject = (changes: object) => expect(tool('kinetic_draft_breaking').run({ ...correction, ...changes })).rejects.toThrow();
  await reject({ head });
  await reject({ tree });
  for (const bad of [null, undefined, 1, 'a'.repeat(39), 'a'.repeat(41), 'A'.repeat(40), 'z'.repeat(40)]) {
    await reject({ head, tree: bad });
    await reject({ tree, head: bad });
  }
  await reject({ head, tree, text: 'extra' });
  for (const replaces of [[retired, retired], [{ ...stays, superseded_by: stays }], [{ ...retired, revision: 3 }],
    [retired, { ...retired, index: 3, superseded_by: { ...stays, digest: 'c'.repeat(64) } }]])
    await reject({ head, tree, replaces });
  expect(hub.calls).toEqual([]);
});

test('published draft_breaking requires both advertised SHAs; older hubs still support unpublished corrections', async () => {
  for (const lacks of [['head'], ['tree'], ['head', 'tree'], ['superseded_by']]) {
    const hub = fakeHub({ tokens: { [TOKEN]: 'brain' }, lacks });
    cleanup.push(hub.stop);
    const correct = brain({ hub }).tool('kinetic_draft_breaking');
    await expect(correct.run(publishedCorrection)).rejects.toThrow('1.11.31');
    expect(hub.calls.map(c => c.tool)).toEqual(['tools/list']);
    if (lacks.length === 2) {
      await correct.run(correction);
      expect(hub.calls.at(-1)).toMatchObject({ tool: 'draft_breaking', args: correction });
    }
  }
});

test('published draft_breaking refuses ambiguous or malformed live advertisements before writing', async () => {
  const { hub, tool } = brain();
  const correct = tool('kinetic_draft_breaking');
  const inputSchema = correct.spec.parameters;
  const entry = { name: 'draft_breaking', inputSchema };
  const properties = { ...(inputSchema.properties as object), tree: { type: 'string' } };
  for (const list of [{ tools: [entry, entry] }, { tools: [entry], nextCursor: 'more' },
    { tools: [{ ...entry, inputSchema: { ...inputSchema, properties } }] }]) {
    hub.answers.set('tools/list', () => list);
    await expect(correct.run(publishedCorrection)).rejects.toThrow('upgrade the hub');
  }
  expect(hub.calls.map(c => c.tool)).toEqual(['tools/list', 'tools/list', 'tools/list']);
});

test('draft_breaking sends only the pinned correction, never publishes', async () => {
  const { hub, tool } = brain();
  const correct = tool('kinetic_draft_breaking');
  expect(correct.scripted).toBeUndefined();
  expect(correct.idempotent).toBeUndefined();
  expect(JSON.parse(await correct.run({ ...correction, full: true }))).toEqual({ corrected: true, revision: 2, replaces: [retired] });
  expect(hub.calls).toEqual([{ tool: 'tools/list', args: {}, auth: 'brain' }, { tool: 'draft_breaking', args: correction, auth: 'brain' }]);
});

test('a stale draft correction is refused without retry or fallback', async () => {
  const { hub, tool } = brain();
  await expect(tool('kinetic_draft_breaking').run({ ...correction, revision: 1 })).rejects.toThrow('the hub refused: stale draft revision');
  expect(hub.calls.map(c => c.tool)).toEqual(['tools/list', 'draft_breaking']);
});

test('draft_breaking rejects malformed or extra fields before even listing tools', async () => {
  const { hub, tool } = brain();
  const reject = (changes: object) => expect(tool('kinetic_draft_breaking').run({ ...correction, ...changes })).rejects.toThrow();
  for (const bad of [{ text: '' }, { publish: true }, { full: 1 }, { repo: 'proj' }, { number: '3' }, { revision: undefined }, { revision: 0 },
    { why: ' ' }, { why: 'x'.repeat(501) }, { replaces: [] }, { replaces: Array(11).fill(retired) }, { replaces: [stays] }, { replaces: [null] }]) await reject(bad);
  for (const bad of [{ revision: '1' }, { index: 0 }, { revision: 1.5 }, { index: 2 ** 53 }, { digest: 'A'.repeat(64) }, { digest: 'abc' }, { text: 'extra' }]) {
    await reject({ replaces: [{ ...retired, ...bad }] });
    await reject({ replaces: [{ ...retired, superseded_by: { ...stays, ...bad } }] });
  }
  expect(hub.calls).toEqual([]);
});

test('no write probe on hubs without draft_breaking or with only its published-branch form', async () => {
  for (const missing of ['draft_breaking', 'correction', 'superseded_by']) {
    const hub = fakeHub({ tokens: { [TOKEN]: 'brain' }, lacks: [missing] });
    cleanup.push(hub.stop);
    await expect(brain({ hub }).tool('kinetic_draft_breaking').run(correction)).rejects.toThrow('upgrade the hub');
    expect(hub.calls.map(c => c.tool)).toEqual(['tools/list']);
  }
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
  const status = tool('kinetic_draft_status').spec;
  expect(status.description).toContain('Triage alone creates no draft');
  expect((status.parameters as any).properties.number.description).toContain('issue number, not the PR number');
  expect(JSON.parse(await tool('kinetic_draft_status').run({ full: true, repo: 'octo/proj', number: '3' }))).toMatchObject({ ready: true, rounds: { left: 1 } });
  expect(hub.calls.at(-1)).toEqual({ tool: 'draft_status', args: { repo: 'octo/proj', number: 3 }, auth: 'brain' });
  await expect(tool('kinetic_draft_status').run({ repo: 'octo/proj', number: 4 })).rejects.toThrow('the hub refused: octo/proj#4 has no draft');
  await expect(tool('kinetic_draft_publish').run({ repo: 'octo/proj', number: 3 })).rejects.toThrow('missing argument: why');
  expect(JSON.parse(await tool('kinetic_draft_publish').run({ full: true, repo: 'octo/proj', number: 3, why: 'review approved revision 2 with RAN lines' }))).toMatchObject({ published: true, pull_url: 'https://github.com/octo/proj/pull/40' });
  expect(hub.calls.at(-1)).toEqual({ tool: 'draft_publish', args: { repo: 'octo/proj', number: 3, why: 'review approved revision 2 with RAN lines' }, auth: 'brain' });
  // A consolidation names the Kinetic pull requests it replaces: they reach the hub as numbers.
  await tool('kinetic_draft_publish').run({ full: true, repo: 'octo/proj', number: 3, why: 'consolidation reviewed', supersedes: [2953, 2864] });
  expect(hub.calls.at(-1)).toEqual({ tool: 'draft_publish', args: { repo: 'octo/proj', number: 3, why: 'consolidation reviewed', supersedes: [2953, 2864] }, auth: 'brain' });
  // Asking: in the item's room from repo and number; not answered yet, and said so.
  const asked = await tool('kinetic_ask').run({ full: true, who: '@alice', text: 'Keep the old flag?', options: ['keep', 'drop'], repo: 'Octo/Proj', number: 3 });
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

test('scope correction checks the raw pair before contacting the hub and forwards it intact', async () => {
  const { hub, tool } = brain();
  const t = tool('kinetic_scope_correct');
  expect(t.spec.parameters).toMatchObject({ required: ['task', 'pull_url', 'scope', 'why'],
    properties: { head: { type: 'string' }, review: { type: 'string' } } });
  const base = { task: '542', pull_url: 'https://github.com/octo/proj/pull/2905', scope: 'part', why: 'Review confirmed partial work.' };
  const head = 'ab'.repeat(20), review = '2140';
  const proposal = { ...base, head, review };
  for (const fields of [{ head }, { review }, { head: null, review: null }, { head: undefined, review: undefined }])
    await expect(t.run({ ...base, ...fields })).rejects.toThrow();
  for (const scope of ['tests', 'docs', 'docs-tests']) await expect(t.run({ ...proposal, scope })).rejects.toThrow('part');
  for (const bad of [null, 1, head.toUpperCase(), head.slice(1), head + '0', 'z'.repeat(40)])
    await expect(t.run({ ...proposal, head: bad })).rejects.toThrow('head');
  for (const bad of [null, 2140, '', '0', '-1', '01', '1.2', ' 1', '1'.repeat(16)])
    await expect(t.run({ ...proposal, review: bad })).rejects.toThrow('review');
  const calls = () => hub.calls.filter(c => ['tools/list', 'task_scope_correct'].includes(c.tool));
  expect(calls()).toEqual([]);
  expect(await t.run({ ...proposal, full: true })).toContain('proposed');
  expect(calls().map(c => c.tool)).toEqual(['tools/list', 'task_scope_correct']);
  expect(calls()[1]?.args).toEqual(proposal);
});

test('an older scope tool can still take ordinary proposals but never receives a downgraded pair', async () => {
  for (const missing of ['head', 'review', 'task_scope_correct']) {
    const hub = fakeHub({ tokens: { [TOKEN]: 'brain' }, lacks: [missing] });
    cleanup.push(hub.stop);
    const t = brain({ hub }).tool('kinetic_scope_correct');
    const base = { task: '542', pull_url: 'https://github.com/octo/proj/pull/2905', scope: 'part', why: 'Verified partial work.' };
    await expect(t.run({ ...base, head: 'a'.repeat(40), review: '2140' })).rejects.toThrow('upgrade');
    expect(lastCall(hub, 'task_scope_correct')).toBeUndefined();
    if (missing === 'task_scope_correct') continue;
    expect(await t.run(base)).toContain('proposed: true');
    expect(lastCall(hub, 'task_scope_correct')?.args).toEqual(base);
  }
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
  const again = await tool('kinetic_give').run({ full: true, repo: 'octo/proj', number: 3, role: 'review', why: 'revision 2' });
  expect(again).toStartWith('Nothing opened: a result of this role already stands for the current revision (task 8, verdict approve). Read it (kinetic_task 8)');
  expect(JSON.parse(again.slice(again.indexOf('\n') + 1))).toMatchObject({ already: { task: '8' } });
  // Opened, touching other live work.
  hub.answers.set('item_give', (a) => ({ repo: a.repo, number: a.number, task: '12', overlaps: { paths: ['src/a.c'], source: 'triage', with: [{ number: 5, task: '10' }, { number: 6 }] } }));
  expect(await tool('kinetic_give').run({ repo: 'octo/proj', number: 4, role: 'fix', why: 'triage done' })).toStartWith('Opened, but its paths touch other live work in the project: #5 (task 10), #6. Merge the items or order them');
  // A plain answer stays plain JSON.
  hub.answers.delete('item_give');
  expect(JSON.parse(await tool('kinetic_give').run({ full: true, repo: 'octo/proj', number: 9, role: 'review', why: 'opened by @bob' }))).toMatchObject({ repo: 'octo/proj', number: 9 });
  // A role the lead defines is a proposal the operators decide.
  hub.answers.set('role_define', () => ({ proposed: true, request: 41, room: '#operators' }));
  const proposed = await tool('kinetic_role_define').run({ name: 'fuzz', prompt: 'Fuzz the parser.', project: 'octo/proj', why: 'parser crashes recur' });
  expect(lastCall(hub, 'role_define')).toEqual({ tool: 'role_define', args: { name: 'fuzz', prompt: 'Fuzz the parser.', project: 'octo/proj', why: 'parser crashes recur' }, auth: 'brain' });
  expect(proposed).toStartWith('Proposed, not defined: the operators decide it (request 41 in #operators). The role exists once one approves');
  // Outcomes first, activity last.
  const m = JSON.parse(await tool('kinetic_metrics').run({ full: true }));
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
  expect(JSON.parse(await tool('kinetic_metrics').run({ full: true }))).toMatchObject({ merged_to_default: { count: 3 } });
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
  await until(() => b.got.length === 1);
  b.got.splice(0, 1, ...b.got[0]!.text.split('\n\n').map((text: string) => ({ ...b.got[0], text })));
  expect(texts(b)).toHaveLength(3);
  expect(texts(b)[0]).toStartWith('Kinetic #1 room.message: @alice writes to you (no agent or person is there to answer) in #lobby');
  expect(texts(b)[1]).toStartWith('Kinetic #2 room.message: @bob mentions @lead in #octo/proj');
  expect(texts(b)[2]).toStartWith('Kinetic #3 room.message: @carol\'s agent on task 7 (@agent:7) mentions @lead in #octo/proj');
  expect(quiet().map((q) => [q.about, q.text.split(',')[0]])).toEqual([
    ['https://hub.test/log/t/7', 'Kinetic #6 room.message: the hub in #octo/proj/3 (https://hub.test/r/octo/proj/3)'],
    ['https://hub.test/log/r/octo/proj/4', 'Kinetic #7 room.message: @dave in #octo/proj/4 (https://hub.test/r/octo/proj/4)'],
  ]);
  // A comment on GitHub that calls @lead on an item no task works on wakes it.
  const read = reader({ origin: HUB, self: () => 'brain', posted: new Set(), requests: new Set(), task: async () => null });
  const said = await read({ seq: 9, ts: Date.now(), type: 'item.commented', subject: 'o/r#5', data: { repo: 'o/r', number: 5, kind: 'issue', title: 't', author: 'eve', excerpt: 'ping @lead', created_at: 0 } });
  expect(said).toMatchObject({ wake: true });
  expect(said?.about).toBeUndefined();
  expect(said?.digest).toBeUndefined();
});

test('a draft out of rounds wakes the lead; ready, published and closed are set down quietly', async () => {
  const x = brain({ watched: ['https://hub.test/projects', 'https://hub.test/tasks', 'https://hub.test/r/octo/proj/3'] }), { hub, b, k, quiet } = x;
  await ready(x);
  hub.push('draft.revised', 'octo/proj#3', { repo: 'octo/proj', number: 3, draft: 1, revision: 2, task: 9 });
  hub.push('draft.ready', 'octo/proj#3', { repo: 'octo/proj', number: 3, draft: 1, revision: 2, autopublish: true, verdicts: [{ role: 'review', task: '10', state: 'done', verdict: 'approve', by: 'alice', current: true }] });
  hub.push('draft.asked', 'octo/proj#5', { repo: 'octo/proj', number: 5, draft: 2, question: 40, room: '#octo/proj/5' });
  hub.push('draft.published', 'octo/proj#3', { repo: 'octo/proj', number: 3, draft: 1, revision: 2, url: 'https://github.com/octo/proj/pull/40', kind: 'pull_request' });
  hub.push('draft.closed', 'octo/proj#5', { repo: 'octo/proj', number: 5, draft: 2, why: 'issue closed' });
  hub.push('draft.granted', 'octo/proj#5', { repo: 'octo/proj', number: 5, draft: 2, granted: 1, by: 'bob' });
  await until(() => k.bus.status().seq === 6);
  await k.bus.settled();
  await until(() => b.got.length === 1);
  expect(texts(b)).toEqual([
    'Kinetic #3 draft.asked: the draft for octo/proj#5 spent its writer rounds; a person decides now (question 40 in #octo/proj/5, to its maintainers and the operators). Give no more writers to it; publish what is approved (kinetic_draft_status) or wait for their answer.',
  ]);
  expect(quiet().map((q) => [q.about, q.text.split(':')[0]])).toEqual([
    ['https://hub.test/log/r/octo/proj/3', 'Kinetic #2 draft.ready'],
    ['https://hub.test/log/r/octo/proj/3', 'Kinetic #4 draft.published'],
    ['https://hub.test/log/r/octo/proj/5', 'Kinetic #5 draft.closed'],
  ]);
  expect(quiet()[0]!.text).toBe('Kinetic #2 draft.ready: the draft for octo/proj#3 revision 2 is ready (review approve (task 10)). The hub publishes it.');
  // Nothing polls the draft: the kit read no draft_status on its own.
  expect(hub.calls.some((c) => c.tool === 'draft_status')).toBe(false);
});

test('a ready draft wakes the lead when the hub does not publish it itself (before autopublish)', async () => {
  const x = brain(), { hub, b, k } = x;
  await ready(x);
  hub.push('draft.ready', 'octo/proj#3', { repo: 'octo/proj', number: 3, draft: 1, revision: 2, verdicts: [{ role: 'review', task: '10', state: 'done', verdict: 'approve', by: 'alice', current: true }] });
  await until(() => k.bus.status().seq === 1);
  await k.bus.settled();
  await until(() => b.got.length === 1);
  expect(texts(b)[0]).toContain('Kinetic #1 draft.ready: the draft for octo/proj#3 revision 2 is ready (review approve (task 10)). Publish it with kinetic_draft_publish');
});

test('Kinetic 1.5: instructions carry context and scope, the hub\'s notes on them are said first, and a give is told by its task, no label', async () => {
  const x = brain(), { hub, tool } = x;
  withItems(hub);
  hub.roles.push({ name: 'fix', prompt: 'Fix it.', version: 1 });
  await ready(x);
  // Context and scope go to the hub as given; the answer names the task, opened inside Kinetic.
  const context = [{ task: '1917', note: 'the design it follows' }, { item: 'octo/proj#3' }, { message: 40 }];
  const plain = await tool('kinetic_give').run({ full: true, repo: 'octo/proj', number: 4, role: 'fix', why: 'triage done', scope: 'partial', context,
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
  const noted = await tool('kinetic_give').run({ full: true, repo: 'octo/proj', number: 4, role: 'fix', why: 'triage done', instructions: 'Follow design 1884.\nSCOPE: partial' });
  expect(noted).toStartWith('Taken, with notes on the instructions (an agent will find them hard to use; fix them with kinetic_instruct):\n- The instructions refer to "design 1884"');
  expect(noted).toContain('- The instructions contain SCOPE:');
  expect(JSON.parse(noted.slice(noted.indexOf('\n{') + 1)).notes).toHaveLength(2);
  // kinetic_instruct takes context too, and says its notes.
  const told = await tool('kinetic_instruct').run({ task: '7', instructions: 'Keep task 1917 as it is.', context: [{ item: 'octo/proj#4', note: 'the same crash' }] });
  expect(lastCall(hub, 'task_instruct')?.args).toEqual({ task: '7', instructions: 'Keep task 1917 as it is.', context: [{ item: 'octo/proj#4', note: 'the same crash' }] });
  expect(told).toStartWith('Taken, with notes on the instructions');
  expect(told).toContain('"task 1917"');
  expect(JSON.parse(await tool('kinetic_instruct').run({ full: true, task: '7', context: [] }))).toEqual({ task: '7', context: [], delivered: true });
  expect(lastCall(hub, 'task_instruct')?.args).toEqual({ task: '7', context: [] });
  // A hub before 1.5 labels the item and names no task: said so, with what did not reach it.
  hub.answers.set('item_give', (a) => ({ repo: a.repo, number: a.number, role: a.role, label: `kinetic:${a.role}` }));
  const older = await tool('kinetic_give').run({ repo: 'octo/proj', number: 9, role: 'review', why: 'opened by @bob', context: [{ task: '7' }] });
  expect(older).toStartWith('Given with the label kinetic:review, but the hub did not name a task: one before Kinetic 1.5 opens it from the label (kinetic_tasks {repo} shows it), and context did not reach it: say it in the instructions.');
  // An older withdraw answer stays plain JSON.
  hub.answers.set('item_withdraw', (a) => ({ repo: a.repo, number: a.number, removed: ['kinetic:review'] }));
  expect(JSON.parse(await tool('kinetic_withdraw').run({ full: true, repo: 'octo/proj', number: 9 }))).toEqual({ repo: 'octo/proj', number: 9, removed: ['kinetic:review'] });
  // No tool says a label asks for work.
  for (const t of x.k.tools) expect(t.spec.description).not.toMatch(/label(s)? (it )?kinetic:ROLE|kinetic labels go/);
  expect(tool('kinetic_give').spec.description).toContain('nothing is written on GitHub (no label)');
  expect(tool('kinetic_labels').spec.description).toContain('Labels ask agents for nothing');
  const said = readFileSync(join(import.meta.dir, 'prompt.md'), 'utf8');
  for (const words of ['Goal, Must not change, Done when', '`context`', '`scope` as a field', '`notes`']) expect(said).toContain(words);
});

test('Kinetic 1.6 and 1.5.2: the backlog, holds and draft rounds, in brief, and what a held merge needs', async () => {
  const x = brain(), { hub, tool } = x;
  withItems(hub);
  hub.items.get('octo/proj')!.push({ number: 12, kind: 'pr', title: 'Fix the crash', state: 'open', labels: [], author: 'kinetic-hub[bot]' });
  await ready(x);
  // The backlog: ten at most by default, one line an entry, what was left out counted.
  const backlog = await tool('kinetic_backlog').run({});
  expect(lastCall(hub, 'backlog')?.args).toEqual({ limit: 10 });
  expect(backlog).toBe('backlog: 3 entries, 3 takeable by 2 free slots; left out: in_flight 4, held 1\n'
    + '- octo/proj#9 triage -> review (a person waits), waited 2h: @bob\'s pull request, no Kinetic task yet; assign atlas\n'
    + '- octo/proj#4 fix -> fix, waited 10m: triage (task 6) finished with PATHS docs/, 1 ACCEPT; no writer since overlaps #3; takers atlas\n'
    + '- octo/proj#3 round -> fix, waited 1m: checks fail at Kinetic\'s head of #40 [round from checks]; assign borealis');
  await tool('kinetic_backlog').run({ repo: 'octo/proj', limit: '2' });
  expect(lastCall(hub, 'backlog')?.args).toEqual({ repo: 'octo/proj', limit: 2 });
  expect(JSON.parse(await tool('kinetic_backlog').run({ full: true })).entries).toHaveLength(3);
  expect(lastCall(hub, 'backlog')?.args).toEqual({});
  // A round on the draft's pull request.
  expect(await tool('kinetic_draft_round').run({ repo: 'octo/proj', number: 3, from: 'checks', why: 'checks fail at Kinetic\'s head of #40' })).toContain('pull: 40');
  expect(lastCall(hub, 'draft_round')?.args).toEqual({ repo: 'octo/proj', number: 3, from: 'checks', why: 'checks fail at Kinetic\'s head of #40' });
  await expect(tool('kinetic_draft_round').run({ repo: 'octo/proj', number: 3, from: 'checks' })).rejects.toThrow('missing argument: why');
  // Hold: on the hub, never on GitHub; pr_status shows it; a merge is refused with what to do; release.
  expect(await tool('kinetic_hold').run({ repo: 'octo/proj', number: 12, why: 'the review reproduced a deadlock in #12' })).toContain('why: the review reproduced a deadlock in #12');
  expect(lastCall(hub, 'pr_hold')?.args).toEqual({ repo: 'octo/proj', number: 12, why: 'the review reproduced a deadlock in #12' });
  expect(hub.calls.some((c) => c.tool === 'item_comment')).toBe(false);
  const status = await tool('kinetic_pr_status').run({ repo: 'octo/proj', number: 12 });
  expect(status).toContain('not ready\nheld: by brain (lead): the review reproduced a deadlock in #12\nblockers:\n- held: held by brain (lead)');
  await expect(tool('kinetic_merge').run({ repo: 'octo/proj', number: 12 })).rejects.toThrow('It is held on the hub by brain (lead) until this is settled: the review reproduced a deadlock in #12. Settle it first (a fix round, an answer from the person), then kinetic_release {repo: "octo/proj", number: 12} and merge.');
  expect(await tool('kinetic_release').run({ repo: 'octo/proj', number: 12 })).toContain('released:');
  expect(lastCall(hub, 'pr_release')?.args).toEqual({ repo: 'octo/proj', number: 12 });
  await expect(tool('kinetic_release').run({ repo: 'octo/proj', number: 12 })).rejects.toThrow('is not held');
  // A legacy pull request confirmed partial: proposed to the operators, who approve it.
  const scope = { task: '542', pull_url: 'https://github.com/octo/proj/pull/2905', scope: 'part', why: 'Verification 2140 reproduced what it leaves.' };
  expect(await tool('kinetic_scope_correct').run(scope)).toContain('proposed: true');
  expect(lastCall(hub, 'task_scope_correct')?.args).toEqual(scope);
  // Someone else's hold: the lead is told to ask them.
  hub.holds.set('octo/proj#12', { by: 'alice', by_kind: 'maintainer', why: 'wait for the release', at: 1 });
  await expect(tool('kinetic_merge').run({ repo: 'octo/proj', number: 12 })).rejects.toThrow('ask whoever held it to release it (kinetic_ask {who: "maintainers"})');
  // A comment is for answering people; holding is kinetic_hold.
  expect(tool('kinetic_comment').spec.description).toContain('only to answer people there');
  expect(tool('kinetic_comment').spec.description).toContain('Never to hold a merge');
  for (const name of ['kinetic_backlog']) expect(tool(name)).toMatchObject({ idempotent: true, scripted: true });
  for (const name of ['kinetic_hold', 'kinetic_release', 'kinetic_draft_round']) expect(tool(name).scripted).toBeUndefined();
});

test('pr_status in brief: findings unresolved with their tasks, and what people said since the head', async () => {
  const x = brain(), { hub, tool } = x;
  await ready(x);
  const sha = 'abcdef01'.repeat(5);
  hub.prs.set('octo/proj#12', { repo: 'octo/proj', number: 12, title: 'Fix the deadlock', state: 'open', draft: false, kinetic: true, result_of: { task: '7' }, head: { sha, ref: 'kinetic/task-7' },
    url: 'https://github.com/octo/proj/pull/12', held: null, ready_to_merge: false, checks: { state: 'success', failing: [], pending: [] }, reviews: { state: 'commented', reviews: [{ author: 'erin', state: 'COMMENTED', current: true }] },
    roles: [{ role: 'review', task: '8', verdict: 'changes', current: false, stale: true }], running: [], missing_roles: [], depends_on: [], linked_issues: [3],
    blockers: [{ kind: 'findings-unresolved', detail: 'review asked for changes at an earlier head', tasks: ['8'] }],
    attention: [{ kind: 'comment', author: 'erin', at: 1, url: 'u', text: `Does this still deadlock under load? ${'x'.repeat(900)}` }] });
  const said = await tool('kinetic_pr_status').run({ repo: 'octo/proj', number: 12 });
  expect(said).toBe(`octo/proj#12 "Fix the deadlock" open, head abcdef01abcd, opened by Kinetic (the result of task 7): not ready\n`
    + 'blockers:\n- findings-unresolved: review asked for changes at an earlier head (tasks 8)\n'
    + `attention (people since the head):\n- @erin comment: Does this still deadlock under load? ${'x'.repeat(203)} [...]\n`
    + 'roles: review changes (task 8, stale)\nchecks: success\nreviews: commented (@erin COMMENTED)\ncloses: #3\nhttps://github.com/octo/proj/pull/12');
});

test('on a hub before 1.6 or 1.5.2 the new tools say plainly that it lacks them, and what serves instead', async () => {
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' }, lacks: ['backlog', 'pr_hold', 'pr_release', 'draft_round'] });
  cleanup.push(hub.stop);
  const x = brain({ hub }), { tool } = x;
  withItems(hub);
  await ready(x);
  await expect(tool('kinetic_backlog').run({})).rejects.toThrow('this hub has no backlog: it is older than Kinetic 1.6, which brought the real backlog and auto-fill. kinetic_capacity and kinetic_items {live: false} show what waits.');
  await expect(tool('kinetic_hold').run({ repo: 'octo/proj', number: 9, why: 'x' })).rejects.toThrow('this hub has no pr_hold: it is older than Kinetic 1.5.2, which brought holding a merge on the hub. Say in the pull request\'s room why it must wait, and do not merge it.');
  await expect(tool('kinetic_release').run({ repo: 'octo/proj', number: 9 })).rejects.toThrow('older than Kinetic 1.5.2');
  await expect(tool('kinetic_draft_round').run({ repo: 'octo/proj', number: 3, from: 'review', why: 'x' })).rejects.toThrow('this hub has no draft_round: it is older than Kinetic 1.3');
  // A refusal that is not about a missing tool stays the hub's.
  await expect(tool('kinetic_merge').run({ repo: 'octo/proj', number: 4 })).rejects.toThrow('is an issue, not a pull request');
});

test('every tool answers in brief by default, under 2000 characters on a busy hub, and whole with full', async () => {
  const x = brain(), { hub, tool } = x;
  await ready(x);
  const long = (n: number) => `${'Something long and detailed was said here. '.repeat(n)}`;
  hub.projects.push({ repo: 'octo/proj', open: 80, done: 300, assigned: 6 });
  hub.items.set('octo/proj', Array.from({ length: 80 }, (_, i) => ({ number: i + 1, kind: i % 3 ? 'issue' : 'pr', title: `Item ${i + 1}: ${long(2)}`, state: 'open', labels: ['bug', 'help wanted'], author: 'alice', body: long(40),
    tasks: [{ id: 100 + i, role: 'triage', state: 'done' }] })));
  for (let i = 0; i < 60; i++) hub.tasks.set(String(200 + i), { id: 200 + i, repo: 'octo/proj', kind: 'issue', number: i + 1, role: 'fix', title: `Item ${i + 1}: ${long(2)}`, state: 'done', priority: 0, failures: 0, tokens: 123456, cost: 1.5, attempts: [{ n: 1, outcome: 'done', login: 'alice' }],
    instructions: long(10), journal: Array.from({ length: 40 }, () => ({ type: 'assistant', text: long(5) })) });
  hub.answers.set('tasks_list', (a) => [...hub.tasks.values()].slice(0, typeof a.limit === 'number' ? a.limit : 500));
  const room = '#octo/proj/1';
  for (let i = 0; i < 40; i++) hub.push('room.message', room, { from: { kind: 'person', login: 'bob' }, kind: 'message', text: long(8), mentions: [] });
  hub.answers.set('room_read', () => hub.events.filter((e) => e.subject === room).map((e) => ({ seq: e.seq, ...e.data })));
  Object.assign(hub.capacity, { free: 4, running: 6, queue: { open: 12, takeable: 3, by_project: Object.fromEntries(Array.from({ length: 30 }, (_, i) => [`octo/p${i}`, { open: i, takeable: 1 }])), notes: [long(3)] },
    by_agent: { claude: { ready_on: 3, free: 4, models: ['a', 'b'] } }, nodes: Array.from({ length: 20 }, (_, i) => ({ pin: `p${i}`, name: `node${i}`, free: 1, tools: { python3: '3.13', gcc: '14' } })) });
  hub.nodes.push(...Array.from({ length: 20 }, (_, i) => ({ pin: `p${i}`, name: `node${i}`, online: true, projects: ['octo/proj'], tools: { python3: '3.13', gcc: '14', rustc: '1.80' }, usage: { today: { tokens: 1e6 } }, tasks: [{ id: 1, model: 'm' }] })));
  hub.prs.set('octo/proj#12', { ...prStatusLike(), attention: Array.from({ length: 9 }, () => ({ kind: 'comment', author: 'erin', text: long(30) })), roles: Array.from({ length: 12 }, (_, i) => ({ role: `audit-${i}`, task: String(i), verdict: 'approve', current: true })) });
  const sizes: Record<string, [number, number]> = {};
  const both = async (name: string, args: Record<string, unknown> = {}) => {
    const short = await tool(name).run(args), whole = await tool(name).run({ ...args, full: true });
    sizes[name] = [short.length, whole.length];
    return short;
  };
  await both('kinetic_tasks');
  await both('kinetic_task', { id: '201' });
  await both('kinetic_items', { repo: 'octo/proj' });
  await both('kinetic_item', { repo: 'octo/proj', number: 2 });
  await both('kinetic_room_read', { room });
  await both('kinetic_events', { since: 0 });
  await both('kinetic_capacity');
  await both('kinetic_nodes');
  await both('kinetic_metrics');
  await both('kinetic_pr_status', { repo: 'octo/proj', number: 12 });
  await both('kinetic_prs_status');
  await both('kinetic_backlog');
  for (const [name, [short]] of Object.entries(sizes)) expect([name, short <= 2000]).toEqual([name, true]);
  // What the brief leaves out is a call away, and the brief says so where it cut.
  expect(sizes.kinetic_tasks![1]).toBeGreaterThan(sizes.kinetic_tasks![0]);
  expect(await tool('kinetic_items').run({ repo: 'octo/proj' })).toContain('(+70 more; full: true gives all)');
  expect(await tool('kinetic_room_read').run({ room })).toStartWith('the newest 8 of 40 messages:');
  expect(sizes.kinetic_events![1]).toBeGreaterThan(10_000);
  const total = Object.values(sizes).reduce((a, [s, w]) => [a[0]! + s, a[1]! + w], [0, 0]);
  expect(total[0]! * 5).toBeLessThan(total[1]!);
});

function prStatusLike(): Record<string, unknown> {
  const sha = 'abcdef01'.repeat(5);
  return { repo: 'octo/proj', number: 12, title: 'Fix the crash', state: 'open', draft: false, kinetic: true, head: { sha }, url: 'https://github.com/octo/proj/pull/12', ready_to_merge: false, held: null,
    checks: { state: 'failure', failing: ['test (ubuntu)', 'test (macos)'], pending: [] }, reviews: { state: 'none', reviews: [] }, running: [], missing_roles: ['audit'], depends_on: [], linked_issues: [3],
    blockers: [{ kind: 'checks-failing', detail: 'test (ubuntu), test (macos)' }, { kind: 'missing-role', detail: 'audit' }] };
}

test('node tools hold and resume, inspect resources and apply only the exact plan for this pin', async () => {
  const { hub, tool } = brain();
  const pin = 'ab12'.repeat(16), other = '0'.repeat(64);
  hub.nodes.push({ pin, resources: { free: 123 } }, { pin: other });
  const hold = tool('kinetic_node_hold'), resources = tool('kinetic_node_resources'), cleanup = tool('kinetic_node_cleanup');
  expect(resources).toMatchObject({ scripted: true, idempotent: true });
  for (const t of [hold, cleanup]) expect([t.scripted, t.idempotent]).toEqual([undefined, undefined]);
  for (const state of [true, false]) {
    expect(JSON.parse(await hold.run({ pin, hold: state, full: true }))).toEqual({ pin, hold: state });
    expect(hub.calls.at(-1)).toEqual({ tool: 'node_hold', args: { pin, hold: state }, auth: 'brain' });
  }
  expect(JSON.parse(await resources.run({ pin, full: true }))).toEqual({ pin, resources: { free: 123 } });
  expect(hub.calls.at(-1)).toMatchObject({ tool: 'node_resources', args: { pin } });
  // In brief too, the plan's id and the pin are whole: an id cut short would apply nothing.
  const brief = await cleanup.run({ pin });
  expect(brief).toMatch(/Plan:\d+\/X\+y=/);
  expect(await tool('kinetic_nodes').run({})).toContain(pin);
  const { preview, applied } = JSON.parse(await cleanup.run({ pin, full: true }));
  expect(applied).toBe(false);
  expect(hub.calls.at(-1)).toEqual({ tool: 'node_cleanup', args: { pin }, auth: 'brain' });
  for (const args of [{ pin: other, preview }, { pin, preview: ` ${preview}` }, { pin, preview: preview.toLowerCase() }]) {
    await expect(cleanup.run(args)).rejects.toThrow('Invalid cleanup preview');
  }
  expect(JSON.parse(await cleanup.run({ pin, preview, full: true }))).toEqual({ applied: true });
  expect(hub.calls.at(-1)).toEqual({ tool: 'node_cleanup', args: { pin, preview }, auth: 'brain' });
  await expect(cleanup.run({ pin, preview })).rejects.toThrow('Invalid cleanup preview');
});

test('node tools reject invalid arguments before calling the hub', async () => {
  const { hub, tool } = brain();
  const pin = 'ab'.repeat(32);
  for (const name of ['hold', 'resources', 'cleanup']) {
    const t = tool(`kinetic_node_${name}`);
    expect(t.spec.parameters).toMatchObject({ additionalProperties: false, required: name === 'hold' ? ['pin', 'hold'] : ['pin'],
      properties: { pin: { type: 'string', pattern: '^[0-9a-f]{64}$' } } });
    const fields = name === 'hold' ? { hold: true } : {};
    for (const bad of [null, 1, pin.toUpperCase(), pin.slice(1), pin + '0', pin + '\n', 'g'.repeat(64)]) {
      await expect(t.run({ ...fields, pin: bad })).rejects.toThrow('pin');
    }
    for (const args of [null, [], fields, { ...fields, pin, apply: true }]) await expect(t.run(args)).rejects.toThrow();
  }
  await expect(tool('kinetic_node_hold').run({ pin })).rejects.toThrow('hold');
  for (const hold of [0, 1, 'false', null, undefined]) await expect(tool('kinetic_node_hold').run({ pin, hold })).rejects.toThrow('hold');
  for (const preview of ['', ' \t', false, 1, {}, null, undefined]) await expect(tool('kinetic_node_cleanup').run({ pin, preview })).rejects.toThrow('preview');
  expect(hub.calls.filter((c) => c.tool.startsWith('node_'))).toEqual([]);
});

test('a lost node reply never triggers a retry or fallback', async () => {
  const { b } = brain();
  const pin = 'a'.repeat(64);
  let calls = 0;
  const k = kinetic({ core: b.core, fetch: (async () => { calls++; throw new Error('reply lost'); }) as unknown as typeof fetch });
  for (const t of k.tools.filter((t) => t.spec.name.startsWith('kinetic_node_'))) {
    const args = t.spec.name.endsWith('hold') ? { pin, hold: false } : t.spec.name.endsWith('cleanup') ? { pin, preview: 'Plan:A' } : { pin };
    await expect(t.run(args)).rejects.toThrow('reply lost');
  }
  expect(calls).toBe(3);
});

test('hub update is a manual request; status only reads the current state', async () => {
  const { hub, tool } = brain();
  const status = tool('kinetic_hub_update_status'), update = tool('kinetic_hub_update');
  expect(status).toMatchObject({ scripted: true, idempotent: true });
  expect([update.scripted, update.idempotent]).toEqual([undefined, undefined]);
  for (const t of [status, update]) {
    expect(Object.keys(t.spec.parameters.properties as object)).toEqual(['full']);
    for (const args of [null, [], 'now', { target: '1.1' }, { automatic: true }]) await expect(t.run(args)).rejects.toThrow('no arguments');
  }
  expect(JSON.parse(await status.run({ full: true }))).toEqual({ running: null, automatic: false, phase: 'idle', target: null, detail: '', at: 100 });
  const requested = { running: '1.0', automatic: false, phase: 'updating', target: '1.1', detail: 'Requested', at: 200 };
  expect(JSON.parse(await update.run({ full: true }))).toEqual(requested);
  expect(JSON.parse(await status.run({ full: true }))).toEqual(requested);
  expect(hub.calls).toEqual(['hub_update_status', 'hub_update', 'hub_update_status'].map((tool) => ({ tool, args: {}, auth: 'brain' })));
});

test('a lost or malformed hub update reply never triggers a retry or fallback', async () => {
  const { b } = brain();
  for (const lost of [true, false]) {
    let calls = 0;
    const k = kinetic({ core: b.core, fetch: (async () => {
      calls++;
      if (lost) throw new Error('reply lost');
      return Response.json({ result: { content: [{ type: 'text', text: '{}' }] } });
    }) as unknown as typeof fetch });
    const update = k.tools.find((t) => t.spec.name === 'kinetic_hub_update')!;
    await expect(update.run({})).rejects.toThrow('Do not ask again: kinetic_hub_update_status says how it went');
    expect(calls).toBe(1);
  }
});

test('a hub update the hub refuses is told as refused, not as lost, and an older hub says what it lacks', async () => {
  const { b } = brain();
  const answered = (result: Record<string, unknown>) => kinetic({ core: b.core, fetch: (async () => Response.json({ result })) as unknown as typeof fetch }).tools;
  const refused = answered({ isError: true, content: [{ type: 'text', text: 'Not available' }] });
  const before = answered({ isError: true, content: [{ type: 'text', text: 'Unknown tool' }] });
  const run = (tools: typeof refused, name: string, args: Record<string, unknown>) => tools.find((t) => t.spec.name === name)!.run(args);
  await expect(run(refused, 'kinetic_hub_update', {})).rejects.toThrow('the hub refused: Not available');
  await expect(run(before, 'kinetic_hub_update', {})).rejects.toThrow('older than Kinetic 1.1');
  await expect(run(before, 'kinetic_node_hold', { pin: 'a'.repeat(64), hold: true })).rejects.toThrow('older than Kinetic 1.1');
});

test('a question to people that is the lead\'s first wakes it with both ways out, and the rounds question wakes it once (Kinetic 1.9)', async () => {
  const x = brain(), { hub, b, k, tool } = x;
  await ready(x);
  hub.push('room.message', '#octo/proj/5', { from: { kind: 'agent', login: 'carol', task: 7 }, kind: 'question', text: 'Is depth 10 acceptable?', mentions: ['maintainers'], for: 'brain', lead_until: Date.UTC(2026, 11, 17, 20, 30), options: [{ label: 'yes' }, { label: 'no' }], task: 7 });
  hub.push('room.message', '#octo/proj/5', { from: { kind: 'brain', name: 'hub' }, kind: 'question', text: 'Out of rounds.', mentions: ['operators', 'maintainers'], for: 'brain', lead_until: Date.UTC(2026, 11, 17, 20, 30) });
  hub.push('draft.asked', 'octo/proj#5', { repo: 'octo/proj', number: 5, draft: 2, question: 2, room: '#octo/proj/5', lead: true });
  await until(() => k.bus.status().seq === 3);
  await k.bus.settled();
  await until(() => texts(b).join('').includes('asks @operators'));
  const all = texts(b).join('\n\n');
  expect(all).toContain('asks @maintainers in #octo/proj/5');
  expect(all).toContain('Options: "yes", "no". Answer what is decided');
  expect(all).toContain('passes: 1}');
  expect(all).toContain('as it is at 20:30 UTC.');
  expect(all).toContain('asks @operators and @maintainers in #octo/proj/5');
  expect(all).not.toContain('draft.asked');
  await tool('kinetic_ask').run({ who: 'maintainers', text: 'Depth 10: I recommend yes.', room: '#octo/proj/5', passes: 1 });
  expect(hub.calls.at(-1)).toMatchObject({ tool: 'ask', args: { passes: 1, who: 'maintainers', room: '#octo/proj/5' } });
  await tool('kinetic_post').run({ room: '#octo/proj/5', text: 'As decided in #2.', kind: 'answer', reply_to: 1, choice: 'yes' });
  expect(hub.calls.at(-1)).toMatchObject({ tool: 'room_post', args: { kind: 'answer', reply_to: 1, choice: 'yes' } });
});

test('the work graph, planned steps and decisions: passed to the hub as they are; an older hub says what it lacks', async () => {
  const x = brain(), { hub, tool } = x;
  hub.answers.set('link', (a) => ({ edge: { ...a, from: `item:${a.from}`, to: `item:${a.to}`, by: 'brain' } }));
  expect(await tool('kinetic_link').run({ from: 'octo/proj#1', to: 'octo/proj#2', kind: 'blocks', why: '#2 builds on #1' })).toContain('blocks');
  expect(lastCall(hub, 'link')?.args).toEqual({ from: 'octo/proj#1', to: 'octo/proj#2', kind: 'blocks', why: '#2 builds on #1' });
  hub.answers.set('item_plan', (a) => ({ plan: 'plan:3', state: 'planned', waits_for: a.after }));
  expect(await tool('kinetic_plan').run({ repo: 'octo/proj', number: 2, role: 'docs', why: 'Document it once the fix is done.', after: ['task:7'], instructions: 'Goal: the README shows nested input.' })).toContain('plan:3');
  expect(lastCall(hub, 'item_plan')?.args).toEqual({ repo: 'octo/proj', number: 2, role: 'docs', why: 'Document it once the fix is done.', after: ['task:7'], instructions: 'Goal: the README shows nested input.' });
  hub.answers.set('decisions', () => ({ decisions: [{ text: 'parquet appends go through the shared writer', room: '#lead/ann' }] }));
  expect(await tool('kinetic_decisions').run({ room: '#lead/ann' })).toContain('shared writer');
  for (const name of ['kinetic_graph', 'kinetic_plans', 'kinetic_decisions']) expect(tool(name)).toMatchObject({ idempotent: true, scripted: true });
  for (const name of ['kinetic_link', 'kinetic_unlink', 'kinetic_plan', 'kinetic_plan_cancel']) expect(tool(name).scripted).toBeUndefined();
  expect((tool('kinetic_post').spec.parameters as any).properties.kind.enum).toContain('decision');
  // A hub before them answers Unknown tool: the lead hears which release brought them.
  const old = fakeHub({ tokens: { [TOKEN]: 'brain' }, lacks: ['graph', 'plan_cancel'] });
  cleanup.push(old.stop);
  const y = brain({ hub: old });
  await expect(y.tool('kinetic_graph').run({ ref: 'octo/proj#2' })).rejects.toThrow('this hub has no graph: it is older than Kinetic 1.10, which brought the work graph.');
  await expect(y.tool('kinetic_plan_cancel').run({ plan: 'plan:3', why: 'not needed' })).rejects.toThrow('older than Kinetic 1.11, which brought planned steps in the work graph');
});

test('a person who wrote to the lead has it woken within seconds, with what was gathered; the rest waits the whole window', async () => {
  const x = brain({ wakeMs: 60_000, soonMs: 30 }), { hub, b, k } = x;
  await ready(x);
  // An agent's approval request opens the window: not woken yet.
  hub.push('room.message', '#task/7', { from: { kind: 'agent', login: 'carol', task: 7 }, kind: 'approval.request', text: 'May I force-push?', mentions: ['brain'] });
  await until(() => k.bus.status().seq === 1);
  await Bun.sleep(100);
  expect(b.got).toEqual([]);
  // A person writes to the lead in their conversation with it: woken soon, with the request gathered before.
  hub.push('room.message', '#lead/ann', { from: { kind: 'person', login: 'ann' }, kind: 'message', text: 'What blocks the parquet work?', mentions: [], for: 'brain' });
  await until(() => b.got.length === 1, 2000);
  expect(b.got[0].text).toContain('May I force-push?');
  expect(b.got[0].text).toContain('@ann writes to you');
});

test('findings are read only, in brief or with evidence and reporting tasks', async () => {
  const { hub, tool } = brain();
  const read = tool('kinetic_findings_list');
  expect(read).toMatchObject({ scripted: true, idempotent: true });
  expect(read.spec.parameters.properties).toMatchObject({ state: { enum: ['open', 'filed', 'dismissed', 'merged', 'all'] }, limit: { type: 'integer', minimum: 1, maximum: 500 } });
  const f = { id: 7, repo: 'octo/proj', state: 'open', severity: 'high', path: 'a.ts', line: 9, title: 'Lost\nupdate', reports: 1, evidence: 'trace', reported_by: [{ task: 3 }] };
  const findings = [f, { ...f, state: 'filed', issue_url: 'https://github.com/octo/proj/issues/4' },
    { ...f, state: 'merged', merged_into: 8 }, { ...f, state: 'dismissed', path: null, line: null, why: 'already fixed' }];
  hub.answers.set('findings_list', () => ({ findings }));
  const short = await read.run({});
  expect(lastCall(hub, 'findings_list')?.args).toEqual({});
  expect(short).toStartWith('finding #7 octo/proj open high a.ts:9 Lost update (1 report)\n');
  for (const text of ['https://github.com/octo/proj/issues/4', 'into #8', 'already fixed']) expect(short).toContain(text);
  expect(short).not.toContain('trace');
  expect(JSON.parse(await read.run({ repo: f.repo, state: 'all', limit: '500', full: true, why: 'ignored' }))).toEqual({ findings });
  expect(lastCall(hub, 'findings_list')?.args).toEqual({ repo: f.repo, state: 'all', limit: 500 });
  hub.answers.set('findings_list', () => ({ findings: Array(500).fill(f) }));
  expect(await read.run({ limit: 500 })).toContain('(+490 more; full: true gives all)');
  hub.answers.set("findings_list", () => ({ findings: Array(10).fill({ ...f, path: "p".repeat(150), title: "t".repeat(200) }) }));
  const long = await read.run({});
  expect(long).toContain("more characters");
  expect(long.length).toBeLessThan(2000);
  expect(long).not.toContain("trace");
  hub.answers.set('findings_list', () => ({ findings: [] }));
  expect(await read.run({})).toBe('No findings.');
  expect(hub.calls.map((c) => c.tool)).toEqual(Array(5).fill('findings_list'));
  const old = fakeHub({ tokens: { [TOKEN]: 'brain' }, lacks: ['findings_list'] }); cleanup.push(old.stop);
  await expect(brain({ hub: old }).tool('kinetic_findings_list').run({})).rejects.toThrow('this hub has no findings_list');
});

test('lost attempts use only observed handoff routing, not notes, journal content or inferred recovery', async () => {
  const read = reader({ origin: HUB, self: () => null, posted: new Set(), requests: new Set(), task: async () => null });
  let seq = 0;
  const event = (type: string, data: Record<string, unknown>, subject = '7') => read({ seq: ++seq, ts: seq, type, subject, data });
  await event('task.handoff', { attempt: 1, to: 'queue', note: 'private' });
  await event('task.handoff', { attempt: 2, to: 'agent:9', note: 'private' });
  await event('task.handoff', { attempt: 2, to: 'queue' }, '8');
  await event('task.journal', { attempt: 3, entries: ['private'] });
  await event('task.checkpoint', { attempt: 3, n: 1 });
  const loss = await event('task.released', { attempt: 3, reason: 'lost' });
  expect(loss?.about).toBe(`${HUB}/log/t/7`);
  expect(loss?.text).toContain('Last observed handoff (#2, attempt 2): to agent:9');
  expect(loss?.text).not.toContain('private');
  expect(loss?.text).toContain('first prompt is also unverified');
  await event('task.handoff', { attempt: 4, to: 'invalid' });
  expect((await event('task.released', { attempt: 5, reason: 'lost' }))?.text).toContain('Prior handoff unknown');
});

test('only a later same-task start annotates the pending wake; quiet losses and starts still arrive', async () => {
  const x = brain({ wakeMs: 60_000 }), { hub, k, quiet, b } = x;
  await ready(x);
  hub.tasks.set('7', { id: 7, role: 'fix', attempts: [1, 2, 3].map(n => ({ n, outcome: 'lost' })) });
  const before = hub.calls.length;
  hub.push('task.released', '7', { attempt: 1, reason: 'lost' });
  hub.push('task.started', '7', { attempt: 3, login: 'sam' });
  hub.push('task.released', '7', { attempt: 3, reason: 'lost', detail: 'connection closed' });
  hub.push('task.started', '8', { attempt: 4, login: 'other' });
  hub.push('task.started', '7', { attempt: 4, login: 'sam' });
  await until(() => k.bus.status().seq === 5);
  expect(b.got).toHaveLength(0);
  await k.bus.wake();
  expect(texts(b)).toHaveLength(1);
  expect(texts(b)[0]).toContain('task 7, fix');
  expect(texts(b)[0]).toContain('connection closed');
  expect(texts(b)[0]).toContain('Later assignment (#5, task.started) is not evidence');
  expect(quiet().map(q => q.text.split(':')[0])).toEqual(['Kinetic #1 task.released', 'Kinetic #2 task.started', 'Kinetic #4 task.started', 'Kinetic #5 task.started']);
  expect(quiet()[0]!.text).toContain('Prior handoff unknown');
  expect(hub.calls.slice(before).map(c => [c.tool, c.args])).toEqual(Array(2).fill(['task_get', { id: '7', journal: false }]));
});

for (const legacy of [false, true]) test(`a ${legacy ? 'legacy' : 'new'} digest spanning a pending ask does not swallow it on replay`, async () => {
  const first = brain({ wakeMs: 60_000 }), { hub } = first;
  withItems(hub);
  await ready(first);
  const update = (number: number) => hub.push('item.updated', `octo/proj#${number}`, { repo: 'octo/proj', number, changed: ['title'] });
  update(4);
  hub.push('hub.underused', 'hub', { free: 1, ask: { entries: 1 }, top: [capacityEntry(1)] });
  update(9);
  await until(() => first.k.bus.status().seq === 3);
  if (legacy) first.b.core.line().emit('Kinetic #1-3 items.digest: 2 changes in octo/proj', { about: `${HUB}/log/projects` });
  else await first.k.bus.digest();
  first.stop();
  await first.k.bus.settled();
  expect(first.b.notes(CURSOR_KIND).at(-1)?.seq).toBe(legacy ? 0 : 1);
  const second = brain({ hub, dir: first.b.dir, wakeMs: 60_000 });
  await until(() => second.k.bus.status().seq === 3);
  await second.k.bus.digest();
  await second.k.bus.wake();
  expect(texts(second.b)[0]).toStartWith('Kinetic #2 hub.underused');
  expect(second.quiet().filter(q => q.text.includes('items.digest'))).toHaveLength(1);
  expect(second.b.notes(CURSOR_KIND).at(-1)?.seq).toBe(3);
});

test('draft and revision identities on either side prevent capacity suppression', async () => {
  const x = brain({ wakeMs: 60_000 }), { hub, k, b } = x;
  await ready(x);
  const top = [{ ...capacityEntry(1), draft: true }, capacityEntry(2), { ...capacityEntry(3), revision: 1 }, capacityEntry(4)];
  hub.push('hub.underused', 'hub', { free: 1, ask: { entries: 4 }, top });
  [{}, { draft: '7' }, { revision: 2 }, { revision: 1 }].forEach((extra, i) =>
    hub.push('task.opened', String(i + 10), { repo: 'o/r', number: i + 1, role: 'fix', ...extra }));
  await until(() => k.bus.status().seq === 5);
  await k.bus.wake();
  expect(texts(b)[0]).toContain('4 backlog entries');
});

test('lost contact followed by same-attempt completion retires intervention advice, not other wakes', async () => {
  const x = brain({ wakeMs: 60_000 }), { hub, k, b } = x;
  await ready(x);
  hub.tasks.set('7', { id: 7, role: 'fix', attempts: [1, 2, 3].map(n => ({ n, outcome: 'lost' })) });
  const before = hub.calls.length;
  hub.push('task.released', '7', { attempt: 3, reason: 'lost' });
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'a' }, text: '@lead hello', mentions: ['lead'] });
  hub.push('task.done', '7', { attempt: 3 });
  await until(() => k.bus.status().seq === 3);
  await k.bus.wake();
  const text = texts(b)[0]!;
  expect(text).not.toContain('Attempt stopped');
  expect(text).toContain('losing contact');
  expect(text).toContain('task.done');
  expect(text).not.toContain('kinetic_instruct');
  expect(text).toContain('#2 room.message');
  expect(x.quiet()[0]!.text).toContain('#3 task.done');
  expect(hub.calls.slice(before).map(c => c.tool)).toEqual(['task_get']);
  expect(b.notes(CURSOR_KIND).at(-1)?.seq).toBe(3);
});

test('an already-told quiet start annotates a replayed pending loss', async () => {
  const first = brain({ wakeMs: 60_000 }), { hub } = first;
  await ready(first);
  hub.tasks.set('7', { id: 7, role: 'fix', attempts: [1, 2, 3].map(n => ({ n, outcome: 'lost' })) });
  hub.push('task.released', '7', { attempt: 3, reason: 'lost' });
  hub.push('task.started', '7', { attempt: 4 });
  await until(() => first.k.bus.status().seq === 2);
  first.stop();
  await first.k.bus.settled();
  const second = brain({ hub, dir: first.b.dir, wakeMs: 60_000 });
  await until(() => second.k.bus.status().seq === 2);
  await second.k.bus.wake();
  expect(texts(second.b)[0]).toContain('Later assignment (#2, task.started)');
  expect(second.quiet().filter(q => q.text.includes('task.started'))).toHaveLength(1);
  expect(second.b.notes(CURSOR_KIND).at(-1)?.seq).toBe(2);
});

// Kinetic v1.11.25 lead-actions.ts: an episode's id is the opening event's seq, not the note's.
function nodeNotice(hub: ReturnType<typeof fakeHub>, reason = 'no-eligible-node', extra = {}, create = false) {
  const ref = 'item:o/r#1', room = '#o/r/1', next = 'Check the node.';
  const key = JSON.stringify([ref, reason, null, null, null, 7, null, null]);
  const { seq: id } = hub.push('hub.actionable', ref, { key, reason, owner: 'lead', repo: 'O/R', number: 1, task: 7, next });
  if (create) hub.push('room.created', room, { public: false });
  const note = { from: { kind: 'brain', name: 'hub' }, kind: 'note', mentions: ['lead'], for: 'brain', action: id,
    text: `@lead O/R#1: ${reason}. ${next} See lead_actions #${id}.`, ...extra };
  hub.push('room.message', room, note);
  return { id, key, note, end: () => hub.push('hub.action_end', String(id), { key, id }) };
}

test('node notices: end only the named pending episodes, not siblings or replacements even with the same key', async () => {
  const x = brain({ wakeMs: 60_000 }), { hub, b, k } = x;
  await ready(x);
  const a = nodeNotice(hub), b1 = nodeNotice(hub, 'update-stalled');
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'alice' }, mentions: ['lead'], text: 'still here' });
  a.end(); b1.end();
  const fresh = nodeNotice(hub);
  const last = hub.push('hub.action_ack', String(fresh.id), { id: fresh.id, key: fresh.key, by: 'lead' });
  await until(() => k.bus.status().seq === last.seq);
  await k.bus.wake();
  expect(b.got).toHaveLength(1);
  expect(texts(b)[0]).toContain('still here');
  expect(texts(b)[0]).not.toContain(`See lead_actions #${a.id}.`);
  expect(texts(b)[0]).not.toContain(`See lead_actions #${b1.id}.`);
  expect(texts(b)[0]).toContain(`See lead_actions #${fresh.id}.`);
});

test('node notices: replay includes the opening even across room creation; all ended flushes silently', async () => {
  const first = brain({ wakeMs: 60_000 }), { hub } = first;
  await ready(first);
  const end = nodeNotice(hub, 'update-stalled', {}, true).end();
  await until(() => first.k.bus.status().seq === end.seq);
  first.stop();
  await first.k.bus.settled();
  expect(first.b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: 0 });
  const second = brain({ hub, dir: first.b.dir, wakeMs: 60_000 });
  await until(() => second.k.bus.status().seq === end.seq);
  await second.k.bus.wake();
  expect(second.b.got).toHaveLength(0);
  expect(second.b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: end.seq });
});

test('node notices: retain unrelated reasons, replies, human messages, duplicate notes and inconsistent ends', async () => {
  const x = brain({ wakeMs: 60_000 }), { hub, b, k } = x;
  await ready(x);
  const other = nodeNotice(hub, 'lead-decides'); other.end();
  const reply = nodeNotice(hub, 'update-stalled', { reply_to: 1 }); reply.end();
  const human = nodeNotice(hub, 'no-eligible-node', { from: { kind: 'person', login: 'alice' } }); human.end();
  const dup = nodeNotice(hub);
  hub.push('room.message', '#o/r/1', dup.note);
  dup.end();
  const late = nodeNotice(hub); late.end();
  hub.push('room.message', '#o/r/1', late.note);
  const wrong = nodeNotice(hub);
  hub.push('hub.action_end', String(wrong.id), { id: wrong.id, key: 'other' });
  const last = hub.push('hub.action_end', String(wrong.id), { id: String(wrong.id), key: wrong.key });
  await until(() => k.bus.status().seq === last.seq);
  await k.bus.wake();
  for (const { id } of [other, reply, human, wrong]) expect(texts(b)[0]).toContain(`See lead_actions #${id}.`);
  expect(texts(b)[0]!.split(`See lead_actions #${dup.id}.`)).toHaveLength(3);
  expect(texts(b)[0]!.split(`See lead_actions #${late.id}.`)).toHaveLength(3);
});

test('node notices: only contiguous private hub notes with consistent wire identities can be retired', async () => {
  const x = brain({ wakeMs: 60_000 }), { hub, b, k } = x;
  await ready(x);
  const ref = 'item:o/r#1', reason = 'no-eligible-node', room = '#o/r/1', next = 'Check the node.';
  const keyOf = (item = ref, why = reason, task = 7) => JSON.stringify([item, why, 'a'.repeat(40), 2, 1, task, null, null]);
  function episode(key = keyOf(), between?: () => void, numeric = false) {
    const { seq: id } = hub.push('hub.actionable', ref, { key, reason, owner: 'lead', repo: 'O/R', number: 1, task: 7, next });
    between?.();
    hub.push('room.message', room, { from: { kind: 'brain', name: 'hub' }, kind: 'note', mentions: ['lead'], for: 'brain', action: id,
      text: `@lead O/R#1: ${reason}. ${next} See lead_actions #${id}.` });
    hub.push('hub.action_end', numeric ? id as unknown as string : String(id), { key, id });
    return id;
  }
  const gap = () => hub.push('node.ready', 'unsubscribed');
  const create = () => hub.push('room.created', room, { public: false });
  const login = nodeNotice(hub, reason, { from: { kind: 'brain', name: 'hub', login: 'alice' } });
  login.end();
  const keep = [login.id, episode(undefined, gap), episode(undefined, () => { create(); gap(); }),
    episode(undefined, () => hub.push('room.created', room, { public: true })),
    episode(undefined, () => hub.push('room.created', room, { public: false, extra: true })),
    episode(keyOf('item:o/r#2')), episode(keyOf(ref, 'update-stalled')), episode(keyOf(ref, reason, 8)),
    episode('invalid'), episode('[]'), episode(undefined, undefined, true)];
  const valid = [episode(), episode(undefined, create)];
  await until(() => k.bus.status().seq === hub.events.length);
  await k.bus.wake();
  const text = texts(b).join('\n');
  for (const id of keep) expect(text).toContain(`See lead_actions #${id}.`);
  for (const id of valid) expect(text).not.toContain(`See lead_actions #${id}.`);
});

test('draft_consolidate forwards only the mark and preserves the hub’s full pins, including already', async () => {
  const { b } = brain();
  const args = { repo: 'octo/proj', number: 3, supersedes: [9, 8, 9], why: 'Carries both fixes' };
  const sources = [8, 9].map(number => ({ number, head: String(number).repeat(40) }));
  const mark = { repo: 'Octo/proj', number: 3, draft: 1, revision: 2, sources };
  const calls: unknown[] = [];
  let reply: unknown;
  const k = kinetic({ core: b.core, fetch: (async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)).params);
    if (!reply) throw new Error('lost');
    return Response.json({ result: { content: [{ type: 'text', text: JSON.stringify(reply) }] } });
  }) as typeof fetch });
  const tool = k.tools.find(t => t.spec.name === 'kinetic_draft_consolidate')!;
  expect(tool.scripted).toBeUndefined();
  expect(tool.idempotent).toBeUndefined();
  expect(tool.spec.parameters).toMatchObject({ additionalProperties: false, required: ['repo', 'number', 'supersedes', 'why'],
    properties: { why: { maxLength: 500 }, supersedes: { minItems: 1, maxItems: 20, items: { type: 'integer', minimum: 1 } } } });
  for (const change of [{ repo: 'bad' }, { number: '3' }, { number: 0 }, { why: ' ' }, { why: 'x'.repeat(501) },
    { revision: 2 }, ...[undefined, [], Array(21).fill(1), ['9'], [0], [1.5], [2 ** 53], sources].map(supersedes => ({ supersedes }))])
    await expect(tool.run({ ...args, ...change })).rejects.toThrow();
  expect(calls).toHaveLength(0);
  reply = { ...mark, review_needed: true };
  expect(JSON.parse(await tool.run(args))).toEqual(reply);
  reply = { ...mark, already: true };
  expect(JSON.parse(await tool.run({ ...args, full: true }))).toEqual(reply);
  for (reply of [null, {}, { ...mark, already: true, sources: sources.slice(1) }, { ...mark, review_needed: true, sources: sources.map(s => ({ ...s, head: 'short' })) }])
    await expect(tool.run(args)).rejects.toThrow('Do not retry: inspect kinetic_draft_status');
  expect(calls).toEqual(Array(6).fill({ name: 'draft_consolidate', arguments: args }));
});

test('no publish fallback when the hub lacks draft_consolidate', async () => {
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' }, lacks: ['draft_consolidate'] });
  cleanup.push(hub.stop);
  const mark = brain({ hub }).tool('kinetic_draft_consolidate');
  await expect(mark.run({ repo: 'octo/proj', number: 3, supersedes: [9], why: 'Carries #9' })).rejects.toThrow('this hub has no draft_consolidate');
  expect(hub.calls.map(c => c.tool)).toEqual(['draft_consolidate']);
});

test('oversized draft_status retains consolidation and review evidence (Kinetic v1.11.25 DraftStatus)', async () => {
  const { b } = brain();
  const issue = { repo: 'octo/proj', number: 3 };
  const sources = Array.from({ length: 20 }, (_, i) => ({ number: 100 + i, head: i.toString(16).padStart(40, 'a') }));
  const consolidation = { sources, revision: 6, after_task: 70, why: 'Carries the series', by: { lead: 'brain' } };
  const revisions = Array.from({ length: 8 }, (_, i) => ({ n: i + 1, task: String(65 + i), by: ['writer'], created_at: i,
    files: Array.from({ length: 100 }, (_, j) => `src/components/feature-${i}/component-${j}.ts`) }));
  const verdicts = [{ role: 'review', task: '69', state: 'done', verdict: 'approve', by: 'reader', current: false }];
  const blockers = [{ kind: 'consolidation-unreviewed', detail: 'No review since the mark approved revision 8' }];
  const status = { ...issue, draft: 1, state: 'open', base_ref: 'main', base: null, pull_url: null, published_rev: null,
    revision: 8, revisions, required_roles: [], verdicts, running: [], blockers, ready: false, consolidation,
    rounds: { budget: 10, granted: 0, used: 8, left: 2, question: null }, overlaps: [], ci: null, github_rounds: [] };
  expect(JSON.stringify(status).indexOf('"consolidation"')).toBeGreaterThan(20_000);
  const k = kinetic({ core: b.core, fetch: (async (_url, init) => {
    expect(JSON.parse(String(init?.body)).params).toEqual({ name: 'draft_status', arguments: issue });
    return Response.json({ result: { content: [{ type: 'text', text: JSON.stringify(status) }] } });
  }) as typeof fetch });
  const tool = k.tools.find(t => t.spec.name === 'kinetic_draft_status')!;
  const read = async () => {
    const text = await tool.run({ ...issue, full: true });
    expect(text.length).toBeLessThanOrEqual(20_000);
    return JSON.parse(text);
  };
  expect(await read()).toEqual({ ...issue, draft: 1, state: 'open', revision: 8, ready: false, truncated: true,
    consolidation, consolidation_unreviewed: true, required_roles: [], verdicts, running: [], blockers });
  blockers.unshift({ kind: 'held', detail: 'x'.repeat(21_000) });
  expect(await read()).toMatchObject({ consolidation: { sources, revision: 6, after_task: 70 }, revision: 8,
    consolidation_unreviewed: true, review_details_truncated: true, verdicts });
  blockers.length = 0;
  status.ready = true;
  verdicts[0] = { ...verdicts[0]!, task: '73', current: true };
  expect(await read()).toMatchObject({ consolidation, consolidation_unreviewed: false, ready: true, verdicts });
  revisions.forEach(r => { r.files = []; });
  expect(await read()).toEqual(status);
});

test('draft_consolidate distinguishes non-dispatch and refusals from lost outcomes without retry', async () => {
  const { b } = brain();
  const args = { repo: 'octo/proj', number: 3, supersedes: [9], why: 'Carries #9' };
  const uncertain = 'Consolidation outcome uncertain. Do not retry: inspect kinetic_draft_status';
  const cases: [Response | Error, string][] = [
    [new Response(null, { status: 401 }), 'the hub does not know'],
    [new Response(null, { status: 429 }), 'slow down (429)'],
    [Response.json({ error: { code: -32602, message: 'invalid sources' } }), 'the hub refused: invalid sources'],
    [Response.json({ result: { isError: true, content: [{ type: 'text', text: 'already published' }] } }), 'the hub refused: already published'],
    [new Error('Method not found'), uncertain],
    [Response.json({ error: { message: 'Unknown tool' } }, { status: 503 }), uncertain],
    [new Response('not JSON'), uncertain],
    [Response.json({ result: { content: [{ type: 'text', text: '{}' }] } }), uncertain],
  ];
  let calls = 0;
  let reply: Response | Error = new Error('unexpected dispatch');
  const request = (async () => {
    calls++;
    if (reply instanceof Error) throw reply;
    return reply;
  }) as typeof fetch;
  const mark = (core: typeof b.core) => kinetic({ core, fetch: request }).tools.find(t => t.spec.name === 'kinetic_draft_consolidate')!;
  await expect(mark({ ...b.core, setting: () => undefined }).run(args)).rejects.toThrow('no Kinetic hub is set up');
  expect(calls).toBe(0);
  const tool = mark(b.core);
  for (const [response, message] of cases) {
    const before = calls;
    reply = response;
    await expect(tool.run(args)).rejects.toThrow(message);
    expect(calls).toBe(before + 1);
  }
});

test('explicit outcomes survive mixed plans and links, or refuse before writing', async () => {
  const { hub, tool } = brain();
  const pr = { ref: 'octo/proj#7', condition: 'pr_merged', base: 'dev' };
  const task = { ref: 'task:9', condition: 'task_success' };
  const plan = { repo: 'octo/proj', number: 8, role: 'docs', why: 'after delivery', after: [pr, task, 'plan:2'] };
  const edge = { from: pr.ref, to: 'octo/proj#8', kind: 'blocks', why: plan.why, condition: pr.condition, base: pr.base };
  hub.answers.set('item_plan', a => ({ plan: 'plan:3', outcomes: [{ status: 'pending', ...pr }], ...a }));
  hub.answers.set('link', a => ({ edge: { ...a, outcome: { status: 'terminal_unsatisfied' } } }));
  await expect(tool('kinetic_link').run(edge)).resolves.toContain('terminal_unsatisfied');
  expect(lastCall(hub, 'link')?.args).toEqual(edge);
  await expect(tool('kinetic_plan').run(plan)).resolves.toContain('pending');
  expect(lastCall(hub, 'item_plan')?.args).toEqual(plan);
  const old = fakeHub({ tokens: { [TOKEN]: 'brain' }, lacks: ['outcomes'] });
  cleanup.push(old.stop);
  const y = brain({ hub: old });
  await expect(y.tool('kinetic_link').run(edge)).rejects.toThrow('Nothing sent');
  await expect(y.tool('kinetic_plan').run(plan)).rejects.toThrow('Nothing sent');
  await expect(y.tool('kinetic_link').run({ ...edge, kind: 'fixes' })).rejects.toThrow('Only blocks');
  for (const bad of [{ ...pr, base: '' }, { ...task, base: 'dev' }, { ...task, ref: pr.ref }, { ...pr, ref: task.ref }])
    await expect(y.tool('kinetic_plan').run({ ...plan, after: [bad] })).rejects.toThrow('exact base');
  expect(lastCall(old, 'item_plan')).toBeUndefined();
  expect(lastCall(old, 'link')).toBeUndefined();
});

test('kinetic_task launches projects only structured node receipts, even with full and patch', async () => {
  const x = brain(), { hub, tool } = x;
  await ready(x);
  const task = tool('kinetic_task');
  expect(task.spec.parameters).toMatchObject({ properties: { launches: { type: 'boolean' } } });
  const receipt = { type: 'kinetic.launch', agent: 'claude', attempt: 1, recovery: null };
  const text = JSON.stringify(receipt);
  hub.tasks.set('7', { id: 7, instructions: 'private', patch: 'private', journal: [
    { ...receipt, prompt: 'private' }, { type: 'room.message', text }, { type: 'kinetic.output', text }, text,
    { type: 'assistant', content: [receipt] }, { ...receipt, type: 'kinetic.start' },
    { ...receipt, agent: 'codex', attempt: 2, recovery: { events: 3, patch: true, path: 'private' } },
    { ...receipt, agent: 'gemini', attempt: 3, recovery: { events: 0, patch: false } },
  ] });
  const expected = { id: '7', launches: [
    { agent: 'claude', attempt: 1, recovery: null },
    { agent: 'codex', attempt: 2, recovery: { events: 3, patch: true } },
    { agent: 'gemini', attempt: 3, recovery: { events: 0, patch: false } },
  ] };
  expect(JSON.parse(await task.run({ id: 7, launches: true }))).toEqual(expected);
  expect(hub.calls.at(-1)).toMatchObject({ tool: 'task_get', args: { id: '7', journal: true } });
  expect(JSON.parse(await task.run({ id: '7', launches: true, full: true, patch: true }))).toEqual(expected);
  expect(await task.run({ id: '7', launches: false })).toBe(await task.run({ id: '7' }));
  await expect(task.run({ id: '7', launches: 'true' })).rejects.toThrow('boolean');
});

test('kinetic_task launches ignores malformed receipts and never falls back to the card or raw response', async () => {
  const x = brain(), { hub, tool } = x;
  await ready(x);
  const receipt = { type: 'kinetic.launch', agent: 'opencode', attempt: 1, recovery: null };
  const journal = [null, [], { ...receipt, agent: 'private' }, { ...receipt, agent: ['claude'] },
    ...[0, -1, 1.5, '2', 2 ** 53].map(attempt => ({ ...receipt, attempt })),
    ...[undefined, [], false, {}, { events: -1, patch: false }, { events: 1.5, patch: true },
      { events: '1', patch: true }, { events: 0, patch: 'false' }].map(recovery => ({ ...receipt, recovery })),
  ];
  for (const answer of [{ journal }, { journal: 'private' }, { instructions: 'private' }, 'private']) {
    hub.answers.set('task_get', () => answer);
    expect(JSON.parse(await tool('kinetic_task').run({ id: '7', launches: true }))).toEqual({ id: '7', launches: [] });
  }
});

test('patchFile pins byte pages and exports the exact patch privately, without task_get or journal text', async () => {
  const { b } = brain();
  const limit = 192 * 1024;
  const patch = Buffer.from('x'.repeat(limit - 1) + '🍏\n' + 'y'.repeat(8000) + '\r\n');
  const digest = 'sha256:' + createHash('sha256').update(patch).digest('hex');
  const meta = { task: 3338, state: 'done', attempt: 2, repo: 'a/b', kind: 'pr', number: 9,
    ref: 'a'.repeat(40), ref_is_commit: true, base: 'main', draft: 5, draft_rev: 1,
    relative_to: 'draft_revision', bytes: patch.length, digest };
  const calls: unknown[] = [];
  let change = {};
  const k = kinetic({ core: b.core, fetch: (async (_url, init) => {
    const params = JSON.parse(String(init?.body)).params;
    calls.push(params);
    const offset = params.arguments.offset;
    const chunk = patch.subarray(offset, offset + limit);
    const eof = offset + chunk.length === patch.length;
    const page = { ...meta, offset, length: chunk.length, next: eof ? null : limit, eof,
      encoding: 'base64', data: chunk.toString('base64'), ...(offset ? change : {}) };
    return Response.json({ result: { content: [{ type: 'text', text: JSON.stringify(page) }] } });
  }) as typeof fetch });
  const tool = k.tools.find(t => t.spec.name === 'kinetic_task')!;
  expect(tool.spec.parameters).toMatchObject({ additionalProperties: false, properties: { patchFile: { type: 'boolean' } } });
  const run = () => tool.run({ id: 3338, patchFile: true, full: true, patch: true });
  const { path, ...result } = JSON.parse(await run());
  cleanup.push(() => rmSync(dirname(path), { recursive: true, force: true }));
  expect(result).toEqual(meta);
  expect(calls).toEqual([{ name: 'task_patch_read', arguments: { id: '3338', offset: 0, limit } },
    { name: 'task_patch_read', arguments: { id: '3338', offset: limit, limit, digest } }]);
  expect(statSync(dirname(path)).mode & 0o777).toBe(0o700);
  expect(statSync(path).mode & 0o777).toBe(0o600);
  expect(execFileSync('bash', ['-c', 'cat -- "$1"', 'bash', path])).toEqual(patch);
  const again = JSON.parse(await run());
  cleanup.push(() => rmSync(dirname(again.path), { recursive: true, force: true }));
  expect(again.path).not.toBe(path);
  for (change of [{ task: 1 }, { digest: 'sha256:' + '0'.repeat(64) }, { ref: 'b'.repeat(40) }, { base: null },
    { draft_rev: 2 }, { relative_to: 'ref' }, { ref_is_commit: false }, { bytes: patch.length + 1 }, { offset: 0 },
    { length: 1 }, { next: limit }, { eof: false }, { data: '!!' }, { data: Buffer.alloc(patch.length - limit).toString('base64') }]) {
    await expect(run()).rejects.toThrow(/metadata|Invalid|digest mismatch/);
  }
});

test('patchFile rejects filenames, mixed modes and old hubs; no preview fallback', async () => {
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' }, lacks: ['task_patch_read'] });
  cleanup.push(hub.stop);
  const task = brain({ hub }).tool('kinetic_task');
  await expect(task.run({ id: 1, patchFile: '/tmp/patch' })).rejects.toThrow('boolean');
  await expect(task.run({ id: 1, patchFile: true, launches: true })).rejects.toThrow('either');
  await expect(task.run({ id: 1, patchFile: true })).rejects.toThrow('1.11.12');
  expect(hub.calls.map(c => c.tool)).toEqual(['task_patch_read']);
});

test('draft holds route by issue or draft PR independently of merge holds', async () => {
  const { b } = brain();
  const issue = { repo: 'octo/proj', number: 3 }, pr = { ...issue, number: 12 };
  const held = { by: 'lead', by_kind: 'lead', why: 'Wait for #9', at: 123 };
  const calls: unknown[] = [];
  const k = kinetic({ core: b.core, fetch: (async (_url, init) => {
    const params = JSON.parse(String(init?.body)).params;
    calls.push(params);
    const receipt = { ...issue, [params.name === 'draft_hold' ? 'held' : 'released']: held };
    return Response.json({ result: { content: [{ type: 'text', text: JSON.stringify(receipt) }] } });
  }) as typeof fetch });
  const hold = k.tools.find(t => t.spec.name === 'kinetic_draft_hold')!;
  const release = k.tools.find(t => t.spec.name === 'kinetic_draft_release')!;
  for (const t of [hold, release]) {
    expect(t.scripted).toBeUndefined();
    expect(t.idempotent).toBeUndefined();
  }
  expect(hold.spec.parameters.required).toEqual(['repo', 'number', 'why']);
  expect(release.spec.parameters.required).toEqual(['repo', 'number']);
  for (const why of [undefined, ' ', false, 'x'.repeat(501)]) await expect(hold.run({ ...issue, why })).rejects.toThrow('why');
  await expect(release.run({ ...pr, number: 0 })).rejects.toThrow('number');
  await expect(release.run({ ...pr, why: held.why })).rejects.toThrow('unexpected');
  expect(calls).toHaveLength(0);
  for (const target of [issue, pr]) {
    const args = { ...target, why: held.why };
    expect(JSON.parse(await hold.run({ ...args, full: true }))).toEqual({ ...issue, held });
    expect(JSON.parse(await release.run({ ...target, full: true }))).toEqual({ ...issue, released: held });
    expect(calls.splice(0)).toEqual([{ name: 'draft_hold', arguments: args }, { name: 'draft_release', arguments: target }]);
  }
});

test('draft controls preserve refusals and never retry or substitute a merge hold on uncertain delivery', async () => {
  const { b } = brain();
  for (const name of ['draft_hold', 'draft_release']) {
    const args = { repo: 'octo/proj', number: 12, ...(name === 'draft_hold' ? { why: 'Wait for #9' } : {}) };
    const uncertain = 'outcome uncertain. Do not retry: inspect kinetic_draft_status';
    const cases: [Response | Error, string][] = [
      [Response.json({ result: { isError: true, content: [{ type: 'text', text: 'has no draft' }] } }), 'the hub refused: has no draft'],
      [Response.json({ error: { message: 'Unknown tool' } }), `this hub has no ${name}`],
      [new Error('lost reply'), uncertain],
      [Response.json({ error: { message: 'Unknown tool' } }, { status: 503 }), uncertain],
      [Response.json({ result: { content: [{ type: 'text', text: '{}' }] } }), uncertain],
    ];
    for (const [reply, message] of cases) {
      const calls: string[] = [];
      const k = kinetic({ core: b.core, fetch: (async (_url, init) => {
        calls.push(JSON.parse(String(init?.body)).params.name);
        if (reply instanceof Error) throw reply;
        return reply;
      }) as typeof fetch });
      await expect(k.tools.find(t => t.spec.name === `kinetic_${name}`)!.run(args)).rejects.toThrow(message);
      expect(calls).toEqual([name]);
    }
  }
});

function reviewTools() {
  const { b } = brain();
  const calls: unknown[] = [], replies: unknown[] = [];
  const k = kinetic({ core: b.core, fetch: (async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)).params);
    const reply = replies.shift();
    if (reply instanceof Error) throw reply;
    if (reply instanceof Response) return reply;
    return Response.json({ result: { content: [{ type: 'text', text: JSON.stringify(reply) }] } });
  }) as typeof fetch });
  return { calls, replies, claim: k.tools.find(t => t.spec.name === 'kinetic_review_claim')!, complete: k.tools.find(t => t.spec.name === 'kinetic_review_complete')! };
}

const claimInput = { task: '123', head: 'ab'.repeat(20) }, completeInput = { task: '123', review_id: 7000000001 };
const claimed = { ...claimInput, login: 'other' }, done = { task: '123', state: 'done', verdict: 'changes' };
const review = { id: completeInput.review_id, by: 'maintainer', url: 'https://github.com/octo/proj/pull/5#pullrequestreview-7000000001' };

test('review handoff preserves prior findings, explicit dispositions, and shorter already receipts', async () => {
  const { calls, replies, claim, complete } = reviewTools();
  for (const t of [claim, complete]) {
    expect(t.scripted).toBeUndefined();
    expect(t.idempotent).toBeUndefined();
  }
  expect(claim.spec.parameters.required).toEqual(['task', 'head']);
  expect(complete.spec.parameters.required).toEqual(['task', 'review_id']);
  const prior_findings = Array.from({ length: 400 }, (_, i) => ({ task: String(i + 1), role: 'audit', where: 'draft revision 1' }));
  const dispositions = prior_findings.slice(0, 50).map(({ task }, i) => ({ task: i ? task : 1, outcome: ['outstanding', 'addressed', 'obsolete'][i % 3], why: '"'.repeat(300) }));
  const receipt = { ...claimed, recovered: true, prior_findings };
  const completed = { ...done, review, dispositions: dispositions.map(({ task, ...d }) => ({ source: String(task), ...d })) };
  replies.push(receipt, completed, { ...claimed, already: true }, { ...done, already: true }, { ...done, verdict: 'approve', review, dispositions: [] });
  expect(JSON.parse(await claim.run({ ...claimInput, full: false }))).toEqual(receipt);
  expect(JSON.parse(await complete.run({ ...completeInput, dispositions, full: true }))).toEqual(completed);
  expect(JSON.parse(await claim.run(claimInput))).toEqual({ ...claimed, already: true });
  expect(JSON.parse(await complete.run(completeInput))).toEqual({ ...done, already: true });
  expect(JSON.parse(await complete.run({ ...completeInput, dispositions: [] })).verdict).toBe('approve');
  expect(calls).toEqual([
    { name: 'review_claim', arguments: claimInput }, { name: 'review_complete', arguments: { ...completeInput, dispositions } },
    { name: 'review_claim', arguments: claimInput }, { name: 'review_complete', arguments: completeInput },
    { name: 'review_complete', arguments: { ...completeInput, dispositions: [] } },
  ]);
});

test('invalid handoff pins, ids and dispositions never reach the hub', async () => {
  const { calls, claim, complete } = reviewTools();
  for (const task of [123, '', '0', '-1', '123 ', '9'.repeat(16)]) {
    await expect(claim.run({ ...claimInput, task })).rejects.toThrow('task');
    await expect(complete.run({ ...completeInput, task })).rejects.toThrow('task');
  }
  for (const head of [null, 1, 'a'.repeat(39), 'F'.repeat(40), 'z'.repeat(40)]) await expect(claim.run({ ...claimInput, head })).rejects.toThrow('head');
  for (const review_id of [0, -1, 1.5, '2', Number.MAX_SAFE_INTEGER + 1]) await expect(complete.run({ ...completeInput, review_id })).rejects.toThrow('review_id');
  await expect(claim.run({ ...claimInput, repo: 'a/b' })).rejects.toThrow('unexpected');
  await expect(complete.run({ ...completeInput, verdict: 'approve' })).rejects.toThrow('unexpected');
  const d = { task: '1', outcome: 'outstanding', why: 'still fails' };
  for (const dispositions of [null, {}, [null], Array(51).fill(d), [d, { ...d, task: 1, outcome: 'addressed' }],
    ...[{ task: 0 }, { task: 'x' }, { outcome: 'fixed' }, { why: undefined }, { why: ' ' }, { why: 'x'.repeat(301) }, { extra: true }].map(p => [{ ...d, ...p }])])
    await expect(complete.run({ ...completeInput, dispositions })).rejects.toThrow();
  expect(calls).toHaveLength(0);
});

test('review refusals stay explicit; lost or mismatched receipts never trigger retries or substitute writes', async () => {
  const { calls, replies, claim, complete } = reviewTools();
  for (const [tool, args, malformed] of [
    [claim, claimInput, [claimed, { ...claimed, prior_findings: [{}] }, { ...claimed, prior_findings: [], head: 'b'.repeat(40) }]],
    [complete, completeInput, [done, { ...done, review: { ...review, id: 2 }, dispositions: [] }, { ...done, already: true, task: '2' }]],
  ] as const) {
    const name = tool.spec.name.slice(8);
    replies.push(Response.json({ error: { message: 'Unknown tool' } }), Response.json({ result: { isError: true, content: [{ type: 'text', text: 'head moved' }] } }));
    await expect(tool.run(args)).rejects.toThrow(`this hub has no ${name}`);
    await expect(tool.run(args)).rejects.toThrow('the hub refused: head moved');
    expect(calls.splice(0)).toEqual(Array(2).fill({ name, arguments: args }));
    for (const reply of [new Error('lost'), Response.json({ error: { message: 'Unknown tool' } }, { status: 503 }), ...malformed]) {
      replies.push(reply);
      await expect(tool.run(args)).rejects.toThrow('outcome uncertain. Do not retry');
      expect(calls.splice(0)).toEqual([{ name, arguments: args }]);
    }
  }
});

// A wire identity checked against Kinetic's v1 stepIdentity, not generated by the kit.
const firstStep = { v: 1, repo: 'o/r', number: 1, kind: 'issue', step: 'triage', role: 'triage', trigger: { kind: 'no-task' },
  id: 'd7aea3e5f6fd298c5e6c4e73721a29b9cd904137ff92601cf39ea31f309883b4' };
const exactEntry = { ...capacityEntry(1, 'triage'), kind: 'issue', identity: firstStep };
const exactAsk = { free: 1, ask: { entries: 1, again: 0 }, as_of: 0, top: [exactEntry] };

test('a launch receipt silences a whole question only at flush, also on restart with a quiet opening already told', async () => {
  const first = brain({ wakeMs: 60_000 }), { hub } = first;
  await ready(first);
  hub.push('hub.underused', 'hub', exactAsk);
  hub.push('task.opened', '21', { repo: 'o/r', number: 1, role: 'triage' });
  hub.push('task.journal', '21', { attempt: 1, entries: [{ type: 'kinetic.launch', agent: 'alice', attempt: 1 }] });
  hub.push('hub.answered', 'o/r#1', { v: 1, question: 1, identity: firstStep, answer: { kind: 'give', opened: 2, started: 3, task: '21', attempt: 1 } });
  await until(() => first.k.bus.status().seq === 4);
  await Bun.sleep(40);
  expect(first.b.notes(CURSOR_KIND).at(-1)).toMatchObject({ seq: 0 });
  first.stop();
  await first.k.bus.settled();
  const next = brain({ dir: first.b.dir, hub });
  await until(() => next.b.notes(CURSOR_KIND).at(-1)?.seq === 4);
  expect(hub.subscribes.at(-1)?.since).toBe(0);
  expect(texts(next.b)).toEqual([]);
});

test('an exact receipt across reconnect trims only earlier reminders, preserving a later identical ask and other wakes', async () => {
  const a = brain({ wakeMs: 60_000, soonMs: 60_000 }), { hub, b } = a;
  await ready(a);
  hub.push('hub.underused', 'hub', exactAsk);
  hub.push('hub.underused', 'hub', { ...exactAsk, as_of: 1, ask: { entries: 3, again: 3 }, top: [capacityEntry(3), exactEntry, capacityEntry(2)] });
  await until(() => a.k.bus.status().seq === 2);
  hub.drop();
  hub.push('backlog.decided', 'o/r#1', { action: 'skip' });
  hub.push('hub.answered', 'o/r#1', { v: 1, question: 2, identity: firstStep, answer: { kind: 'skip', decided: 3 } });
  hub.push('hub.underused', 'hub', { ...exactAsk, as_of: 4 });
  hub.push('task.opened', '22', { repo: 'o/r', number: 1, role: 'triage' });
  hub.push('room.message', '#lobby', { from: { kind: 'person', login: 'bob' }, kind: 'question', text: 'still there?', mentions: ['brain'] });
  await until(() => a.k.bus.status().seq === 7);
  await a.k.bus.wake();
  expect(hub.subscribes.at(-1)?.since).toBe(2);
  expect(texts(b)).toHaveLength(1);
  const text = texts(b)[0]!;
  expect(text).toStartWith('Kinetic #2 hub.underused');
  expect(text).toContain('2 backlog entries have no answer from you (2 asked before)');
  expect(text).toMatch(/work 3.*\n- .*work 2[\s\S]*Kinetic #5 hub.underused[\s\S]*work 1[\s\S]*still there/);
  expect(text.match(/work 1/g)).toHaveLength(1);
  expect(b.notes(CURSOR_KIND).at(-1)).toMatchObject({ seq: 7 });
});

test('changing origin finishes the old pending window before a receipt at overlapping sequence numbers', async () => {
  const hubs = [fakeHub({ tokens: { [TOKEN]: 'brain' } }), fakeHub({ tokens: { [TOKEN]: 'brain' } })] as const;
  const origins = [HUB, 'https://other.test'];
  const b = bench('kinetic-brain', MANIFEST);
  let current = 0;
  const bus = connection({ core: b.core, endpoint: () => hubs[current]!.origin, origin: () => origins[current]!, token: () => TOKEN,
    task: async () => null, backoff: { min: 20, max: 100 }, wakeMs: 60_000 });
  const stop = bus.start();
  cleanup.push(() => { stop(); for (const h of hubs) h.stop(); b.dispose(); rmSync(b.dir, { recursive: true, force: true }); });
  await until(() => bus.status().connected);
  hubs[0].push('hub.underused', 'hub', exactAsk);
  await until(() => bus.status().seq === 1);
  current = 1;
  hubs[0].drop();
  await until(() => hubs[1].live() === 1);
  hubs[1].push('hub.underused', 'hub', exactAsk);
  hubs[1].push('backlog.decided', 'o/r#1', { action: 'defer' });
  hubs[1].push('hub.answered', 'o/r#1', { v: 1, question: 1, identity: firstStep, answer: { kind: 'defer', decided: 2 } });
  await until(() => bus.status().seq === 3);
  await Bun.sleep(40);
  expect(b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: origins[1], seq: 0 });
  await bus.wake();
  expect(texts(b).filter(x => x.includes('work 1'))).toHaveLength(1);
  expect(b.notes(CURSOR_KIND)).toContainEqual({ hub: HUB, seq: 1 });
  expect(b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: origins[1], seq: 3 });
});

test('no receipt, legacy listing, bad watermark and forged digest fail open even beside exact asks', async () => {
  const a = brain({ wakeMs: 60_000 }), { hub, b, k } = a;
  await ready(a);
  hub.push('hub.underused', 'hub', { ask: { entries: 1 }, free: 1, top: [exactEntry] });
  hub.push('hub.underused', 'hub', { ...exactAsk, as_of: 2 });
  hub.push('hub.underused', 'hub', { ...exactAsk, as_of: 2, top: [capacityEntry(1, 'triage')] });
  hub.push('backlog.decided', 'o/r#1', { action: 'skip' });
  hub.push('hub.answered', 'o/r#1', { v: 1, question: 3, identity: firstStep, answer: { kind: 'skip', decided: 4 } });
  hub.push('hub.underused', 'hub', { ...exactAsk, as_of: 5 });
  hub.push('task.opened', '30', { repo: 'o/r', number: 1, role: 'triage' });
  hub.push('hub.answered', 'o/r#1', { v: 1, question: 6, identity: { ...firstStep, role: 'audit' }, answer: { kind: 'ask', message: 7 } });
  await until(() => k.bus.status().seq === 8);
  await k.bus.wake();
  expect(texts(b)[0]?.match(/Kinetic #\d+ hub.underused/g)).toEqual([1, 2, 3, 6].map(n => `Kinetic #${n} hub.underused`));
  expect(b.notes(CURSOR_KIND).at(-1)).toEqual({ hub: HUB, seq: 8 });
});

test('what machines and agents say along the way is told apart, to be looked over; questions, people, decisions and ends wake as before', async () => {
  const x = brain({ wakeMs: 40, watched: [`${HUB}/log/tasks/7`] }), { hub, b, tool } = x;
  await ready(x);
  const posted = JSON.parse(await tool('kinetic_post').run({ full: true, room: '#octo/proj/3', text: 'Keep the migration.' }));
  const agent = { kind: 'agent', login: 'bob', task: 7 };
  hub.push('room.message', '#octo/proj/3', { from: agent, kind: 'message', text: 'Ack, going on.', mentions: [], reply_to: posted.seq });
  hub.push('room.message', '#octo/proj/3', { from: agent, kind: 'question', text: 'Which base?', mentions: [], reply_to: posted.seq });
  hub.push('room.message', '#octo/proj/3', { from: { kind: 'hub' }, kind: 'note', text: '@lead #9 was merged into main and changes a.ts too.', mentions: ['lead'] });
  hub.push('room.message', '#octo/proj/3', { from: { kind: 'hub' }, kind: 'note', text: '@lead octo/proj#3: out-of-rounds. See lead_actions #5.', mentions: ['lead'] });
  hub.push('room.message', '#octo/proj/3', { from: { kind: 'person', login: 'alice' }, kind: 'message', text: '@lead thanks', mentions: ['lead'] });
  await until(() => b.got.length >= 3);
  const got = b.got as { text: string; overheard?: string }[];
  const aside = got.filter((s) => s.overheard !== undefined), loud = got.filter((s) => s.overheard === undefined);
  expect(aside.map((s) => /> (.*)/.exec(s.overheard!)![1])).toEqual(['Ack, going on.', '@lead #9 was merged into main and changes a.ts too.']);
  for (const s of aside) { expect(s.text).toContain('It waits for no answer from you as such.'); expect(s.text).not.toContain('Answer in the room with'); }
  expect(loud).toHaveLength(1);
  for (const said of ['Which base?', 'out-of-rounds', '@lead thanks']) expect(loud[0]!.text).toContain(said);
  expect(loud[0]!.text).toContain('kind: "answer"');
});

const assignment = { repo: 'octo/proj', number: 4, role: 'fix', why: 'fixture fails on newer dev' };
const refresh = { ...assignment, refresh_revision: 3 };
const advertisedGive = (pin: unknown) => ({ name: 'item_give', inputSchema: { type: 'object', properties: { refresh_revision: pin } } });
const refreshGive = advertisedGive({ type: 'integer', minimum: 1 });

test('refresh_revision is a positive integer only on direct give, never coerced or dropped', async () => {
  const { hub, tool } = brain();
  const give = tool('kinetic_give'), plan = tool('kinetic_plan');
  expect(give.spec.parameters.properties).toMatchObject({ refresh_revision: { type: 'integer', minimum: 1 } });
  expect(plan.spec.parameters.properties).not.toHaveProperty('refresh_revision');
  await expect(plan.run(refresh)).rejects.toThrow('only for kinetic_give');
  for (const refresh_revision of [null, undefined, '3', true, 0, -1, 1.5, 2 ** 53])
    await expect(give.run({ ...assignment, refresh_revision })).rejects.toThrow('positive safe integer');
  expect(hub.calls).toEqual([]);
});

test('refresh_revision needs live, unambiguous item_give support; ordinary give bypasses discovery', async () => {
  const { hub, tool } = brain();
  const give = tool('kinetic_give');
  hub.answers.set('item_give', () => ({ task: '41', opened: true }));
  hub.answers.set('tools/list', () => ({ tools: [refreshGive] }));
  expect(JSON.parse(await give.run({ ...refresh, full: true }))).toEqual({ task: '41', opened: true });
  expect(hub.calls.splice(0)).toEqual([{ tool: 'tools/list', args: {}, auth: 'brain' }, { tool: 'item_give', args: refresh, auth: 'brain' }]);
  for (const list of [{ tools: [] }, { tools: [advertisedGive(undefined)] }, { tools: [advertisedGive({ type: 'string' })] },
    { tools: [advertisedGive({ type: 'integer' })] }, { tools: [refreshGive, refreshGive] }, { tools: [refreshGive], nextCursor: 'more' }]) {
    hub.answers.set('tools/list', () => list);
    await expect(give.run(refresh)).rejects.toThrow('item_give with refresh_revision');
    expect(hub.calls.splice(0).map(c => c.tool)).toEqual(['tools/list']);
  }
  await give.run(assignment);
  expect(hub.calls).toEqual([{ tool: 'item_give', args: assignment, auth: 'brain' }]);
});

test('refresh_revision passes through stale and live-writer refusals without retry or ordinary fallback', async () => {
  const { hub, tool } = brain();
  hub.answers.set('tools/list', () => ({ tools: [refreshGive] }));
  for (const reason of ['stale draft revision', 'live writer']) {
    hub.answers.set('item_give', () => { throw new hub.Refusal(reason); });
    await expect(tool('kinetic_give').run(refresh)).rejects.toThrow(`the hub refused: ${reason}`);
    expect(hub.calls.splice(0)).toEqual([{ tool: 'tools/list', args: {}, auth: 'brain' }, { tool: 'item_give', args: refresh, auth: 'brain' }]);
  }
});

test('draft_scope requires the exact published head locally and confirms the hub receipt without retry', async () => {
  const { b } = brain();
  const args = { repo: 'octo/proj', number: 3, scope: 'partial', why: 'Checked remaining work and PR text', head: 'a'.repeat(40) };
  const { why, ...pins } = args;
  const receipt = { ...pins, pull_url: 'https://github.com/octo/proj/pull/9', base: 'main', revision: 2, from: 'fix' };
  const calls: unknown[] = [];
  let reply: unknown = receipt;
  const k = kinetic({ core: b.core, fetch: (async (_url, init) => {
    calls.push(JSON.parse(String(init?.body)).params);
    if (!reply) throw new Error('lost');
    return Response.json({ result: { content: [{ type: 'text', text: JSON.stringify(reply) }] } });
  }) as typeof fetch });
  const t = k.tools.find(t => t.spec.name === 'kinetic_draft_scope')!;
  expect(t.scripted).toBeUndefined();
  expect(t.idempotent).toBeUndefined();
  expect(t.spec.parameters).toMatchObject({ additionalProperties: false, required: ['repo', 'number', 'scope', 'why', 'head'],
    properties: { number: { minimum: 1 }, scope: { enum: ['fix', 'partial'] }, why: { maxLength: 500 }, head: { pattern: '^[0-9a-f]{40}$' }, full: { type: 'boolean' } } });
  for (const change of [{ repo: 'bad' }, { repo: 'a/b/c' }, { number: '3' }, { number: 0 }, { number: 1.5 }, { number: 2 ** 53 },
    { why: ' ' }, { why: 'x'.repeat(501) }, { scope: 'part' }, { full: 1 }, { force: true },
    ...[undefined, null, 'abc', 'A'.repeat(40), 'g'.repeat(40), args.head + '0'].map(head => ({ head }))])
    await expect(t.run({ ...args, ...change })).rejects.toThrow();
  expect(calls).toHaveLength(0);
  expect(await t.run({ ...args, full: false })).toContain('scope: partial');
  const fix = { ...args, scope: 'fix', why: 'Checked the fix and closing text' };
  reply = { ...pins, scope: 'fix', pull_url: receipt.pull_url, base: 'main', revision: 2, already: true };
  expect(JSON.parse(await t.run({ ...fix, full: true }))).toEqual(reply);
  for (reply of [null, {}, { ...receipt, head: 'b'.repeat(40) }, { ...receipt, scope: 'fix' }])
    await expect(t.run(args)).rejects.toThrow('Do not retry: inspect kinetic_draft_status');
  expect(calls).toEqual([args, fix, args, args, args, args].map(a => ({ name: 'draft_scope', arguments: a })));
});

test('no fallback when the hub lacks draft_scope', async () => {
  const hub = fakeHub({ tokens: { [TOKEN]: 'brain' }, lacks: ['draft_scope'] });
  cleanup.push(hub.stop);
  const t = brain({ hub }).tool('kinetic_draft_scope');
  await expect(t.run({ repo: 'octo/proj', number: 3, scope: 'fix', why: 'Checked fix', head: 'a'.repeat(40) })).rejects.toThrow('this hub has no draft_scope');
  expect(hub.calls.map(c => c.tool)).toEqual(['draft_scope']);
});
