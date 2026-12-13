import { expect, test } from 'bun:test';
import { check } from './check';
import type { Exercise } from './shapes';

const base = { id: 'e1', tests: 'be-present', prompt: 'p' };

test('a choice and a matching are right or wrong on the spot', () => {
  const choose: Exercise = { ...base, kind: 'choose', options: ['is', 'are'], answer: 1 };
  expect(check(choose, 1)).toEqual({ verdict: 'right' });
  expect(check(choose, 0)).toEqual({ verdict: 'wrong', expected: 'are' });
  const match: Exercise = { ...base, kind: 'match', left: ['I', 'we'], right: ['am', 'are'] };
  expect(check(match, ['am', 'are'])).toEqual({ verdict: 'right' });
  expect(check(match, ['are', 'am']).verdict).toBe('wrong');
});

test('what was typed is read without regard to case, spaces, the last full stop and the kind of apostrophe', () => {
  const fill: Exercise = { ...base, kind: 'fill', prompt: 'We ___ here', answers: ['are', "aren't"] };
  expect(check(fill, '  ARE ').verdict).toBe('right');
  expect(check(fill, 'aren’t').verdict).toBe('right');
  const mend: Exercise = { ...base, kind: 'mend', wrong: 'We in Spain.', answers: ['We are in Spain.'] };
  expect(check(mend, 'we are  in spain').verdict).toBe('right');
});

test('a typed answer the key does not hold is not called wrong: the tutor is asked', () => {
  // Calling a right answer wrong is worse than a few seconds' wait.
  const fill: Exercise = { ...base, kind: 'fill', prompt: 'We ___ here', answers: ['are'] };
  expect(check(fill, 'were')).toEqual({ verdict: 'ask', expected: 'are' });
  const mend: Exercise = { ...base, kind: 'mend', wrong: 'We in Spain.', answers: ['We are in Spain.'] };
  expect(check(mend, "We're in Spain").verdict).toBe('ask');
  expect(check(fill, '   ')).toEqual({ verdict: 'wrong', expected: 'are' });
});

test('tiles in an order the key does not hold are wrong, and the key is shown', () => {
  const order: Exercise = { ...base, kind: 'order', words: ['Spain', 'because', 'is', 'we', 'in', 'are'], answers: ['because we are in Spain'] };
  expect(check(order, ['because', 'we', 'are', 'in', 'Spain'])).toEqual({ verdict: 'right' });
  expect(check(order, ['because', 'we', 'is', 'in', 'Spain'])).toEqual({ verdict: 'wrong', expected: 'because we are in Spain' });
});

test('an open exercise is always the tutor\'s to judge', () => {
  expect(check({ ...base, kind: 'translate', from: 'Мы в Испании.', reference: 'We are in Spain.' }, 'We are in Spain.')).toEqual({ verdict: 'ask', expected: 'We are in Spain.' });
  expect(check({ ...base, kind: 'free' }, 'I am at home because it rains.')).toEqual({ verdict: 'ask' });
});

test('an answer of the wrong shape is wrong, not a crash', () => {
  expect(check({ ...base, kind: 'choose', options: ['is', 'are'], answer: 1 }, 'are').verdict).toBe('wrong');
  expect(check({ ...base, kind: 'match', left: ['I', 'we'], right: ['am', 'are'] }, 'am').verdict).toBe('wrong');
});

test('an answer to a gap that is known to be wrong needs nobody\'s judgement', () => {
  const fill: Exercise = { ...base, kind: 'fill', prompt: 'You ___ busy yesterday.', answers: ['were'], wrongs: ['was'] };
  expect(check(fill, 'Was')).toEqual({ verdict: 'wrong', expected: 'were' });
  expect(check(fill, 'have been').verdict).toBe('ask');
});
