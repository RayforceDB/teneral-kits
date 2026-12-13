import { expect, test } from 'bun:test';
import { faultsOfExercise, faultsOfLesson, type Exercise, type Lesson } from './shapes';

const base = { id: 'e1', tests: 'be-present' };

test('a sound exercise of every kind has no faults', () => {
  const sound: Exercise[] = [
    { ...base, kind: 'choose', prompt: 'We ___ in Spain.', options: ['is', 'are', 'am'], answer: 1 },
    { ...base, kind: 'fill', prompt: 'We ___ in Spain.', answers: ['are', "'re"] },
    { ...base, kind: 'match', prompt: 'Match', left: ['I', 'we'], right: ['am', 'are'] },
    { ...base, kind: 'order', prompt: '…потому что мы в Испании', words: ['Spain', 'because', 'we', 'in', 'are'], answers: ['because we are in Spain'] },
    { ...base, kind: 'mend', prompt: 'Mend it', wrong: 'We in Spain.', answers: ['We are in Spain.'] },
    { ...base, kind: 'translate', prompt: 'Translate', from: 'Мы в Испании.', reference: 'We are in Spain.' },
    { ...base, kind: 'free', prompt: 'Where are you this week, and why?' },
  ];
  for (const e of sound) expect([e.kind, faultsOfExercise(e)]).toEqual([e.kind, []]);
});

test('a choice whose key is not one answer is refused', () => {
  expect(faultsOfExercise({ ...base, kind: 'choose', prompt: 'p', options: ['are', 'are', 'is'], answer: 0 })).toContain('two options are the same: are');
  expect(faultsOfExercise({ ...base, kind: 'choose', prompt: 'p', options: ['is', 'are'], answer: 2 })).toContain('the answer is not one of the options');
  expect(faultsOfExercise({ ...base, kind: 'choose', prompt: 'p', options: ['is'], answer: 0 })).toContain('a choice needs at least two options');
});

test('a gap is one gap, with an answer', () => {
  expect(faultsOfExercise({ ...base, kind: 'fill', prompt: 'We are in Spain.', answers: ['are'] })).toContain('the prompt has no gap (___)');
  expect(faultsOfExercise({ ...base, kind: 'fill', prompt: '___ are ___', answers: ['we'] })).toContain('the prompt has more than one gap');
  expect(faultsOfExercise({ ...base, kind: 'fill', prompt: 'We ___', answers: [' '] })).toContain('an answer is empty');
});

test('the words to order are exactly the words of every answer', () => {
  expect(faultsOfExercise({ ...base, kind: 'order', prompt: 'p', words: ['we', 'are', 'here', 'is'], answers: ['we are here'] })).toEqual([]);
  expect(faultsOfExercise({ ...base, kind: 'order', prompt: 'p', words: ['we', 'here'], answers: ['we are here'] })).toContain('the answer "we are here" cannot be made of the words given');
});

test('a phrase to mend is not already right, and pairs to match are distinct', () => {
  expect(faultsOfExercise({ ...base, kind: 'mend', prompt: 'p', wrong: 'We are in Spain.', answers: ['we are in Spain'] })).toContain('the phrase to mend is already one of the answers');
  expect(faultsOfExercise({ ...base, kind: 'match', prompt: 'p', left: ['I', 'I'], right: ['am', 'are'] })).toContain('two items to match are the same: I');
  expect(faultsOfExercise({ ...base, kind: 'match', prompt: 'p', left: ['I'], right: ['am', 'are'] })).toContain('the two sides to match are not of one length');
});

test('an exercise says what it tests, and an unknown kind is named', () => {
  expect(faultsOfExercise({ id: 'e', tests: '', kind: 'free', prompt: 'p' })).toContain('it does not say which topic or habit it tests');
  expect(faultsOfExercise({ id: 'e', tests: 't', kind: 'crossword', prompt: 'p' } as unknown as Exercise)).toEqual(['unknown kind of exercise: crossword']);
});

test('a lesson is blocks of known kinds with something in them', () => {
  const lesson: Lesson = { id: 'l1', topic: 'be-present', title: 'To be', blocks: [
    { kind: 'explain', text: 'In English a sentence needs a verb.' },
    { kind: 'example', text: 'We are in Spain.', mark: 'are' },
    { kind: 'contrast', right: 'We are in Spain.', wrong: 'We in Spain.' },
    { kind: 'forms', head: ['', 'be'], rows: [['I', 'am'], ['we', 'are']] },
    { kind: 'picture', topic: 'travel', alt: 'A night train' },
  ] };
  expect(faultsOfLesson(lesson)).toEqual([]);
  expect(faultsOfLesson({ ...lesson, blocks: [] })).toContain('a lesson has no blocks');
  expect(faultsOfLesson({ ...lesson, blocks: [{ kind: 'example', text: 'We are in Spain.', mark: 'is' }] })).toContain('block 1: the marked part "is" is not in the example');
  expect(faultsOfLesson({ ...lesson, blocks: [{ kind: 'forms', head: ['a', 'b'], rows: [['x']] }] })).toContain('block 1: a row of the table is not as wide as its head');
  expect(faultsOfLesson({ ...lesson, blocks: [{ kind: 'video' } as never] })).toContain('block 1: unknown kind of block: video');
});
