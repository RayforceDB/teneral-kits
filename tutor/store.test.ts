import { afterEach, expect, test } from 'bun:test';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { LAYOUT, store } from './store';

// The tutor's tables over the body's real core and a real database, from a checkout of the species
// (TENERAL_DIR, or ../teneral beside this repository). Without a database library to load they are skipped.

const TENERAL = process.env.TENERAL_DIR ?? join(import.meta.dir, '..', '..', 'teneral');
const { bench } = await import(join(TENERAL, 'test', 'body', 'kit-bench.ts'));
const { library, ray } = await import(join(TENERAL, 'test', 'brain', 'rayforce.ts'));
const real = test.skipIf(library === null);
const benches: { dispose: () => void; dir: string }[] = [];
afterEach(() => { for (const b of benches.splice(0)) { b.dispose(); rmSync(b.dir, { recursive: true, force: true }); } });
let n = 0;
/** A tutor's store with a clock the test holds: every insert is of the day the clock says. */
function made() {
  const b = bench(`tutor${++n}`, {}, { ray: ray() });
  benches.push(b);
  return store(b.core.db(LAYOUT));
}
const be = { habit: 'drop-be', topic: 'be-present', title: 'The verb be is left out', wrong: 'We in Spain.', good: 'We are in Spain.' };
const heard = (habit: string, ok: boolean, place: 'call' | 'exercise' | 'chat' = 'call') => ({ habit, ok, place, said: ok ? 'right' : 'wrong', meant: 'right' });

real('a habit is told with what it is, how often it was heard and wrong, and how many right uses in a row it has since the last wrong one', () => {
  const s = made();
  s.name(be);
  s.name({ habit: 'was-were', topic: 'past-simple', title: 'Was for we', wrong: 'We was', good: 'We were' });
  s.observe([heard('drop-be', false), heard('drop-be', true), heard('drop-be', false), heard('drop-be', true), heard('drop-be', true)]);
  s.observe([heard('was-were', false)]);
  const all = Object.fromEntries(s.habits().map((h) => [h.habit, h]));
  expect(all['drop-be']).toMatchObject({ title: 'The verb be is left out', topic: 'be-present', good: 'We are in Spain.', seen: 5, wrongs: 2, streak: 2 });
  expect(all['was-were']).toMatchObject({ seen: 1, wrongs: 1, streak: 0 });
});

real('a wrong use makes a habit due the next day, and each right use in a row doubles the wait', () => {
  const s = made();
  s.name(be);
  const today = new Date().toISOString().slice(0, 10);
  const plus = (days: number) => new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10);
  s.observe([heard('drop-be', false)]);
  expect(s.habits()[0]).toMatchObject({ streak: 0, last: today, due: plus(1) });
  expect(s.due(today)).toEqual([]);
  expect(s.due(plus(1)).map((h) => h.habit)).toEqual(['drop-be']);
  s.observe([heard('drop-be', true), heard('drop-be', true), heard('drop-be', true)]);
  expect(s.habits()[0]).toMatchObject({ streak: 3, due: plus(8) });
  expect(s.due(plus(7))).toEqual([]);
  s.observe([heard('drop-be', false)]);
  expect(s.habits()[0]).toMatchObject({ streak: 0, due: plus(1) });
});

real('the most pressing habits come first, and no more than were asked for', () => {
  const s = made();
  for (const habit of ['a', 'b', 'c']) s.name({ habit, topic: 't', title: habit, wrong: 'w', good: 'g' });
  s.observe([heard('a', true), heard('b', false), heard('b', false), heard('c', false)]);
  const tomorrow = new Date(Date.now() + 86_400_000).toISOString().slice(0, 10);
  expect(s.due(tomorrow).map((h) => h.habit)).toEqual(['b', 'c']);
  expect(s.due(tomorrow, 1).map((h) => h.habit)).toEqual(['b']);
});

real('a habit said again stands in its newer wording, and one never named is still counted', () => {
  const s = made();
  s.name(be);
  s.name({ ...be, title: 'Be is dropped after we and they' });
  s.observe([heard('drop-be', false), heard('unnamed', false)]);
  const all = Object.fromEntries(s.habits().map((h) => [h.habit, h]));
  expect(all['drop-be']!.title).toBe('Be is dropped after we and they');
  expect(all['unnamed']).toMatchObject({ title: '', seen: 1 });
});

real('where the learner stands with a topic is the last that was set down, and answers are kept', () => {
  const s = made();
  s.stands('be-present', 'explained', 'lesson l1');
  s.stands('past-simple', 'explained', 'lesson l2');
  s.stands('be-present', 'practice', '8 of 10 exercises');
  expect(s.standing()).toEqual({ 'be-present': 'practice', 'past-simple': 'explained' });
  s.answered({ exercise: 'e1', tests: 'be-present', kind: 'order', verdict: 'right', given: 'because we are in Spain' });
});

real('the evidence of mastery is right use in free speech: an exercise does not count, and a day with a wrong use does not', () => {
  const s = made();
  s.name(be);
  expect(s.rightDays('be-present')).toBe(0);
  s.observe([heard('drop-be', true, 'exercise')]);
  expect(s.rightDays('be-present')).toBe(0);
  s.observe([heard('drop-be', true, 'call'), heard('drop-be', true, 'chat')]);
  expect(s.rightDays('be-present')).toBe(1);
  s.observe([heard('drop-be', false, 'call')]);
  expect(s.rightDays('be-present')).toBe(0);
});

real('a call listens for what is due and, after it, for what was last wrong and not got right since', () => {
  const s = made();
  for (const habit of ['a', 'b', 'c']) s.name({ habit, topic: 't', title: habit, wrong: 'w', good: 'g' });
  s.observe([heard('a', false), heard('b', false), heard('b', true), heard('c', false), heard('c', false)]);
  const today = new Date().toISOString().slice(0, 10);
  expect(s.due(today)).toEqual([]);
  expect(s.focus(today).map((h) => h.habit)).toEqual(['c', 'a']);
  expect(s.focus(today, 1).map((h) => h.habit)).toEqual(['c']);
});
