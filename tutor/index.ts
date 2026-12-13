import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { briefing, type Call } from './briefing';
import { faultsOfCourse, open, type Course, type Standing } from './course';
import { faultsOfExercise, type Exercise } from './shapes';
import { check as verdictOn } from './check';
import { lesson as makeLesson, lessonText, make } from './make';
import { callTold, openDoor } from './door';
import { LAYOUT, store, type Db, type Habit, type Observation } from './store';

// The tutor's hands. What is known of the learner as a person is the agent's own memory; what
// these keep is what can be counted: what was heard and whether it was right, where the learner
// stands on the course's map, and what today's call is to listen for.

interface Core { setting: (name: string) => string | undefined; line: () => { emit: (text: string) => void }; db: (spec: unknown) => Db; model: (asked: { system: string; prompt: string }) => Promise<string> }
type Args = Record<string, unknown>;

/** Right uses in free speech on this many different days, with none wrong on them, before a topic may be called mastered. */
export const MASTERY_DAYS = 3;

const text = (a: Args, name: string): string => { const v = a[name]; if (typeof v !== 'string' || v.trim() === '') throw new Error(`${name} is needed`); return v.trim(); };
const items = (a: Args, name: string): Args[] => {
  const v = typeof a[name] === 'string' ? JSON.parse(a[name] as string) as unknown : a[name];
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new Error(`${name} is a list`);
  return v as Args[];
};
const lines = (a: Args, name: string): string[] => (Array.isArray(a[name]) ? (a[name] as unknown[]).map(String).filter((l) => l.trim() !== '') : []);
const today = (): string => new Date().toISOString().slice(0, 10);
/** An exercise as the tutor is shown it: what the learner sees, then its key. */
function shown(e: Exercise): string {
  const seen = e.kind === 'choose' ? `${e.prompt} [${e.options.join(' / ')}]` : e.kind === 'order' ? `${e.prompt} [${[...e.words].sort((a, b) => a.localeCompare(b)).join(' / ')}]` : e.kind === 'mend' ? `${e.prompt} ${e.wrong}` : e.kind === 'match' ? `${e.prompt} [${e.left.join(' / ')}] with [${[...e.right].sort((a, b) => a.localeCompare(b)).join(' / ')}]` : e.prompt;
  const key = e.kind === 'choose' ? e.options[e.answer] : e.kind === 'match' ? e.right.join(' / ') : 'answers' in e ? e.answers.join(' | ') : '';
  return `- ${e.id} (${e.kind}): ${seen}   key: ${key}`;
}
/** A language's tag as it is said to a model. */
const NATIVE: Record<string, string> = { ru: 'Russian', en: 'English', es: 'Spanish', de: 'German', fr: 'French' };

export default (env: { dir: string; core: Core }) => {
  const courseDir = join(env.dir, 'courses', env.core.setting('course') ?? 'english-ru');
  const course = JSON.parse(readFileSync(join(courseDir, 'course.json'), 'utf8')) as Course;
  const faults = faultsOfCourse(course);
  if (faults.length > 0) throw new Error(`the course ${course.id} is not sound: ${faults.join('; ')}`);
  const template = readFileSync(join(courseDir, 'briefing.md'), 'utf8');
  const pitfalls = new Map(course.topics.flatMap((t) => t.pitfalls.map((p) => [p.id, { habit: p.id, topic: t.id, title: p.title, wrong: p.wrong, good: p.right }] as const)));
  const kept = store(env.core.db(LAYOUT));

  const observe = {
    spec: {
      name: 'tutor_observe',
      description: 'Set down what you heard from your learner: each case of a habit, wrong or right. A right use counts as much as a wrong one: it is how a habit fades and a topic is mastered; but it is set down only for a habit they already have or a pitfall of the course, since a sentence that is merely right shows nothing. `habit` is a pitfall\'s id from the course: look for it first (`tutor_topics` with `pitfalls` and a few words), because the course names most of what a learner of this language gets wrong, and two ids for one habit split its count. Only where the course has none, give an id of your own (small letters and hyphens) and say once what it is, in `names`. Use it after a call, when you judge a free answer, and when you see it in chat.',
      parameters: { type: 'object', required: ['observations'], properties: {
        observations: { type: 'array', items: { type: 'object', required: ['habit', 'ok', 'place', 'said', 'meant'], properties: {
          habit: { type: 'string' }, ok: { type: 'boolean', description: 'true: they used it rightly by themselves' }, place: { type: 'string', enum: ['call', 'exercise', 'chat'] },
          said: { type: 'string', description: 'What they said, as they said it' }, meant: { type: 'string', description: 'The right form' }, session: { type: 'string' },
        } } },
        names: { type: 'array', description: 'What a habit of your own is, the first time you set one down', items: { type: 'object', required: ['habit', 'topic', 'title', 'wrong', 'good'], properties: { habit: { type: 'string' }, topic: { type: 'string' }, title: { type: 'string' }, wrong: { type: 'string' }, good: { type: 'string' } } } },
      } },
    },
    async run(args: unknown): Promise<string> {
      const a = args as Args;
      const seen = items(a, 'observations') as unknown as Observation[];
      if (seen.length === 0) throw new Error('observations is needed: at least one');
      const named = new Map(kept.habits().filter((h) => h.title !== '').map((h) => [h.habit, h]));
      const naming = new Map((items(a, 'names') as unknown as Habit[]).map((h) => [h.habit, h]));
      for (const o of seen) {
        if (!/^[a-z0-9][a-z0-9-]{0,39}$/.test(String(o.habit))) throw new Error(`a habit's id is small letters, digits and hyphens: ${String(o.habit)}`);
        if (typeof o.ok !== 'boolean' || !['call', 'exercise', 'chat'].includes(o.place)) throw new Error(`the observation of ${o.habit} needs ok (true or false) and place (call, exercise or chat)`);
        if (!named.has(o.habit) && !naming.has(o.habit)) {
          const pitfall = pitfalls.get(o.habit);
          if (pitfall === undefined && o.ok) throw new Error(`${o.habit} is no habit of this learner and no pitfall of the course, and a right use is set down only for one of those: a sentence that is merely right is no observation`);
          if (pitfall === undefined) throw new Error(`${o.habit} is no pitfall of the course and has no name yet: say what it is in names (habit, topic, title, wrong, good)`);
          naming.set(o.habit, pitfall);
        }
      }
      for (const h of naming.values()) {
        if (!pitfalls.has(h.habit) && !course.topics.some((t) => t.id === h.topic)) throw new Error(`the habit ${h.habit} is of the topic ${String(h.topic)}, which is no topic of the course: see tutor_topics`);
        if (!pitfalls.has(h.habit) && seen.some((o) => o.habit === h.habit && o.ok) && !seen.some((o) => o.habit === h.habit && !o.ok)) throw new Error(`${h.habit} is named with a right use alone: a habit begins with what was wrong`);
      }
      for (const h of naming.values()) kept.name(h);
      kept.observe(seen);
      const now = new Map(kept.habits().map((h) => [h.habit, h]));
      return [...new Set(seen.map((o) => o.habit))].map((id) => { const h = now.get(id)!; return `${id}: heard ${h.seen}, wrong ${h.wrongs}, right ${h.streak} in a row, next check ${h.due}`; }).join('\n');
    },
  };

  const habits = {
    spec: {
      name: 'tutor_habits',
      description: 'Your learner\'s habits as they stand: how often each was heard and wrong, how many right uses in a row since the last wrong one, and the day it is next due for a check. With `due: true`, only those due today, the most pressing first.',
      parameters: { type: 'object', properties: { due: { type: 'boolean' }, most: { type: 'integer' } } },
    },
    scripted: true,
    async run(args: unknown): Promise<string> {
      const a = args as Args;
      const found = a.due === true ? kept.due(today(), typeof a.most === 'number' ? a.most : 5) : kept.habits();
      if (found.length === 0) return a.due === true ? 'Nothing is due today.' : 'No habit is set down yet.';
      return found.map((h) => `${h.habit} (${h.topic || 'no topic'}): ${h.title} — "${h.wrong}" → "${h.good}"; heard ${h.seen}, wrong ${h.wrongs}, right ${h.streak} in a row, last ${h.last}, due ${h.due}`).join('\n');
    },
  };

  const brief = {
    spec: {
      name: 'tutor_briefing',
      description: 'The briefing for a voice call with your learner: what the voice is told before it speaks. The habits due today, and after them what was last wrong and not yet got right, are put in from what you set down; you give what only you know. Make it before the call is due, not when it starts.',
      parameters: { type: 'object', required: ['name', 'level', 'minutes'], properties: {
        name: { type: 'string', description: 'Your own name' }, level: { type: 'string' }, minutes: { type: 'integer' },
        mode: { type: 'string', enum: ['free', 'drill'], description: 'free: talk with little correcting (the default). drill: only when the learner asked for practice or today\'s plan has it' },
        native: { type: 'string', enum: ['explain', 'stuck', 'asked'], description: 'How much of the learner\'s own language: explain for a beginner, stuck (the default), asked' },
        about: { type: 'array', items: { type: 'string' }, description: 'In the language being learned, as the voice speaks it: lasting facts of the learner as a person, the most telling first: who they are, their work, what they like, how they want to be spoken to. At most 6 short lines. Not what was said in the last call, and no orders to the voice: how it corrects, praises and listens is in the briefing already' },
        subjects: { type: 'array', items: { type: 'string' }, description: 'In the language being learned: two to four fresh subjects to offer today, from their life and interests, a line each. None of them talked over in the last two calls: a learner led back to the same episode call after call stops wanting to call' },
        spent: { type: 'array', items: { type: 'string' }, description: 'In the language being learned: what the last two calls were about, a few words each: the voice will not bring these up itself' },
        topic: { type: 'string', description: 'The id of the topic of their last lesson' },
      } },
    },
    scripted: true,
    async run(args: unknown): Promise<string> {
      const a = args as Args;
      const topic = typeof a.topic === 'string' ? course.topics.find((t) => t.id === a.topic) : undefined;
      if (typeof a.topic === 'string' && topic === undefined) throw new Error(`${a.topic} is no topic of the course ${course.id}`);
      const about = lines(a, 'about');
      if (about.length > 6 || about.some((l) => l.length > 240)) throw new Error('about holds at most 6 lines of at most 240 characters: lasting facts of the person. What a call was about goes to spent, what to talk of today to subjects, and how the voice behaves is in the briefing already');
      const call: Call = {
        name: text(a, 'name'), level: text(a, 'level'), minutes: Number(a.minutes) > 0 ? Math.trunc(Number(a.minutes)) : 10,
        mode: a.mode === 'drill' ? 'drill' : 'free', native: a.native === 'explain' || a.native === 'asked' ? a.native : 'stuck',
        about, subjects: lines(a, 'subjects'), spent: lines(a, 'spent'), ...(topic ? { topic: topic.title } : {}),
        focus: kept.focus(today()).map((h) => ({ title: h.title || h.habit, wrong: h.wrong, right: h.good })),
      };
      const made = briefing(template, call);
      // Kept for the call itself: whoever carries the call takes it through the door.
      kept.briefed(made);
      return made;
    },
  };

  const topics = {
    spec: {
      name: 'tutor_topics',
      description: `Your learner's place on the map of the course (${course.subject}). \`open\` lists the topics they may work on now, in order, with what each covers and its typical errors. \`place\` puts a learner who already knows some of it on the map: give their \`level\` (\${course.levels.join(', ')}), and every topic of the levels before it is taken as in practice, not as mastered, so that what they do not really have still shows in free speech. Place a learner once, when you meet them or when the map proves wrong for them. \`pitfalls\` finds the course's typical errors by a few words of \`query\` (the wrong form, or what it is about), over every level: use it before you give a habit an id of your own. \`stand\` sets down where they now stand with one: explained (a lesson was given), practice (the exercises go well), mastered. Mastered is not yours to give on exercises: it needs right use in free speech on ${MASTERY_DAYS} different days.`,
      parameters: { type: 'object', required: ['action'], properties: { action: { type: 'string', enum: ['open', 'place', 'pitfalls', 'stand'] }, query: { type: 'string', description: 'For pitfalls: a few words' }, level: { type: 'string', description: 'For place: the level the learner is at' }, topic: { type: 'string' }, stands: { type: 'string', enum: ['explained', 'practice', 'mastered'] }, why: { type: 'string', description: 'On what evidence' } } },
    },
    async run(args: unknown): Promise<string> {
      const a = args as Args;
      const standing = kept.standing() as Record<string, Standing>;
      if (a.action === 'open') {
        const now = open(course, standing);
        if (now.length === 0) return 'Every topic of the course is mastered.';
        return now.map((t) => `${t.id} (${t.level}, ${standing[t.id] ?? 'new'}): ${t.title}. Covers: ${t.covers.join('; ')}. Mastered when: ${t.mastered}${t.pitfalls.length === 0 ? '' : ` Typical errors: ${t.pitfalls.map((p) => `${p.id} "${p.wrong}"`).join(', ')}.`}`).join('\n');
      }
      if (a.action === 'pitfalls') {
        const words = text(a, 'query').toLowerCase().split(/[^\p{L}\p{N}']+/u).filter((w) => w.length > 1);
        const scored = course.topics.flatMap((t) => t.pitfalls.map((p) => {
          const hay = `${p.id} ${p.title} ${p.wrong} ${p.right} ${p.note ?? ''} ${t.title}`.toLowerCase();
          return { p, t, hits: words.filter((w) => hay.includes(w)).length };
        })).filter((x) => x.hits > 0).sort((x, y) => y.hits - x.hits).slice(0, 8);
        if (scored.length === 0) return `No pitfall of the course ${course.id} has any of these words. If it is a real habit, name it yourself in tutor_observe.`;
        return scored.map(({ p, t }) => `${p.id} (${t.id}, ${t.level}): ${p.title} — "${p.wrong}" → "${p.right}"`).join('\n');
      }
      if (a.action === 'place') {
        const level = text(a, 'level');
        const at = course.levels.indexOf(level);
        if (at < 0) throw new Error(`${level} is no level of the course ${course.id}; it has: ${course.levels.join(', ')}`);
        // Only what is not yet as far: a place given later never takes back what the learner showed.
        const below = course.topics.filter((t) => course.levels.indexOf(t.level) < at && (standing[t.id] === undefined || standing[t.id] === 'explained'));
        for (const t of below) kept.stands(t.id, 'practice', `placed at ${level}`);
        const now = open(course, kept.standing() as Record<string, Standing>);
        return `Placed at ${level}: ${below.length} topic${below.length === 1 ? '' : 's'} of the levels before it taken as in practice, none as mastered. Open now: ${now.map((t) => t.id).join(', ')}.`;
      }
      if (a.action !== 'stand') throw new Error('action is open, place, pitfalls or stand');
      const id = text(a, 'topic');
      if (!course.topics.some((t) => t.id === id)) throw new Error(`${id} is no topic of the course ${course.id}`);
      const stands = text(a, 'stands');
      if (stands !== 'explained' && stands !== 'practice' && stands !== 'mastered') throw new Error('stands is explained, practice or mastered');
      if (stands === 'mastered') {
        const days = kept.rightDays(id);
        if (days < MASTERY_DAYS) return `Not yet: ${id} has right use in free speech on ${days} day${days === 1 ? '' : 's'} with none wrong, and mastery needs ${MASTERY_DAYS}. It stays as it is; listen for it in the calls.`;
      }
      kept.stands(id, stands, text(a, 'why'));
      return `${id}: ${stands}.`;
    },
  };

  const check = {
    spec: {
      name: 'tutor_check',
      description: 'Check exercises you made before your learner sees them: whether each is sound as data (one answer in the key, a phrase that can be made of its words, a gap that is one gap). Give them as a list; what is wrong with each is said, and one with a fault is not to be shown.',
      parameters: { type: 'object', required: ['exercises'], properties: { exercises: { type: 'array', items: { type: 'object' } } } },
    },
    scripted: true,
    async run(args: unknown): Promise<string> {
      const given = items(args as Args, 'exercises') as unknown as Exercise[];
      if (given.length === 0) throw new Error('exercises is needed: at least one');
      return given.map((e, i) => { const found = faultsOfExercise(e); return `${e.id ?? i + 1}: ${found.length === 0 ? 'sound' : found.join('; ')}`; }).join('\n');
    },
  };

  const exercises = {
    spec: {
      name: 'tutor_exercises',
      description: 'Have a set of closed exercises made for your learner on one topic of the course or one of their habits, without spending your own context on it: one request makes them, each is checked as data, and a second request that never saw the keys solves them blind. Only an exercise solved to its own key is kept; the rest are dropped and you are told why. Give what the learner cares about in `about`, so that the sentences are of their life. Make them before they are needed, not while the learner waits. Free answers and translations are yours to set and to judge, not this tool\'s.',
      parameters: { type: 'object', required: ['tests', 'level'], properties: {
        tests: { type: 'string', description: 'A topic\'s id, or a habit\'s' }, level: { type: 'string' }, count: { type: 'integer', description: 'How many to ask for, 3 to 12; 8 unless said' },
        about: { type: 'array', items: { type: 'string' } },
      } },
    },
    async run(args: unknown): Promise<string> {
      const a = args as Args;
      const id = text(a, 'tests');
      const topic = course.topics.find((t) => t.id === id);
      const habit = topic === undefined ? kept.habits().find((h) => h.habit === id) ?? pitfalls.get(id) : undefined;
      if (topic === undefined && habit === undefined) throw new Error(`${id} is no topic of the course and no habit of this learner or pitfall of the course`);
      if (kept.exercise(id) !== null) throw new Error(`${id} is an exercise, not what a set is made on`);
      const what = topic !== undefined
        ? `${topic.title}. It covers: ${topic.covers.join('; ')}.${topic.pitfalls.length === 0 ? '' : ` Errors typical of this learner's language: ${topic.pitfalls.map((p) => `"${p.wrong}" for "${p.right}"`).join('; ')}.`}`
        : `one habit of this learner: ${habit!.title}. They say "${habit!.wrong}" where "${habit!.good}" is right. Every exercise turns on exactly this.`;
      const count = Math.min(12, Math.max(3, Number.isFinite(Number(a.count)) && Number(a.count) > 0 ? Math.trunc(Number(a.count)) : 8));
      const made = await make(env.core.model, { tests: id, what, level: text(a, 'level'), teaches: course.subject, native: NATIVE[course.native] ?? course.native, count, about: lines(a, 'about') }, Date.now().toString(36));
      // A new set takes the place of what still waited on the same thing: a learner is not handed an old set and a new one.
      const before = made.kept.length === 0 ? [] : kept.waiting(id) as Exercise[];
      for (const old of before) kept.answered({ exercise: old.id, tests: old.tests, kind: old.kind, verdict: 'withdrawn', given: '' });
      if (made.kept.length > 0) kept.made(made.kept);
      return [
        `Asked for ${count}, kept ${made.kept.length}${made.kept.length === 0 ? '' : `: ${made.kept.map((e) => `${e.id} (${e.kind})`).join(', ')}`}.${before.length === 0 ? '' : ` The ${before.length} that still waited on ${id} from before are withdrawn.`}`,
        ...made.dropped.map((d) => `Dropped ${d.id}: ${d.why}`),
        ...(made.kept.length === 0 ? ['Nothing is kept: ask again, or set this one yourself.'] : [`${kept.waiting(id).length} now wait for the learner on ${id}. Give them as they are, without the keys, and hand each answer to tutor_answer by its id:`, ...made.kept.map(shown)]),
      ].join('\n');
    },
  };

  const teach = {
    spec: {
      name: 'tutor_lesson',
      description: 'Have a short lesson made for your learner on one topic of the course: the grammar, in blocks (the rule, examples, right against wrong, a table of forms, their own typical errors). One request writes it, with the learner\'s own habits in that topic among the errors it warns of; it is checked as data; a second request reads every sentence and rule for mistakes. A lesson in which a mistake is found is not kept, and you are told what was found. A kept lesson is given to you as text to pass on, and the topic is set down as explained. A lesson comes before the exercises on its topic; the talk afterwards is where it is used.',
      parameters: { type: 'object', required: ['topic', 'level'], properties: { topic: { type: 'string', description: 'A topic\'s id' }, level: { type: 'string' }, about: { type: 'array', items: { type: 'string' } } } },
    },
    async run(args: unknown): Promise<string> {
      const a = args as Args;
      const id = text(a, 'topic');
      const topic = course.topics.find((t) => t.id === id);
      if (topic === undefined) throw new Error(`${id} is no topic of the course ${course.id}`);
      const level = text(a, 'level');
      const own = kept.habits().filter((h) => h.topic === id && h.wrongs > 0).map((h) => ({ wrong: h.wrong, right: h.good, note: `this learner's own, heard wrong ${h.wrongs} time${h.wrongs === 1 ? '' : 's'}` }));
      const theirs = new Set(own.map((p) => p.wrong));
      const native = NATIVE[course.native] ?? course.native;
      const made = await makeLesson(env.core.model, {
        topic: id, title: topic.title, covers: topic.covers, level, teaches: course.subject, native, about: lines(a, 'about'), said: kept.saidWrong(id),
        pitfalls: [...own, ...topic.pitfalls.filter((p) => !theirs.has(p.wrong)).map((p) => ({ wrong: p.wrong, right: p.right, ...(p.note ? { note: p.note } : {}) }))],
        // A beginner is explained to in their own language; from the course's last level on, in the one they learn.
        explainIn: course.levels.indexOf(level) >= course.levels.length - 1 && course.levels.length > 1 ? `simple ${course.subject}` : native,
      }, `${id}-${Date.now().toString(36)}`);
      if (made.faults.length > 0) return `Not kept: the lesson is not sound as data (${made.faults.join('; ')}). Ask again.`;
      if (made.found.length > 0) return `Not kept: a second reading found ${made.found.length === 1 ? 'a mistake' : `${made.found.length} mistakes`} in it.\n${made.found.map((f) => `- "${f.where}": ${f.why}`).join('\n')}\nAsk again, or explain it yourself with these in mind.`;
      kept.taught(made.lesson);
      const standing = kept.standing();
      if (standing[id] === undefined) kept.stands(id, 'explained', `lesson ${made.lesson.id}`);
      return `Kept as ${made.lesson.id}, read through with nothing found; ${id} stands as ${standing[id] ?? 'explained'}. Give it to your learner in your own voice, then exercises on it (tutor_exercises):\n\n${lessonText(made.lesson)}`;
    },
  };

  const answer = {
    spec: {
      name: 'tutor_answer',
      description: 'Hand over your learner\'s answers to exercises that were made for them, each by the exercise\'s id. Each is checked against its key with no model asked and set down; a wrong answer to an exercise on a habit is set down as an observation of that habit too, and a right one as a right use in an exercise. Where the key cannot settle it (another answer may be as right) you are told to judge it yourself. `given` is: for a choice the option\'s words, for a gap the word, for tiles or a sentence to mend the sentence, for a matching the right side in the learner\'s order.',
      parameters: { type: 'object', required: ['answers'], properties: { answers: { type: 'array', items: { type: 'object', required: ['exercise', 'given'], properties: { exercise: { type: 'string' }, given: {} } } } } },
    },
    async run(args: unknown): Promise<string> {
      const given = items(args as Args, 'answers');
      if (given.length === 0) throw new Error('answers is needed: at least one');
      const habitsNow = new Set([...kept.habits().map((h) => h.habit), ...pitfalls.keys()]);
      const out: string[] = [], seen: Observation[] = [];
      for (const g of given) {
        const e = kept.exercise(String(g.exercise)) as Exercise | null;
        if (e === null) { out.push(`${String(g.exercise)}: no exercise of this id was made`); continue; }
        const said = e.kind === 'choose' && typeof g.given === 'string' ? e.options.findIndex((o) => o.trim().toLowerCase() === String(g.given).trim().toLowerCase()) : g.given;
        const v = verdictOn(e, said);
        kept.answered({ exercise: e.id, tests: e.tests, kind: e.kind, verdict: v.verdict, given: typeof g.given === 'string' ? g.given : JSON.stringify(g.given) });
        if (v.verdict !== 'ask' && habitsNow.has(e.tests)) seen.push({ habit: e.tests, ok: v.verdict === 'right', place: 'exercise', said: typeof g.given === 'string' ? g.given : JSON.stringify(g.given), meant: v.expected ?? (typeof g.given === 'string' ? g.given : '') });
        out.push(`${e.id}: ${v.verdict === 'right' ? 'right' : v.verdict === 'wrong' ? `wrong; the key: ${String(v.expected).replace(/[.!?]+$/, '')}${e.after ? `. ${e.after}` : ''}` : `not in the key (${v.expected ?? 'open'}): judge it yourself, and if it shows a habit set that down with tutor_observe`}`);
      }
      if (seen.length > 0) {
        for (const id of new Set(seen.map((o) => o.habit))) { const p = pitfalls.get(id); if (p !== undefined && !kept.habits().some((h) => h.habit === id && h.title !== '')) kept.name(p); }
        kept.observe(seen);
      }
      return out.join('\n');
    },
  };

  // The door is open only where the owner set it up: a port and a key (`./one setup tutor`).
  const port = Number(env.core.setting('door_port')), key = env.core.setting('door_key') ?? '';
  const line = env.core.line();
  const door = Number.isInteger(port) && port > 0 && key !== '' ? () => openDoor({
    port, key, briefing: () => kept.briefing(),
    // From the kit's own tables, which ask no model and hold nothing but the learner's own words: a call cannot wait for a turn,
    // and the agent's whole past is not a voice's to read out. What the talks were about is in the briefing, which the agent wrote.
    recall: async (said) => kept.heard(said.split(/[^\p{L}\p{N}]+/u)).map((h) => `On ${h.day} they said "${h.said}"${h.meant !== h.said ? ` (meant: "${h.meant}")` : ''}.`).join('\n'),
    // A call handed over twice is told once.
    ended: (call) => { if (kept.called(call)) line.emit(callTold(call)); },
  }) : null;

  return { tools: [observe, habits, brief, topics, check, teach, exercises, answer], sensors: door === null ? [] : [door] };
};
