// What a lesson and an exercise are: data in set shapes, never text for a chat. The application
// draws each shape and checks the closed ones by itself (check.ts); the agent chooses and fills
// them. Nothing here is about a language: which kinds a course uses is the course's to say.
//
// The faults found here are the mechanical half of the check a made exercise passes before it is
// shown. The other half, a second model that solves it blind, is not this file's.

/** One block of a lesson. Each kind is drawn once by the application. */
export type Block =
  | { kind: 'explain'; text: string }
  /** A sentence with the part that matters marked, and what it means where that helps. */
  | { kind: 'example'; text: string; mark?: string; gloss?: string }
  | { kind: 'contrast'; right: string; wrong: string; why?: string }
  | { kind: 'dialogue'; lines: { who: string; text: string }[] }
  /** An error typical of this learner or of speakers of their language. */
  | { kind: 'pitfall'; title: string; text: string }
  | { kind: 'forms'; head: string[]; rows: string[][] }
  | { kind: 'hint'; text: string }
  /** A picture of a topic, by the topic's name among the pictures the application has. */
  | { kind: 'picture'; topic: string; alt: string };

export interface Lesson { id: string; topic: string; title: string; blocks: Block[] }

interface Asked {
  id: string;
  /** The topic or the habit it tests, by id. */
  tests: string;
  prompt: string;
  /** What is said after an error. */
  after?: string;
}

export type Exercise =
  | (Asked & { kind: 'choose'; options: string[]; answer: number })
  /** One gap, `___`, typed into. Every answer that is right is listed; `wrongs` are answers known to be wrong, the typical error among them, so that they need nobody's judgement. */
  | (Asked & { kind: 'fill'; answers: string[]; wrongs?: string[] })
  /** Pairs by position: `left[i]` goes with `right[i]`. The application shuffles one side. */
  | (Asked & { kind: 'match'; left: string[]; right: string[] })
  /** Tiles put in order. `words` may hold tiles that belong to no answer. */
  | (Asked & { kind: 'order'; words: string[]; answers: string[] })
  | (Asked & { kind: 'mend'; wrong: string; answers: string[] })
  /** Open: the agent judges it. `reference` is one right translation, for the agent and for the review. */
  | (Asked & { kind: 'translate'; from: string; reference: string })
  | (Asked & { kind: 'free' });

/** The kinds the application checks against the key, with nobody asked. */
export const CLOSED: readonly Exercise['kind'][] = ['choose', 'fill', 'match', 'order', 'mend'];

const blank = (s: unknown): boolean => typeof s !== 'string' || s.trim() === '';
const twice = (items: string[]): string | undefined => items.find((item, i) => items.indexOf(item) !== i);
/** The words of a phrase as tiles hold them: without the marks of punctuation round them, and without regard to case. */
export const wordsOf = (phrase: string): string[] => phrase.split(/\s+/).map((w) => w.replace(/^[^\p{L}\p{N}']+|[^\p{L}\p{N}']+$/gu, '').toLowerCase()).filter((w) => w !== '');

/** What is wrong with an exercise as data; empty when nothing is. */
export function faultsOfExercise(e: Exercise): string[] {
  const faults: string[] = [];
  if (blank(e.id)) faults.push('it has no id');
  if (blank(e.tests)) faults.push('it does not say which topic or habit it tests');
  if (blank(e.prompt)) faults.push('it has no prompt');
  switch (e.kind) {
    case 'choose': {
      if (e.options.length < 2) faults.push('a choice needs at least two options');
      const same = twice(e.options.map((o) => o.trim().toLowerCase()));
      if (same !== undefined) faults.push(`two options are the same: ${same}`);
      if (!Number.isInteger(e.answer) || e.answer < 0 || e.answer >= e.options.length) faults.push('the answer is not one of the options');
      break;
    }
    case 'fill': {
      const gaps = e.prompt.split('___').length - 1;
      if (gaps === 0) faults.push('the prompt has no gap (___)');
      if (gaps > 1) faults.push('the prompt has more than one gap');
      if (e.answers.length === 0) faults.push('it has no answer');
      if (e.answers.some(blank)) faults.push('an answer is empty');
      if ((e.wrongs ?? []).some((w) => e.answers.some((a) => a.trim().toLowerCase() === w.trim().toLowerCase()))) faults.push('an answer is listed as right and as wrong');
      break;
    }
    case 'match': {
      if (e.left.length !== e.right.length) faults.push('the two sides to match are not of one length');
      else if (e.left.length < 2) faults.push('there are fewer than two pairs to match');
      const same = twice(e.left) ?? twice(e.right);
      if (same !== undefined) faults.push(`two items to match are the same: ${same}`);
      break;
    }
    case 'order': {
      if (e.answers.length === 0) faults.push('it has no answer');
      const have = e.words.map((w) => w.toLowerCase());
      for (const answer of e.answers) {
        const left = [...have];
        const made = wordsOf(answer).every((w) => { const at = left.indexOf(w); if (at < 0) return false; left.splice(at, 1); return true; });
        if (!made) faults.push(`the answer "${answer}" cannot be made of the words given`);
      }
      break;
    }
    case 'mend': {
      if (blank(e.wrong)) faults.push('there is no phrase to mend');
      if (e.answers.length === 0) faults.push('it has no answer');
      if (e.answers.some((a) => wordsOf(a).join(' ') === wordsOf(e.wrong).join(' '))) faults.push('the phrase to mend is already one of the answers');
      break;
    }
    case 'translate':
      if (blank(e.from)) faults.push('there is nothing to translate');
      if (blank(e.reference)) faults.push('it has no reference translation');
      break;
    case 'free':
      break;
    default:
      return [`unknown kind of exercise: ${String((e as { kind?: unknown }).kind)}`];
  }
  return faults;
}

function faultsOfBlock(b: Block): string[] {
  switch (b.kind) {
    case 'explain': case 'hint': return blank(b.text) ? ['it says nothing'] : [];
    case 'example': return blank(b.text) ? ['it says nothing'] : b.mark !== undefined && !b.text.includes(b.mark) ? [`the marked part "${b.mark}" is not in the example`] : [];
    case 'contrast': return blank(b.right) || blank(b.wrong) ? ['it needs a right and a wrong phrase'] : b.right === b.wrong ? ['the right and the wrong phrase are the same'] : [];
    case 'dialogue': return b.lines.length < 2 ? ['a dialogue has fewer than two lines'] : b.lines.some((l) => blank(l.who) || blank(l.text)) ? ['a line of the dialogue is empty'] : [];
    case 'pitfall': return blank(b.title) || blank(b.text) ? ['it needs a title and a text'] : [];
    case 'forms': return b.head.length === 0 || b.rows.length === 0 ? ['the table is empty'] : b.rows.some((r) => r.length !== b.head.length) ? ['a row of the table is not as wide as its head'] : [];
    case 'picture': return blank(b.topic) || blank(b.alt) ? ['it needs a topic and words for who cannot see it'] : [];
    default: return [`unknown kind of block: ${String((b as { kind?: unknown }).kind)}`];
  }
}

/** What is wrong with a lesson as data; empty when nothing is. */
export function faultsOfLesson(l: Lesson): string[] {
  const faults: string[] = [];
  if (blank(l.id)) faults.push('it has no id');
  if (blank(l.topic)) faults.push('it does not say which topic it is of');
  if (blank(l.title)) faults.push('it has no title');
  if (l.blocks.length === 0) faults.push('a lesson has no blocks');
  l.blocks.forEach((b, i) => { for (const fault of faultsOfBlock(b)) faults.push(`block ${i + 1}: ${fault}`); });
  return faults;
}
