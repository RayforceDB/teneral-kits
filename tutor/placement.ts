// Where a new learner begins, found with no model asked: a short test made of the course's own
// pitfalls. Each item shows the right form and the typical wrong one; the learner picks one or
// says they do not know. A level is held when nearly all of its items are right, and the learner
// begins at the first level they do not hold. It is a first guess: the tutor moves them when the
// first talks show otherwise.

import { inOrder, type Course } from './course';

export interface Item { id: string; level: string; topic: string; options: [string, string]; answer: 0 | 1 }

/** Items of a level at most. */
export const PER_LEVEL = 5;
/** The share of a level's items that must be right for the level to be held. */
export const HELD = 0.8;

/** A number from a word, the same each time: which side the right form stands on must not be the same for every item, nor change between two looks at the test. */
const coin = (s: string): number => { let h = 7; for (const c of s) h = (h * 31 + c.charCodeAt(0)) >>> 0; return h; };

/** A pitfall whose two forms can be told apart as they stand. One that is wrong only in a context its author noted in brackets is no question for a test: without the note both read as right. */
const plain = (p: { wrong: string; right: string }): boolean => !/[()]/.test(p.wrong + p.right);

/** The test of a course: for each level, one pitfall from each of its first topics. */
export function items(c: Course): Item[] {
  const out: Item[] = [];
  for (const level of c.levels) {
    const topics = inOrder(c).filter((t) => t.level === level && t.pitfalls.some(plain));
    // Spread over the level, not its first topics alone.
    const step = Math.max(1, Math.floor(topics.length / PER_LEVEL));
    const picked = topics.filter((_, i) => i % step === 0).slice(0, PER_LEVEL);
    for (const t of picked) {
      const fit = t.pitfalls.filter(plain);
      const p = fit[coin(t.id) % fit.length]!;
      const answer = (coin(p.id) % 2) as 0 | 1;
      out.push({ id: p.id, level, topic: t.id, options: answer === 0 ? [p.right, p.wrong] : [p.wrong, p.right], answer });
    }
  }
  return out;
}

export interface Placed { level: string; right: number; of: number; wrong: string[]; byLevel: Record<string, { right: number; of: number }> }

/** The level a learner begins at, from what they picked: `given` is the option's index, or anything else for "I do not know". An item not answered counts as not known. */
export function placed(c: Course, given: Readonly<Record<string, unknown>>): Placed {
  const all = items(c);
  const byLevel: Placed['byLevel'] = {};
  const wrong: string[] = [];
  for (const item of all) {
    const tally = byLevel[item.level] ??= { right: 0, of: 0 };
    tally.of++;
    if (given[item.id] === item.answer) tally.right++; else wrong.push(item.id);
  }
  const level = c.levels.find((l) => { const t = byLevel[l]; return t !== undefined && t.right / t.of < HELD; }) ?? c.levels.at(-1)!;
  return { level, right: all.length - wrong.length, of: all.length, wrong, byLevel };
}
