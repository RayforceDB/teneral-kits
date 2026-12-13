// Making exercises with a model, and not believing it: a set is asked for by one narrow request,
// checked as data, and then solved blind by a second request that never saw the keys. An exercise
// whose blind answer is not its key is not shown: either the key is wrong or it is not the one
// answer, and a learner told "wrong" for a right answer learns to distrust the tutor.

import { check } from './check';
import { CLOSED, faultsOfExercise, faultsOfLesson, type Block, type Exercise, type Lesson } from './shapes';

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
- {"kind":"fill","prompt":"a sentence with exactly one gap written ___","answers":[every form that is right in the gap],"wrongs":[the forms a learner would wrongly put there, the typical error first]}
- {"kind":"order","words":[the words of the answer, shuffled, plus one or two that do not belong],"answers":["the sentence"]}
- {"kind":"mend","wrong":"a sentence with the one typical error","answers":["the sentence put right"]}
- {"kind":"match","left":[...],"right":[...]} where left[i] goes with right[i], and no item fits two.`;

const makerSystem = (w: Wanted): string => `You write exercises for one learner of ${w.teaches} whose own language is ${w.native}, at level ${w.level}. Answer with a JSON array of exactly ${w.count} exercises and nothing else.

${SHAPES}

Rules. Every exercise has exactly one right answer, or lists every right one. Use only words a learner of level ${w.level} knows. The prompt is written in ${w.native} where it gives an instruction or a meaning, and the material is in ${w.teaches}. Mix the kinds. The right answers differ from one exercise to the next: where the point is a choice between forms, each form is the right answer in some of them, so that the set cannot be solved by repeating one word. Make the sentences about this learner's own life where you can, not about a textbook's.`;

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

// A lesson is made the same way and believed as little: one request writes its blocks, they are
// checked as data, and a second request that is told nothing of who wrote them reads every
// sentence of the language taught and every rule for what is wrong. A lesson with anything
// found wrong is not kept: a learner cannot tell a wrong rule from a right one.


export interface LessonWanted {
  topic: string;
  title: string;
  covers: string[];
  /** The errors to warn of: the course's for this topic, and the learner's own habits in it first. */
  pitfalls: { wrong: string; right: string; note?: string }[];
  /** What this learner really said and what was meant, the latest first: the lesson's own examples of the errors. */
  said: { said: string; meant: string }[];
  level: string;
  teaches: string;
  native: string;
  /** The language the explaining is done in: the learner's own. */
  explainIn: string;
  about: string[];
  /** What the talk this card leads to, or came from, is about. */
  talk?: string;
}

const BLOCKS = `A block is one JSON object:
- {"kind":"explain","text":"..."}: the rule in two or three plain sentences
- {"kind":"example","text":"a sentence","mark":"the part of it that matters, copied exactly","gloss":"what it means, in the learner's language"}
- {"kind":"contrast","right":"...","wrong":"...","why":"one sentence"}
- {"kind":"forms","head":["",""],"rows":[["",""]]}: a small table of forms, every row as wide as the head
- {"kind":"pitfall","title":"...","text":"..."}: an error typical of this learner
- {"kind":"dialogue","lines":[{"who":"A","text":"..."},{"who":"B","text":"..."}]}
- {"kind":"hint","text":"..."}: one thing to remember`;

const lessonSystem = (w: LessonWanted): string => `You write one short lesson for one learner of ${w.teaches} whose own language is ${w.native}, at level ${w.level}. Answer with one JSON object {"title": "...", "blocks": [...]} and nothing else.

${BLOCKS}

Rules. This is a card on ONE pattern, read in two minutes before a talk or after one; it is not a chapter of a grammar. Of what the topic covers take the one thing the errors below show${w.talk ? ' and the talk needs' : ''}, and leave the rest of the topic for another day.
Four to six blocks, in this order:
1. Where the learner's own sentences are given, a contrast made of one of them: "wrong" is what they said, "right" what was meant. Otherwise an example from their own life.
2. One explanation of the pattern, two or three plain sentences; where the error comes from their own language, say how ${w.native} differs.
3. Two examples from this learner's own life${w.talk ? ', such as they could say in the talk' : ''}, each with a gloss.
4. A table only where forms are learned as a set; otherwise none.
5. One more contrast for the typical error, if it is not shown yet.
6. A hint: the one thing to remember, as a short formula.
The title, the explanation, the glosses, the "why" of a contrast and the hint are in ${w.explainIn}, whatever the level; every example is in ${w.teaches}. The title says in plain words of ${w.explainIn} what the learner will be able to say, not the name of a grammar chapter. Say only what is true of ${w.teaches} as educated speakers use it; no rule that has exceptions you do not mention. Use only words a learner of level ${w.level} knows.`;

const reviewerSystem = (teaches: string): string => `You check a language lesson for mistakes before a learner reads it. Read every sentence of ${teaches} in it and every rule it states. Answer with a JSON array of the mistakes you are sure of, each {"where": "the words at fault, copied", "why": "one sentence"}: a sentence that is not correct ${teaches}, a "wrong" form that is in fact acceptable, a rule that is false or has an exception it hides, a marked part that does not show what the text says. Answer [] if there are none. Do not report style, and do not report what you only would have written differently.`;

function objectIn(reply: string): Record<string, unknown> {
  const from = reply.indexOf('{'), to = reply.lastIndexOf('}');
  if (from < 0 || to <= from) throw new Error('the model gave no lesson');
  return JSON.parse(reply.slice(from, to + 1)) as Record<string, unknown>;
}

/** A lesson on `wanted`, sound as data and read through by a second request; `found` is what that reading faults, and a lesson with anything found is not to be kept. */
export async function lesson(ask: Ask, wanted: LessonWanted, id: string): Promise<{ lesson: Lesson; faults: string[]; found: { where: string; why: string }[] }> {
  const about = wanted.about.length === 0 ? '' : `\nWhat this learner cares about:\n${wanted.about.map((a) => `- ${a}`).join('\n')}`;
  const errors = wanted.pitfalls.length === 0 ? '' : `\nErrors to warn of:\n${wanted.pitfalls.map((p) => `- "${p.wrong}" for "${p.right}"${p.note ? ` (${p.note})` : ''}`).join('\n')}`;
  const own = wanted.said.length === 0 ? '' : `\nWhat this learner really said, and what was meant:\n${wanted.said.map((s) => `- "${s.said}" for "${s.meant}"`).join('\n')}`;
  const talk = wanted.talk === undefined ? '' : `\nThe talk it goes with is about: ${wanted.talk}`;
  const given = objectIn(await ask({ system: lessonSystem(wanted), prompt: `The topic is: ${wanted.title}. It covers: ${wanted.covers.join('; ')}.${errors}${own}${talk}${about}` }));
  const made: Lesson = { id, topic: wanted.topic, title: typeof given.title === 'string' ? given.title : wanted.title, blocks: Array.isArray(given.blocks) ? given.blocks as Block[] : [] };
  const faults = faultsOfLesson(made);
  if (faults.length > 0) return { lesson: made, faults, found: [] };
  const found = arrayIn(await ask({ system: reviewerSystem(wanted.teaches), prompt: JSON.stringify({ title: made.title, blocks: made.blocks }) }))
    .flatMap((f) => (typeof f === 'object' && f !== null && typeof (f as { where?: unknown }).where === 'string' ? [{ where: String((f as { where: string }).where), why: String((f as { why?: unknown }).why ?? '') }] : []));
  return { lesson: made, faults, found };
}

/** A lesson as plain text, for a tutor that gives it in a chat. An application draws the blocks itself. */
export function lessonText(l: Lesson): string {
  const block = (b: Block): string => {
    switch (b.kind) {
      case 'explain': return b.text;
      case 'example': return `• ${b.mark ? b.text.replace(b.mark, `**${b.mark}**`) : b.text}${b.gloss ? ` — ${b.gloss}` : ''}`;
      case 'contrast': return `✗ ${b.wrong}\n✓ ${b.right}${b.why ? `\n  ${b.why}` : ''}`;
      case 'forms': return [b.head.join(' | '), ...b.rows.map((r) => r.join(' | '))].join('\n');
      case 'pitfall': return `! ${b.title}: ${b.text}`;
      case 'dialogue': return b.lines.map((line) => `${line.who}: ${line.text}`).join('\n');
      case 'hint': return `→ ${b.text}`;
      case 'picture': return '';
    }
  };
  return [`# ${l.title}`, ...l.blocks.map(block).filter((t) => t !== '')].join('\n\n');
}
