import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Course } from './course';
import { items, placed, PER_LEVEL } from './placement';

const course = JSON.parse(readFileSync(join(import.meta.dir, 'courses', 'english-ru', 'course.json'), 'utf8')) as Course;

test('the test has a few items of every level, each a pitfall of the course with its right form on one side', () => {
  const all = items(course);
  for (const level of course.levels) expect(all.filter((i) => i.level === level)).toHaveLength(PER_LEVEL);
  expect(new Set(all.map((i) => i.id)).size).toBe(all.length);
  const pitfalls = new Map(course.topics.flatMap((t) => t.pitfalls.map((p) => [p.id, p] as const)));
  for (const i of all) { expect(i.options[i.answer]).toBe(pitfalls.get(i.id)!.right); expect(i.options[1 - i.answer]).toBe(pitfalls.get(i.id)!.wrong); }
  // No item needs a note in brackets to be told right from wrong.
  for (const i of all) expect(i.options.join(' ')).not.toMatch(/[()]/);
  // The right form is not always on the same side, and the test is the same at every look.
  expect(new Set(all.map((i) => i.answer)).size).toBe(2);
  expect(items(course)).toEqual(all);
});

test('a learner begins at the first level they do not hold', () => {
  const all = items(course);
  const answers = (right: (level: string, n: number) => boolean) => { const seen: Record<string, number> = {}; return Object.fromEntries(all.map((i) => { const n = seen[i.level] = (seen[i.level] ?? 0) + 1; return [i.id, right(i.level, n) ? i.answer : 1 - i.answer]; })); };
  expect(placed(course, {}).level).toBe('A1');
  expect(placed(course, answers(() => true))).toMatchObject({ level: 'B1', right: all.length, wrong: [] });
  // One slip in a level still holds it; two do not.
  expect(placed(course, answers((l, n) => l === 'A1' ? n !== 3 : l === 'A2' ? n > 2 : false)).level).toBe('A2');
  // What is known of a later level does not lift a learner over one they do not hold.
  expect(placed(course, answers((l) => l !== 'A1')).level).toBe('A1');
  // "I do not know" is not a right answer.
  expect(placed(course, Object.fromEntries(all.map((i) => [i.id, null])))).toMatchObject({ level: 'A1', right: 0 });
});
