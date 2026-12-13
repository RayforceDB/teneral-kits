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
function tools(model?: (system: string, prompt: string) => string) {
  const b = bench(`tutork${++n}`, {}, { ray: ray(), ...(model ? { model } : {}) });
  benches.push(b);
  const made = kit({ dir: import.meta.dir, core: b.core });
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
