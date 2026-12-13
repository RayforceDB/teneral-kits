import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { faultsOfCourse, inOrder, open, type Course } from './course';

const course = (topics: Course['topics']): Course => ({ id: 'c', subject: 'English', teaches: 'en', native: 'ru', levels: ['A1', 'A2'], topics });
const topic = (id: string, level: string, needs: string[] = []) => ({ id, level, title: id, covers: ['x'], needs, mastered: 'uses it freely', pitfalls: [] });

test('a sound course has no faults', () => {
  expect(faultsOfCourse(course([topic('be', 'A1'), topic('past', 'A2', ['be'])]))).toEqual([]);
});

test('a topic needs only topics that exist, of its own level or an earlier one, and not in a circle', () => {
  expect(faultsOfCourse(course([topic('be', 'A1', ['ghost'])]))).toContain('be needs ghost, which is no topic of the course');
  expect(faultsOfCourse(course([topic('be', 'A1', ['past']), topic('past', 'A2')]))).toContain('be (A1) needs past, which is of a later level (A2)');
  expect(faultsOfCourse(course([topic('a', 'A1', ['b']), topic('b', 'A1', ['a'])]))).toContain('the topics need each other in a circle: a, b');
  expect(faultsOfCourse(course([topic('a', 'B7')]))).toContain('a is of the level B7, which the course does not have');
  expect(faultsOfCourse(course([topic('a', 'A1'), topic('a', 'A1')]))).toContain('two topics have the id a');
});

test('a pitfall has an id of its own in the whole course, a wrong form and a right one', () => {
  const a = { ...topic('a', 'A1'), pitfalls: [{ id: 'drop-be', title: 't', wrong: 'We in Spain', right: 'We are in Spain' }] };
  const b = { ...topic('b', 'A1'), pitfalls: [{ id: 'drop-be', title: 't', wrong: 'x', right: 'x' }] };
  const faults = faultsOfCourse(course([a, b]));
  expect(faults).toContain('two pitfalls have the id drop-be');
  expect(faults).toContain('the pitfall drop-be of b has the same wrong and right form');
});

test('the topics come in an order one can learn them in: by level, each after what it needs', () => {
  const c = course([topic('past', 'A2', ['be']), topic('there', 'A1', ['be']), topic('be', 'A1')]);
  expect(inOrder(c).map((t) => t.id)).toEqual(['be', 'there', 'past']);
});

test('what is open to a learner is what they have not mastered and whose needs they have at least in practice', () => {
  const c = course([topic('be', 'A1'), topic('there', 'A1', ['be']), topic('past', 'A2', ['be']), topic('perfect', 'A2', ['past'])]);
  expect(open(c, {}).map((t) => t.id)).toEqual(['be']);
  expect(open(c, { be: 'explained' }).map((t) => t.id)).toEqual(['be']);
  expect(open(c, { be: 'practice' }).map((t) => t.id)).toEqual(['be', 'there', 'past']);
  expect(open(c, { be: 'mastered', past: 'practice' }).map((t) => t.id)).toEqual(['there', 'past', 'perfect']);
});

test('the English course for Russian speakers is sound, and every level has topics', () => {
  const english = JSON.parse(readFileSync(join(import.meta.dir, 'courses', 'english-ru', 'course.json'), 'utf8')) as Course;
  expect(faultsOfCourse(english)).toEqual([]);
  for (const level of english.levels) expect([level, english.topics.some((t) => t.level === level)]).toEqual([level, true]);
  expect(english.topics.flatMap((t) => t.pitfalls).length).toBeGreaterThan(20);
});
