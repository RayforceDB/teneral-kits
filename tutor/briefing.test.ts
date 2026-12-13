import { expect, test } from 'bun:test';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { briefing, type Call } from './briefing';

const template = readFileSync(join(import.meta.dir, 'courses', 'english-ru', 'briefing.md'), 'utf8');
const call: Call = {
  name: 'Mika', level: 'A2', minutes: 5, mode: 'free', native: 'stuck',
  about: ['Lives in Valencia, works with databases.', 'Asked to be corrected gently.'],
  focus: [{ title: 'The verb be is left out', wrong: 'We in Spain.', right: 'We are in Spain.' }],
  topic: 'What happened: the past simple',
  returns: ['The train to Valencia they missed last week: how did it end?'],
};

test('a briefing holds who the learner is, today\'s habits, the topic and what to come back to, and no slot is left unfilled', () => {
  const text = briefing(template, call);
  expect(text).toContain('You are Mika');
  expect(text).toContain('Lives in Valencia');
  expect(text).toContain('"We in Spain." → "We are in Spain."');
  expect(text).toContain('What happened: the past simple');
  expect(text).toContain('how did it end?');
  expect(text).toContain('You have 5 minutes');
  expect(text).not.toMatch(/\{[a-z]+\}/);
});

test('free talk corrects little and after the thought; a drill is said to be one', () => {
  expect(briefing(template, call)).toContain('At most one or two corrections at a time');
  expect(briefing(template, call)).toContain('Do not turn the talk into an exercise');
  const drill = briefing(template, { ...call, mode: 'drill' });
  expect(drill).toContain('The learner asked for practice');
  expect(drill).not.toContain('Do not turn the talk into an exercise');
});

test('how much of the native language there is follows what the tutor chose', () => {
  expect(briefing(template, { ...call, native: 'explain' })).toContain('Explain in Russian');
  expect(briefing(template, call)).toContain('Use Russian only when the learner is stuck');
  expect(briefing(template, { ...call, native: 'asked' })).toContain('only when the learner asks for it in so many words');
});

test('a first call says so, and asks for nothing that is not known', () => {
  const first = briefing(template, { ...call, about: [], focus: [], returns: [], topic: undefined });
  expect(first).toContain('This is your first conversation');
  expect(first).toContain('Nothing is set for today');
});

test('a briefing too long for the session loses what it can best do without, from the end of each list, and says so', () => {
  const many = { ...call, returns: Array.from({ length: 400 }, (_, i) => `Talk ${i}: ${'x'.repeat(200)}`), about: Array.from({ length: 50 }, (_, i) => `Fact ${i}`) };
  const text = briefing(template, many, 6000);
  expect(text.length).toBeLessThanOrEqual(6000);
  expect(text).toContain('Talk 0:');
  expect(text).not.toContain('Talk 399:');
  expect(text).toContain('"We in Spain." → "We are in Spain."');
  expect(() => briefing(template, call, 500)).toThrow('does not fit');
});

test('the voice is told to make no listening sounds, not to open its turns with fillers, and to answer from what it was given', () => {
  const text = briefing(template, call);
  expect(text).toContain('Backchannel policy: none.');
  expect(text).toContain('Do not open a turn with "Okay", "Yeah", "Oh"');
  expect(text).toContain('Never say that you do not remember what is written above.');
});
