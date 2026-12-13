// The briefing of a call: what the voice model is told before it speaks with the learner. The
// template is the course's, since how to correct and when to wait are about a language; what is
// put into it is the tutor's, from what it holds of its learner. The voice model has no settings
// for pauses or interruption, so these words are all that holds it to them.

export interface Call {
  /** The tutor's own name. */
  name: string;
  level: string;
  minutes: number;
  /** `free`: talk, with little correcting. `drill`: the learner asked for practice, or the session's plan has it. */
  mode: 'free' | 'drill';
  /** How much of the learner's own language: `explain` for a beginner, `stuck` when they cannot go on, `asked` only on their word. */
  native: 'explain' | 'stuck' | 'asked';
  /** The learner's own language, by its name in English. Russian where none is given. */
  own?: string;
  /** What is known of the learner that bears on a talk, a line each, the most telling first. */
  about: string[];
  /** The habits due for a check today, the most pressing first. */
  focus: { title: string; wrong: string; right: string }[];
  /** The topic of the last lesson, to lead the talk towards. */
  topic?: string;
  /** Fresh subjects to offer today, the best first: none of them talked over in the last calls. */
  subjects: string[];
  /** What the last calls were about: the voice does not bring these up itself. */
  spent: string[];
}

const NATIVE: Record<Call['native'], string> = {
  explain: 'The learner is a beginner: give phrases in English, and explain in {own} what they would not understand otherwise. Explain in {own} briefly, then say the English again.',
  stuck: 'Use {own} only when the learner is stuck and cannot go on, or for one sentence about an error that keeps coming back. Then return to English at once. When they say a word in {own} because they do not know it in English, give them the word and go on.',
  asked: 'Use {own} only when the learner asks for it in so many words, and return to English at once.',
};

const MODE: Record<Call['mode'], string> = {
  free: [
    'This is free talk. Correct lightly, at the right moment, and little, but do correct: a talk of several minutes in which the learner made errors and heard none of them put right has failed them.',
    '- Only after the learner has finished a long phrase or a few turns, never in the middle.',
    '- At most one or two corrections at a time: the ones that matter most for being understood, and the ones listed under Today. Let the rest go.',
    '- The way: say their sentence back correctly as part of your reply, with a slight stress on the corrected part, and continue the conversation. No lecture, no grammar terms.',
    '- If the same error came back several times in this conversation, name it plainly in one sentence, give the right form, and move on.',
    '- Do not turn the talk into an exercise: do not ask the learner to repeat a phrase, to say it again in full, or to say it twice. If they ask for practice themselves, give it for that one thing and go back to talking.',
  ].join('\n'),
  drill: [
    'The learner asked for practice, or today\'s plan has it: this call is a drill on what is listed under Today.',
    '- Take one thing at a time. Give a short model, ask for it in a sentence of their own, and have them say a wrong one again rightly.',
    '- Keep each round short, and tie the sentences to their own life, not to a textbook.',
    '- After three or four rounds on one thing, talk freely for a minute and listen for it.',
  ].join('\n'),
};

function filled(template: string, c: Call): string {
  const about = c.about.length === 0
    ? 'This is your first conversation: you know nothing of them yet. Get acquainted.'
    : `# What you remember of them\n${c.about.map((line) => `- ${line}`).join('\n')}`;
  const today = [
    ...(c.focus.length === 0 ? [] : [`Listen for these, and correct them when they come:\n${c.focus.map((f) => `- ${f.title}: "${f.wrong}" → "${f.right}"`).join('\n')}`]),
    ...(c.topic === undefined ? [] : [`Their last lesson was "${c.topic}". Lead the talk where it is needed, without naming the lesson.`]),
    ...(c.subjects.length === 0 ? [] : [`Subjects to offer today, new ones:\n${c.subjects.map((r) => `- ${r}`).join('\n')}`]),
    ...(c.spent.length === 0 ? [] : [`Already talked over in the last calls. Do not bring these up yourself and do not ask about them again; if the learner goes there, follow:\n${c.spent.map((r) => `- ${r}`).join('\n')}`]),
  ];
  const slots: Record<string, string> = {
    name: c.name, level: c.level, minutes: String(c.minutes), about, native: NATIVE[c.native].replaceAll('{own}', c.own ?? 'Russian'), own: c.own ?? 'Russian', mode: MODE[c.mode],
    today: today.length === 0 ? 'Nothing is set for today: talk, and listen for what they find hard.' : today.join('\n\n'),
  };
  return template.replace(/\{([a-z]+)\}/g, (whole, slot: string) => slots[slot] ?? whole).trim();
}

/** The session takes 16,384 tokens of instructions; this many characters stay under it in any script. */
export const BRIEFING_CHARS = 30_000;

/**
 * The briefing for a call, within `max` characters. One that is too long loses subjects to offer
 * first, then what is known of the learner, each from its end; today's habits are never dropped.
 */
export function briefing(template: string, call: Call, max: number = BRIEFING_CHARS): string {
  const c: Call = { ...call, about: [...call.about], subjects: [...call.subjects], spent: [...call.spent] };
  for (;;) {
    const text = filled(template, c);
    if (text.length <= max) return text;
    if (c.subjects.length > 1) c.subjects.pop();
    else if (c.about.length > 1) c.about.pop();
    else throw new Error(`the briefing does not fit in ${max} characters even without what is remembered: it is ${text.length}`);
  }
}
