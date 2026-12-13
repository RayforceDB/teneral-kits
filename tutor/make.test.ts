import { expect, test } from 'bun:test';
import { make, type Ask, type Wanted } from './make';

const wanted: Wanted = { tests: 'be-present', what: 'To be in the present: am, is, are', level: 'A2', teaches: 'English', native: 'Russian', count: 4, about: ['Works with databases.'] };
const set = [
  { kind: 'choose', prompt: 'We ___ in Spain.', options: ['is', 'are', 'am'], answer: 1 },
  { kind: 'fill', prompt: 'My clients ___ from Europe.', answers: ['are'] },
  { kind: 'order', prompt: 'Мы в Испании', words: ['Spain', 'we', 'in', 'are', 'is'], answers: ['we are in Spain'] },
  { kind: 'mend', prompt: 'Исправь', wrong: 'The database big.', answers: ['The database is big.'] },
];
/** A model that makes `made` and solves with `answers`, by the order of the exercises. */
const model = (made: unknown[], answers: unknown[]): { ask: Ask; asked: { system: string; prompt: string }[] } => {
  const asked: { system: string; prompt: string }[] = [];
  return { asked, ask: async (a) => {
    asked.push(a);
    if (a.system.startsWith('You write exercises')) return `Here you are:\n\`\`\`json\n${JSON.stringify(made)}\n\`\`\``;
    const seen = JSON.parse(a.prompt) as { id: string }[];
    return JSON.stringify(seen.map((s, i) => ({ id: s.id, answer: answers[i] })));
  } };
};

test('a set is asked for by one request and solved blind by a second that never sees a key', async () => {
  const m = model(set, ['are', 'are', 'We are in Spain.', 'the database is big']);
  const made = await make(m.ask, wanted, 't1');
  expect(made.kept.map((e) => e.id)).toEqual(['be-present-t1-1', 'be-present-t1-2', 'be-present-t1-3', 'be-present-t1-4']);
  expect(made.kept.every((e) => e.tests === 'be-present')).toBe(true);
  expect(made.dropped).toEqual([]);
  expect(m.asked).toHaveLength(2);
  expect(m.asked[0]!.prompt).toContain('Works with databases.');
  const shown = m.asked[1]!.prompt;
  expect(shown).not.toContain('"answer"');
  expect(shown).not.toContain('"answers"');
  // The tiles are shown in an order that does not give the sentence away.
  expect(JSON.parse(shown)[2].words).toEqual(['are', 'in', 'is', 'Spain', 'we']);
});

test('an exercise the blind solver answers otherwise is not kept, and why is said', async () => {
  const made = await make(model(set, ['are', 'were', 'we are in Spain', 'The database is big.']).ask, wanted, 't2');
  expect(made.kept.map((e) => e.kind)).toEqual(['choose', 'order', 'mend']);
  expect(made.dropped).toEqual([{ id: 'be-present-t2-2', why: 'solved blind as "were", and the key says "are"' }]);
});

test('an exercise that is not sound as data never reaches the solver, and an open kind is not made this way', async () => {
  const broken = [{ kind: 'choose', prompt: 'p', options: ['are', 'are'], answer: 0 }, { kind: 'free', prompt: 'Tell me about your week' }, set[1]];
  const m = model(broken, ['are']);
  const made = await make(m.ask, wanted, 't3');
  expect(made.kept.map((e) => e.id)).toEqual(['be-present-t3-3']);
  expect(made.dropped.map((d) => d.why)).toEqual(['two options are the same: are', 'not a kind that is checked against a key: free']);
  expect(JSON.parse(m.asked[1]!.prompt)).toHaveLength(1);
});

test('a reply that holds no list is a failure that says so', async () => {
  await expect(make(async () => 'I cannot do that.', wanted, 't4')).rejects.toThrow('the model gave no list');
});

test('a choice is solved by the words of its option: a number would be read from 0 by one model and from 1 by the next', async () => {
  const made = await make(model([set[0]], ['Are']).ask, wanted, 't5');
  expect(made.kept).toHaveLength(1);
  const numbered = await make(model([set[0]], [2]).ask, wanted, 't6');
  expect(numbered.dropped).toEqual([{ id: 'be-present-t6-1', why: 'solved blind as 2, and the key says "are"' }]);
});
