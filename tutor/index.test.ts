import { afterEach, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import kit, { MASTERY_DAYS } from './index';

const TENERAL = process.env.TENERAL_DIR ?? join(import.meta.dir, '..', '..', 'teneral');
const { bench } = await import(join(TENERAL, 'test', 'body', 'kit-bench.ts'));
const { library, ray } = await import(join(TENERAL, 'test', 'brain', 'rayforce.ts'));
const real = test.skipIf(library === null);
const benches: { dispose: () => void; dir: string }[] = [];
afterEach(() => { for (const b of benches.splice(0)) { b.dispose(); rmSync(b.dir, { recursive: true, force: true }); } });
let n = 0;
let last: { told: () => string[]; sensors: (() => () => void)[] } = { told: () => [], sensors: [] };
function tools(model?: (system: string, prompt: string) => string, settings?: Record<string, string>) {
  const b = bench(`tutork${++n}`, {}, { ray: ray(), ...(model ? { model } : {}), ...(settings ? { settings } : {}) });
  benches.push(b);
  const made = kit({ dir: import.meta.dir, core: b.core });
  last = { told: () => (b.events() as { type: string; source?: string; text?: string }[]).filter((e) => e.type === 'stimulus' && String(e.source).startsWith('agent:tutork')).map((e) => String(e.text)), sensors: (made.sensors ?? []) as (() => () => void)[] };
  return Object.fromEntries(made.tools.map((t) => [t.spec.name, (args: unknown) => t.run(args)]));
}
const seen = (habit: string, ok: boolean, place = 'call') => ({ habit, ok, place, said: ok ? 'We are in Spain.' : 'We in Spain.', meant: 'We are in Spain.' });

real('a pitfall of the course is set down by its id alone; a habit of the tutor\'s own must be named once', async () => {
  const t = tools();
  expect(await t.tutor_observe!({ observations: [seen('drop-be', false), seen('drop-be', true)] })).toContain('drop-be: heard 2, wrong 1, right 1 in a row');
  await expect(t.tutor_observe!({ observations: [seen('says-how-for-what', false)] })).rejects.toThrow('has no name yet');
  // A sentence that is merely right is no observation, and a habit does not begin with one.
  await expect(t.tutor_observe!({ observations: [seen('present-simple-statement', true)] })).rejects.toThrow('a right use is set down only for one of those');
  await expect(t.tutor_observe!({ observations: [seen('odd', false)], names: [{ habit: 'odd', topic: 'astrology', title: 't', wrong: 'w', good: 'g' }] })).rejects.toThrow('is no topic of the course');
  await t.tutor_observe!({ observations: [seen('swallows-endings', false)], names: [{ habit: 'swallows-endings', topic: 'plurals', title: 'Final -s is not sounded', wrong: 'two book', good: 'two books' }] });
  const all = await t.tutor_habits!({});
  expect(all).toContain('drop-be (be-present): The verb be is left out');
  expect(all).toContain('swallows-endings (plurals): Final -s is not sounded');
  expect(await t.tutor_habits!({ due: true })).toBe('Nothing is due today.');
});

real('the briefing of a call is the course\'s, with what the tutor gave; a first one says there is nothing yet', async () => {
  const t = tools();
  const text = await t.tutor_briefing!({ name: 'Mika', level: 'A2', minutes: 5, about: ['Lives in Valencia.'], topic: 'past-simple' });
  expect(text).toContain('You are Mika');
  expect(text).toContain('Lives in Valencia.');
  expect(text).toContain('What happened: the past simple');
  expect(text).toContain('Do not turn the talk into an exercise');
  await expect(t.tutor_briefing!({ name: 'Mika', level: 'A2', minutes: 5, topic: 'quantum' })).rejects.toThrow('is no topic of the course');
});

real('the map opens as the learner goes, and mastery is not given on exercises', async () => {
  const t = tools();
  expect((await t.tutor_topics!({ action: 'open' })).split('\n').map((l) => l.split(' ')[0])).toEqual(['be-present']);
  expect(await t.tutor_topics!({ action: 'stand', topic: 'be-present', stands: 'practice', why: '9 of 10 exercises' })).toBe('be-present: practice.');
  expect(await t.tutor_topics!({ action: 'open' })).toContain('present-simple (A1, new)');
  await t.tutor_observe!({ observations: [seen('drop-be', true, 'exercise')] });
  expect(await t.tutor_topics!({ action: 'stand', topic: 'be-present', stands: 'mastered', why: 'all exercises right' })).toContain(`mastery needs ${MASTERY_DAYS}`);
  expect(await t.tutor_topics!({ action: 'open' })).toContain('be-present (A1, practice)');
});

real('exercises are checked as data before a learner sees them', async () => {
  const t = tools();
  const said = await t.tutor_check!({ exercises: [
    { id: 'e1', tests: 'be-present', kind: 'order', prompt: 'p', words: ['we', 'are', 'here'], answers: ['we are here'] },
    { id: 'e2', tests: 'be-present', kind: 'choose', prompt: 'p', options: ['are', 'are'], answer: 0 },
  ] });
  expect(said).toBe('e1: sound\ne2: two options are the same: are');
});

real('a learner who already knows some of it is placed at their level: what lies before is in practice, never mastered, and nothing they showed is taken back', async () => {
  const t = tools();
  await t.tutor_topics!({ action: 'stand', topic: 'be-present', stands: 'practice', why: 'exercises' });
  const said = await t.tutor_topics!({ action: 'place', level: 'A2' });
  expect(said).toContain('Placed at A2: 9 topics of the levels before it taken as in practice, none as mastered.');
  const now = await t.tutor_topics!({ action: 'open' });
  expect(now).toContain('past-simple (A2, new)');
  expect(now).toContain('be-present (A1, practice)');
  expect(now).not.toContain('present-perfect');
  expect(await t.tutor_topics!({ action: 'place', level: 'A2' })).toContain('0 topics');
  await expect(t.tutor_topics!({ action: 'place', level: 'C2' })).rejects.toThrow('is no level of the course');
});

real('the course\'s pitfalls are found by a few words, over every level, before a habit is given an id of the tutor\'s own', async () => {
  const t = tools();
  const found = await t.tutor_topics!({ action: 'pitfalls', query: "didn't understood did" });
  expect(found.split('\n')[0]).toContain('did-plus-past (past-simple, A2)');
  expect(await t.tutor_topics!({ action: 'pitfalls', query: 'we was angry' })).toContain('was-were (past-simple, A2)');
  expect(await t.tutor_topics!({ action: 'pitfalls', query: 'since two years' })).toContain('since-period (for-since, B1)');
  expect(await t.tutor_topics!({ action: 'pitfalls', query: 'zzzz' })).toContain('No pitfall of the course');
});

real('a set of exercises is made, checked blind and kept for the learner; one solved otherwise is dropped with its reason', async () => {
  const set = [
    { kind: 'choose', prompt: 'We ___ in Spain.', options: ['is', 'are'], answer: 1 },
    { kind: 'fill', prompt: 'My clients ___ from Europe.', answers: ['are'] },
    { kind: 'mend', prompt: 'Исправь', wrong: 'The database big.', answers: ['The database is big.'] },
  ];
  const asked: string[] = [];
  const t = tools((system, prompt) => {
    asked.push(system);
    if (system.startsWith('You write exercises')) { expect(prompt).toContain('Works with databases.'); return JSON.stringify(set); }
    return JSON.stringify((JSON.parse(prompt) as { id: string }[]).map((e, i) => ({ id: e.id, answer: ['are', 'were', 'The database is big.'][i] })));
  });
  const said = await t.tutor_exercises!({ tests: 'be-present', level: 'A2', count: 3, about: ['Works with databases.'] });
  expect(said).toContain('Asked for 3, kept 2');
  expect(said).toContain('solved blind as "were", and the key says "are"');
  expect(said).toContain('2 now wait for the learner on be-present.');
  expect(asked[0]).toContain('learner of English whose own language is Russian, at level A2');
  // The tutor is shown what was kept, with the keys, to give to the learner itself.
  expect(said).toContain('(choose): We ___ in Spain. [is / are]   key: are');
  const ids = [...said.matchAll(/^- (\S+) \(/gm)].map((m) => m[1]!);
  expect(ids).toHaveLength(2);
  // And the answers come back by id: checked with no model, and set down.
  const checked = await t.tutor_answer!({ answers: [{ exercise: ids[0], given: 'is' }, { exercise: ids[1], given: 'The database is big' }, { exercise: 'nope', given: 'x' }] });
  expect(checked.split('\n')).toEqual([`${ids[0]}: wrong; the key: are`, `${ids[1]}: right`, 'nope: no exercise of this id was made']);
  // One was answered wrong and one right; a new set on the same thing withdraws nothing that was answered, and would withdraw what still waited.
  const again = await t.tutor_exercises!({ tests: 'be-present', level: 'A2', count: 3, about: ['Works with databases.'] });
  expect(again).toContain('2 now wait for the learner on be-present.');
  expect(again).not.toContain('are withdrawn');
  const third = await t.tutor_exercises!({ tests: 'be-present', level: 'A2', count: 3, about: ['Works with databases.'] });
  expect(third).toContain('The 2 that still waited on be-present from before are withdrawn.');
  expect(third).toContain('2 now wait for the learner on be-present.');
  await expect(t.tutor_exercises!({ tests: 'alchemy', level: 'A2' })).rejects.toThrow('is no topic of the course');
});

real('an answer to an exercise on a habit is an observation of that habit, in an exercise and not in free speech', async () => {
  const t = tools((system, prompt) => (system.startsWith('You write exercises')
    ? JSON.stringify([{ kind: 'fill', prompt: 'We ___ in Spain last year.', answers: ['were'] }, { kind: 'fill', prompt: 'The talks ___ easy.', answers: ['were'] }, { kind: 'fill', prompt: 'They ___ late.', answers: ['were'] }])
    : JSON.stringify((JSON.parse(prompt) as { id: string }[]).map((e) => ({ id: e.id, answer: 'were' })))));
  const said = await t.tutor_exercises!({ tests: 'was-were', level: 'A2', count: 3 });
  const ids = [...said.matchAll(/^- (\S+) \(/gm)].map((m) => m[1]!);
  const checked = await t.tutor_answer!({ answers: [{ exercise: ids[0], given: 'was' }, { exercise: ids[1], given: 'were' }, { exercise: ids[2], given: 'have been' }] });
  expect(checked).toContain(`${ids[2]}: not in the key (were): judge it yourself`);
  expect(await t.tutor_habits!({})).toContain('was-were (past-simple): Was used for we/you/they');
  // A typed answer the key does not hold is the tutor's to judge, so only the right one was set down here.
  expect(checked).toContain(`${ids[0]}: not in the key (were): judge it yourself`);
  expect(await t.tutor_habits!({})).toContain('heard 1, wrong 0, right 1 in a row');
});

const LESSON = { title: 'Was и were', blocks: [
  { kind: 'explain', text: 'В прошедшем времени у глагола be две формы.' },
  { kind: 'forms', head: ['кто', 'форма'], rows: [['I, he, she, it', 'was'], ['we, you, they', 'were']] },
  { kind: 'example', text: 'We were in Valencia last week.', mark: 'were', gloss: 'Мы были в Валенсии на прошлой неделе.' },
  { kind: 'contrast', wrong: 'We was very angry.', right: 'We were very angry.', why: 'После we всегда were.' },
  { kind: 'hint', text: 'Один человек — was, несколько — were.' },
] };

real('a lesson is made with the learner\'s own errors in it, read through by a second request, kept, and the topic stands as explained', async () => {
  const asked: { system: string; prompt: string }[] = [];
  const t = tools((system, prompt) => { asked.push({ system, prompt }); return system.startsWith('You write one short lesson') ? JSON.stringify(LESSON) : '[]'; });
  await t.tutor_topics!({ action: 'place', level: 'A2' });
  await t.tutor_observe!({ observations: [{ habit: 'was-were', ok: false, place: 'chat', said: 'We was talking', meant: 'We were talking' }] });
  const said = await t.tutor_lesson!({ topic: 'past-simple', level: 'A2', about: ['Conferences.'] });
  expect(said).toContain('read through with nothing found; past-simple stands as explained');
  expect(said).toContain('# Was и were');
  expect(said).toContain('• We **were** in Valencia last week. — Мы были в Валенсии на прошлой неделе.');
  expect(said).toContain('✗ We was very angry.\n✓ We were very angry.');
  expect(asked[0]!.system).toContain('are in Russian, whatever the level');
  expect(asked[0]!.system).toContain('This is a card on ONE pattern');
  expect(asked[0]!.prompt).toContain("this learner's own, heard wrong 1 time");
  // The learner's own sentence is given to the writer, for the lesson's contrasts.
  expect(asked[0]!.prompt).toContain('"We was talking" for "We were talking"');
  expect(asked[1]!.system).toContain('You check a language lesson');
  expect(await t.tutor_topics!({ action: 'open' })).toContain('past-simple (A2, explained)');
});

real('a lesson in which the second reading finds a mistake is not kept, and the tutor is told what was found', async () => {
  const t = tools((system) => (system.startsWith('You write one short lesson') ? JSON.stringify(LESSON) : JSON.stringify([{ where: 'После we всегда were.', why: 'In the present it is are.' }])));
  const said = await t.tutor_lesson!({ topic: 'past-simple', level: 'A2' });
  expect(said).toContain('Not kept: a second reading found a mistake in it.');
  expect(said).toContain('"После we всегда were.": In the present it is are.');
  expect(await t.tutor_topics!({ action: 'open' })).not.toContain('explained');
  const broken = tools(() => JSON.stringify({ title: 't', blocks: [{ kind: 'example', text: 'We were late.', mark: 'was' }] }));
  expect(await broken.tutor_lesson!({ topic: 'past-simple', level: 'A2' })).toContain('not sound as data (block 1: the marked part "was" is not in the example)');
});

real('through the door a call begins with the briefing the tutor prepared, and a call that ended is told to the tutor once', async () => {
  const port = 39000 + Math.floor(Math.random() * 900);
  const t = tools(undefined, { door_port: String(port), door_key: 'k1' });
  const close = last.sensors[0]!();
  try {
    const at = `http://127.0.0.1:${port}`, auth = { authorization: 'Bearer k1' };
    expect((await fetch(`${at}/briefing`)).status).toBe(401);
    expect((await fetch(`${at}/briefing`, { headers: auth })).status).toBe(404);
    await t.tutor_briefing!({ name: 'Mika', level: 'A2', minutes: 5 });
    expect(await (await fetch(`${at}/briefing`, { headers: auth })).text()).toContain('You are Mika');
    const call = { session: 'live_1', minutes: 4, turns: [{ who: 'tutor', text: 'How was your week?' }, { who: 'learner', text: 'We was in Spain.' }] };
    const post = () => fetch(`${at}/call`, { method: 'POST', headers: { ...auth, 'content-type': 'application/json' }, body: JSON.stringify(call) });
    expect(await (await post()).json()).toEqual({ taken: true });
    expect(await (await post()).json()).toEqual({ taken: true });
    expect(last.told()).toHaveLength(1);
    expect(last.told()[0]).toContain('A voice call with your learner has ended: 4 minutes, session live_1.');
    expect(last.told()[0]).toContain('You: How was your week?\nLearner: We was in Spain.');
    expect((await fetch(`${at}/call`, { method: 'POST', headers: auth, body: JSON.stringify({ session: 's', turns: [{ who: 'tutor', text: 'Hi' }] }) })).status).toBe(400);
    // A question in the middle of a call is answered from the agent's own memory, or with nothing when that cannot be asked: never with an error the call would stall on.
    await t.tutor_observe!({ observations: [{ habit: 'was-were', ok: false, place: 'call', said: 'We was in Valencia two weeks', meant: 'We were in Valencia for two weeks' }] });
    const ask = async (said: string) => ((await (await fetch(`${at}/recall`, { method: 'POST', headers: auth, body: JSON.stringify({ said }) })).json()) as { found: string }).found;
    expect(await ask('what did I say about Valencia?')).toMatch(/^On \d{4}-\d\d-\d\d they said "We was in Valencia two weeks" \(meant: "We were in Valencia for two weeks"\)\.$/);
    expect(await ask('and about my grandmother?')).toBe('');
  } finally { close(); }
});

real('through the door an application meets a learner, shows the day the tutor set, takes answers and the chat', async () => {
  const port = 39000 + Math.floor(Math.random() * 900);
  const SET = [{ kind: 'choose', prompt: 'We ___ late.', options: ['was', 'were'], answer: 1 }, { kind: 'fill', prompt: 'They ___ at home.', answers: ['were'] }, { kind: 'fill', prompt: 'I ___ tired.', answers: ['was'] }];
  const model = (system: string, prompt: string) => (system.startsWith('You write one short lesson') ? JSON.stringify(LESSON) : system.startsWith('You check a language lesson') ? '[]' : system.startsWith('You write exercises') ? JSON.stringify(SET)
    : JSON.stringify((JSON.parse(prompt) as { id: string }[]).map((e, n) => ({ id: e.id, answer: ['were', 'were', 'was'][n] }))));
  const t = tools(model, { door_port: String(port), door_key: 'k1' });
  const close = last.sensors[0]!();
  try {
    const at = `http://127.0.0.1:${port}`, auth = { authorization: 'Bearer k1', 'content-type': 'application/json' };
    const get = async (path: string) => (await fetch(at + path, { headers: auth })).json() as Promise<Record<string, any>>;
    const post = async (path: string, body: unknown) => { const r = await fetch(at + path, { method: 'POST', headers: auth, body: JSON.stringify(body) }); return { status: r.status, ...(await r.json() as Record<string, any>) }; };
    expect(await get('/course')).toMatchObject({ id: 'english-ru', levels: ['A1', 'A2', 'B1'] });
    expect((await get('/course')).pairs.map((p: { id: string; native: string }) => [p.id, p.native])).toEqual([['english-ru', 'ru'], ['english-uk', 'uk']]);
    expect(await get('/today')).toEqual({ met: false });
    const test = (await get('/placement')).items as { id: string; level: string; options: string[]; answer: number }[];
    expect(test).toHaveLength(15);
    // All of A1 right but one, which is picked wrong; of A2 nothing is known.
    const slip = test.find((i) => i.level === 'A1')!;
    const answers = Object.fromEntries(test.map((i) => [i.id, i.level !== 'A1' ? null : i === slip ? 1 - i.answer : i.answer]));
    expect(await post('/meet', { name: 'Anton', answers, aims: 'Talks at work', minutes: 20, days: 4 })).toMatchObject({ status: 200, level: 'A2', right: 4, of: 15 });
    expect(await post('/meet', { name: 'Anton', level: 'B1' })).toMatchObject({ level: 'A2', already: true });
    expect(last.told()).toHaveLength(1);
    expect(last.told()[0]).toContain('A new learner has come to you through the application. Name: Anton.');
    expect(last.told()[0]).toContain(`Level: A2, by the placement test: 4 of 15 right (A1: 4/5, A2: 0/5, B1: 0/5). They chose the wrong form in: ${slip.id};`);
    expect(last.told()[0]).toContain('sessions of about 20 minutes, 4 days a week, with a talk by voice');
    expect(await t.tutor_habits!({})).toContain(slip.id);
    expect(await t.tutor_topics!({ action: 'open' })).toContain('past-simple (A2, new)');
    expect(await get('/today')).toMatchObject({ met: true, name: 'Anton', level: 'A2', note: null, units: [] });

    await expect(t.tutor_today!({ note: 'Hi', units: [{ kind: 'lesson', lesson: 'nothing' }] })).rejects.toThrow('make it with tutor_lesson first');
    await expect(t.tutor_today!({ note: 'Hi', units: [{ kind: 'exercises', on: 'past-simple' }] })).rejects.toThrow('make them with tutor_exercises first');
    const lessonId = /Kept as ([A-Za-z0-9_-]+),/.exec(await t.tutor_lesson!({ topic: 'past-simple', level: 'A2' }))![1]!;
    await t.tutor_exercises!({ tests: 'past-simple', level: 'A2' });
    expect(await t.tutor_today!({ note: 'Сегодня was и were.', units: [{ kind: 'lesson', lesson: lessonId }, { kind: 'exercises', on: 'past-simple' }, { kind: 'talk', minutes: 5, subject: 'Прошлые выходные', scene: 'weekend' }] })).toContain('No briefing is prepared for the talk yet');
    await expect(t.tutor_today!({ note: 'Hi', units: [{ kind: 'talk', minutes: 5, subject: 'x', scene: 'moon' }] })).rejects.toThrow('a talk has a scene, one of: hello, home');
    const day = await get('/today');
    expect(day).toMatchObject({ note: 'Сегодня was и were.', briefed: false });
    expect(day.units.map((u: { kind: string }) => u.kind)).toEqual(['lesson', 'exercises', 'talk']);
    expect(day.units[2]).toEqual({ kind: 'talk', minutes: 5, subject: 'Прошлые выходные', scene: 'weekend' });
    expect(day.units[0].lesson.blocks.length).toBeGreaterThan(0);
    const set = day.units[1].exercises as { id: string; kind: string; options?: string[]; answer?: number; answers?: string[] }[];
    expect(day.units[1].title).toBe('What happened: the past simple');
    expect(set.length).toBeGreaterThan(1);

    const choose = set.find((e) => e.kind === 'choose')!, fill = set.find((e) => e.kind === 'fill')!;
    expect(await post('/answer', { exercise: choose.id, given: choose.answer })).toMatchObject({ verdict: 'right' });
    expect(await post('/answer', { exercise: fill.id, given: 'zzz' })).toMatchObject({ verdict: 'ask', expected: fill.answers![0] });
    expect(await post('/answer', { exercise: 'none', given: 1 })).toMatchObject({ status: 400 });
    expect((await get('/today')).units[1].exercises).toHaveLength(set.length - 2);
    const told = last.told().length;
    expect(await post('/done', {})).toMatchObject({ told: true, answers: 2 });
    expect(last.told()).toHaveLength(told + 1);
    expect(last.told().at(-1)).toContain('Answers today: 2; right 1, wrong 0, yours to judge 1.');
    expect(last.told().at(-1)).toContain(`- ${fill.id} (past-simple, yours to judge)`);
    expect(last.told().at(-1)).toContain('they gave "zzz"');

    expect(await post('/say', { text: 'I goed home.' })).toMatchObject({ taken: true });
    expect(last.told().at(-1)).toContain("Your learner wrote to you in the application's chat:\n\nI goed home.");
    expect(await t.tutor_tell!({ text: 'Почти: I went home.' })).toContain('in their chat');
    expect((await get('/chat')).lines.map((l: { n: number; who: string; text: string }) => [l.n, l.who, l.text])).toEqual([[1, 'learner', 'I goed home.'], [2, 'tutor', 'Почти: I went home.']]);

    const path = await get('/path');
    expect(path.topics).toHaveLength(30);
    expect(path.topics.find((x: { id: string }) => x.id === 'be-present').stands).toBe('practice');
    expect(path.topics.find((x: { id: string }) => x.id === 'past-simple').stands).toBe('explained');
    expect(path.habits.map((h: { habit: string }) => h.habit)).toContain(slip.id);
  } finally { close(); }
});

real('a learner who chose another pair of languages follows that course from the meeting on', async () => {
  const port = 39000 + Math.floor(Math.random() * 900);
  const asked: { system: string }[] = [];
  const t = tools((system) => { asked.push({ system }); return system.startsWith('You write one short lesson') ? JSON.stringify(LESSON) : '[]'; }, { door_port: String(port), door_key: 'k1' });
  const close = last.sensors[0]!();
  try {
    const at = `http://127.0.0.1:${port}`, auth = { authorization: 'Bearer k1', 'content-type': 'application/json' };
    expect((await (await fetch(`${at}/placement?course=english-uk`, { headers: auth })).json() as { course: string }).course).toBe('english-uk');
    expect((await fetch(`${at}/meet`, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'x', course: 'klingon', level: 'A1' }) })).status).toBe(400);
    const met = await (await fetch(`${at}/meet`, { method: 'POST', headers: auth, body: JSON.stringify({ name: 'Оля', course: 'english-uk', level: 'A1' }) })).json() as { level: string };
    expect(met.level).toBe('A1');
    expect(last.told()[0]).toContain('Their own language is Ukrainian');
    expect(await (await fetch(`${at}/course`, { headers: auth })).json()).toMatchObject({ id: 'english-uk', native: 'uk' });
    await t.tutor_lesson!({ topic: 'be-present', level: 'A1', habit: 'drop-be', talk: 'my family' });
    expect(asked[0]!.system).toContain('whose own language is Ukrainian');
    expect(await t.tutor_briefing!({ name: 'Mika', level: 'A1', minutes: 5 })).toContain('- Native language: Ukrainian');
  } finally { close(); }
});

real('where the owner set no door, there is none', () => {
  tools();
  expect(last.sensors).toEqual([]);
});
