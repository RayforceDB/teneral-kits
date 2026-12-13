// Making exercises with a model, and not believing it: a set is asked for by one narrow request,
// checked as data, and then solved blind by a second request that never saw the keys. An exercise
// whose blind answer is not its key is not shown: either the key is wrong or it is not the one
// answer, and a learner told "wrong" for a right answer learns to distrust the tutor.

import { check } from './check';
import { CLOSED, faultsOfExercise, type Exercise } from './shapes';

export type Ask = (asked: { system: string; prompt: string }) => Promise<string>;
export interface Wanted {
  /** The topic or habit the set tests, by id, and what it is in words for the maker. */
  tests: string;
  what: string;
  level: string;
  /** The language taught and the learner's own, as they are said to a person. */
  teaches: string;
  native: string;
  count: number;
  /** What the learner cares about, so that the sentences are of their life. */
  about: string[];
}
export interface Made { kept: Exercise[]; dropped: { id: string; why: string }[] }

const SHAPES = `Each exercise is one JSON object with "id", "kind", "prompt" and, where it helps, "after" (one short sentence said after an error). Kinds:
- {"kind":"choose","options":[...],"answer":<index of the one right option>}
- {"kind":"fill","prompt":"a sentence with exactly one gap written ___","answers":[every form that is right in the gap]}
- {"kind":"order","words":[the words of the answer, shuffled, plus one or two that do not belong],"answers":["the sentence"]}
- {"kind":"mend","wrong":"a sentence with the one typical error","answers":["the sentence put right"]}
- {"kind":"match","left":[...],"right":[...]} where left[i] goes with right[i], and no item fits two.`;

const makerSystem = (w: Wanted): string => `You write exercises for one learner of ${w.teaches} whose own language is ${w.native}, at level ${w.level}. Answer with a JSON array of exactly ${w.count} exercises and nothing else.

${SHAPES}

Rules. Every exercise has exactly one right answer, or lists every right one. Use only words a learner of level ${w.level} knows. The prompt is written in ${w.native} where it gives an instruction or a meaning, and the material is in ${w.teaches}. Mix the kinds. Make the sentences about this learner's own life where you can, not about a textbook's.`;

const solverSystem = (w: Wanted): string => `You are checking exercises for a learner of ${w.teaches}. Solve each as a careful native speaker would, without guessing what the author wanted. Answer with a JSON array of {"id": ..., "answer": ...} and nothing else. The answer is: for "choose" the text of the option you choose, copied exactly; for "fill" the word or words for the gap; for "order" the sentence made of the words that belong; for "mend" the sentence put right; for "match" the right side reordered to fit the left, as a list.`;

/** The first JSON array in a reply, which a model may wrap in words or a fence. */
function arrayIn(reply: string): unknown[] {
  const from = reply.indexOf('['), to = reply.lastIndexOf(']');
  if (from < 0 || to <= from) throw new Error('the model gave no list');
  const parsed: unknown = JSON.parse(reply.slice(from, to + 1));
  if (!Array.isArray(parsed)) throw new Error('the model gave no list');
  return parsed;
}

/** An exercise as its solver sees it: without its key, and with nothing in an order that gives the key away. */
function blind(e: Exercise): Record<string, unknown> {
  const sorted = (items: string[]): string[] => [...items].sort((a, b) => a.localeCompare(b));
  switch (e.kind) {
    case 'choose': return { id: e.id, kind: e.kind, prompt: e.prompt, options: e.options };
    case 'fill': return { id: e.id, kind: e.kind, prompt: e.prompt };
    case 'order': return { id: e.id, kind: e.kind, prompt: e.prompt, words: sorted(e.words) };
    case 'mend': return { id: e.id, kind: e.kind, prompt: e.prompt, wrong: e.wrong };
    case 'match': return { id: e.id, kind: e.kind, prompt: e.prompt, left: e.left, right: sorted(e.right) };
    default: return { id: e.id };
  }
}

/** A set of closed exercises for `wanted`, each sound as data and solved blind to its own key. */
export async function make(ask: Ask, wanted: Wanted, stamp: string): Promise<Made> {
  const dropped: Made['dropped'] = [];
  const about = wanted.about.length === 0 ? '' : `\nWhat this learner cares about:\n${wanted.about.map((a) => `- ${a}`).join('\n')}`;
  const given = arrayIn(await ask({ system: makerSystem(wanted), prompt: `Exercises on: ${wanted.what}${about}` }));
  const sound: Exercise[] = [];
  given.forEach((raw, i) => {
    const e = { ...(raw as object), id: `${wanted.tests}-${stamp}-${i + 1}`, tests: wanted.tests } as Exercise;
    const faults = !(CLOSED as readonly string[]).includes(e.kind) ? [`not a kind that is checked against a key: ${String(e.kind)}`] : faultsOfExercise(e);
    if (faults.length > 0) dropped.push({ id: e.id, why: faults.join('; ') }); else sound.push(e);
  });
  if (sound.length === 0) return { kept: [], dropped };
  const solved = new Map<string, unknown>();
  for (const s of arrayIn(await ask({ system: solverSystem(wanted), prompt: JSON.stringify(sound.map(blind)) }))) {
    const { id, answer } = s as { id?: unknown; answer?: unknown };
    if (typeof id === 'string') solved.set(id, answer);
  }
  const kept: Exercise[] = [];
  for (const e of sound) {
    if (!solved.has(e.id)) { dropped.push({ id: e.id, why: 'the blind solver gave no answer for it' }); continue; }
    // A choice is answered by the option's own words: a number is read from 0 by one model and from 1 by the next.
    const given = solved.get(e.id);
    const verdict = check(e, e.kind === 'choose' ? e.options.findIndex((o) => o.trim().toLowerCase() === String(given).trim().toLowerCase()) : given);
    if (verdict.verdict === 'right') kept.push(e);
    else dropped.push({ id: e.id, why: `solved blind as ${JSON.stringify(solved.get(e.id))}, and the key says ${JSON.stringify(verdict.expected)}` });
  }
  return { kept, dropped };
}
