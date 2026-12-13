// What the application does with an answer, with no model asked: a closed exercise is right or
// wrong against its key at once; what only the tutor can judge is handed to it (`ask`).
//
// This file runs in the application as well as in the kit, so it imports nothing but the shapes.

import { wordsOf, type Exercise } from './shapes';

export interface Verdict {
  /** `ask`: the key cannot settle it, and the tutor judges. */
  verdict: 'right' | 'wrong' | 'ask';
  /** A right answer, where the key holds one, for showing after an error. */
  expected?: string;
}

/** What was typed, as it is compared: the words alone, in lower case, whatever stood round them. */
const typed = (s: string): string => wordsOf(s.replace(/[‘’ʼ`]/g, "'")).join(' ');

/** The verdict on what the learner gave: an index for a choice, the right side in the learner's order for a matching, tiles for an order, text for the rest. */
export function check(e: Exercise, given: unknown): Verdict {
  switch (e.kind) {
    case 'choose':
      return given === e.answer ? { verdict: 'right' } : { verdict: 'wrong', expected: e.options[e.answer]! };
    case 'match': {
      const right = Array.isArray(given) && given.length === e.right.length && given.every((g, i) => g === e.right[i]);
      return right ? { verdict: 'right' } : { verdict: 'wrong', expected: e.left.map((l, i) => `${l} — ${e.right[i]}`).join(', ') };
    }
    case 'order': {
      const said = Array.isArray(given) ? typed(given.join(' ')) : typeof given === 'string' ? typed(given) : '';
      return e.answers.some((a) => typed(a) === said) ? { verdict: 'right' } : { verdict: 'wrong', expected: e.answers[0]! };
    }
    case 'fill': case 'mend': {
      const said = typeof given === 'string' ? typed(given) : '';
      if (said === '' || (e.kind === 'fill' && (e.wrongs ?? []).some((w) => typed(w) === said))) return { verdict: 'wrong', expected: e.answers[0]! };
      // Another answer may be as right as the key's: the tutor says, not the key.
      return e.answers.some((a) => typed(a) === said) ? { verdict: 'right' } : { verdict: 'ask', expected: e.answers[0]! };
    }
    case 'translate':
      return { verdict: 'ask', expected: e.reference };
    case 'free':
      return { verdict: 'ask' };
  }
}
