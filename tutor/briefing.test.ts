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
  subjects: ['A trip they plan for the spring'], spent: ['The train to Valencia they missed'],
};

test('a briefing holds who the learner is, today\'s habits, the topic and what to talk of, and no slot is left unfilled', () => {
  const text = briefing(template, call);
  expect(text).toContain('You are Mika');
  expect(text).toContain('Lives in Valencia');
  expect(text).toContain('"We in Spain." → "We are in Spain."');
  expect(text).toContain('What happened: the past simple');
  expect(text).toContain('A trip they plan for the spring');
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
  const first = briefing(template, { ...call, about: [], focus: [], subjects: [], spent: [], topic: undefined });
  expect(first).toContain('This is your first conversation');
  expect(first).toContain('Nothing is set for today');
});

test('a briefing too long for the session loses what it can best do without, from the end of each list, and says so', () => {
  const many = { ...call, subjects: Array.from({ length: 400 }, (_, i) => `Talk ${i}: ${'x'.repeat(200)}`), about: Array.from({ length: 50 }, (_, i) => `Fact ${i}`) };
  const text = briefing(template, many, 7000);
  expect(text.length).toBeLessThanOrEqual(7000);
  expect(text).toContain('Talk 0:');
  expect(text).not.toContain('Talk 399:');
  expect(text).toContain('"We in Spain." → "We are in Spain."');
  expect(() => briefing(template, call, 500)).toThrow('does not fit');
});

test('the voice is told to make no listening sounds, not to open its turns with fillers, and to answer from what it was given', () => {
  const text = briefing(template, call);
  expect(text).toContain('Backchannel policy: Do not produce any backchannel interjections');
  expect(text).toContain('Interruption policy: Stop speaking when the learner interrupts.');
  expect(text).toContain('avoid repeated acknowledgments');
  expect(text).toContain('Never say that you do not remember what is written above.');
  expect(text).toContain('Delegation policy:\nBackend tools:');
});

test('the call stays in English when the learner asks for Russian', () => {
  const said = briefing(template, { ...call, own: 'Ukrainian' });
  expect(said).toContain('do not move the conversation into Ukrainian');
  expect(said).toContain('Never give a reply that is in Ukrainian only.');
  expect(briefing(template, call)).toContain('- Native language: Russian');
});

test('the voice is given new subjects to offer and told what is spent, so a call does not go round the last one', () => {
  const text = briefing(template, call);
  expect(text).toContain('Subjects to offer today, new ones:\n- A trip they plan for the spring');
  expect(text).toContain('Do not bring these up yourself and do not ask about them again; if the learner goes there, follow:\n- The train to Valencia they missed');
  expect(text).toContain('background, not an agenda');
});
