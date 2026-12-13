import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { briefing, type Call } from './briefing';
import { faultsOfCourse, inOrder, open, type Course, type Standing } from './course';
import { items as placementItems, placed } from './placement';
import { faultsOfExercise, type Exercise, type Lesson } from './shapes';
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
/** The pictures an application has for the subject of a talk. */
export const SCENES = ['hello', 'home', 'family', 'work', 'study', 'city', 'travel', 'food', 'shopping', 'weekend', 'movies', 'music', 'sport', 'nature', 'plans', 'tech'] as const as readonly string[];
/** A language's tag as it is said to a model. */
const NATIVE: Record<string, string> = { uk: 'Ukrainian', ru: 'Russian', en: 'English', es: 'Spanish', de: 'German', fr: 'French' };

export default (env: { dir: string; core: Core }) => {
  const kept = store(env.core.db(LAYOUT));
  // Every course the kit holds. Which one this learner follows is said when they are met (the pair of languages they
  // chose); until then, and where nobody is met through an application, it is the one the owner set, or the first.
  const courses = new Map<string, { course: Course; template: string }>();
  for (const name of readdirSync(join(env.dir, 'courses')).sort()) {
    const dir = join(env.dir, 'courses', name);
    if (!existsSync(join(dir, 'course.json'))) continue;
    const c = JSON.parse(readFileSync(join(dir, 'course.json'), 'utf8')) as Course;
    const faults = faultsOfCourse(c);
    if (faults.length > 0) throw new Error(`the course ${c.id} is not sound: ${faults.join('; ')}`);
    courses.set(c.id, { course: c, template: readFileSync(join(dir, 'briefing.md'), 'utf8') });
  }
  let course!: Course, template!: string;
  let pitfalls = new Map<string, Habit>();
  const follow = (id: string): void => {
    const c = courses.get(id);
    if (c === undefined) throw new Error(`${id} is no course of this kit; it has: ${[...courses.keys()].join(', ')}`);
    course = c.course; template = c.template;
    pitfalls = new Map(c.course.topics.flatMap((t) => t.pitfalls.map((p) => [p.id, { habit: p.id, topic: t.id, title: p.title, wrong: p.wrong, good: p.right }] as const)));
  };
  follow(env.core.setting('course') ?? 'english-ru');
  // The course a learner chose stands over the owner's setting. It is read when it is first needed, not while the kit loads.
  let chosen = false;
  const theirs = (): void => {
    if (chosen) return;
    chosen = true;
    const met = kept.met() as { course?: string } | null;
    if (typeof met?.course === 'string' && courses.has(met.course)) follow(met.course);
  };

  /** Puts a learner on the map at a level: every topic before it is taken as in practice. Gives how many were. Only what is not yet as far: a place given later never takes back what the learner showed. */
  const placeAt = (level: string): number => {
    const at = course.levels.indexOf(level);
    if (at < 0) throw new Error(`${level} is no level of the course ${course.id}; it has: ${course.levels.join(', ')}`);
    const standing = kept.standing() as Record<string, Standing>;
    const below = course.topics.filter((t) => course.levels.indexOf(t.level) < at && (standing[t.id] === undefined || standing[t.id] === 'explained'));
    for (const t of below) kept.stands(t.id, 'practice', `placed at ${level}`);
    return below.length;
  };

  interface Taken { exercise: string; verdict: 'right' | 'wrong' | 'ask' | 'unknown'; expected?: string; after?: string }
  /** Takes answers to exercises that were made: each is checked against its key and set down, and what it shows of a habit is set down with it. */
  const take = (given: Args[]): Taken[] => {
    const habitsNow = new Set([...kept.habits().map((h) => h.habit), ...pitfalls.keys()]);
    const out: Taken[] = [], seen: Observation[] = [];
    for (const g of given) {
      const e = kept.exercise(String(g.exercise)) as Exercise | null;
      if (e === null) { out.push({ exercise: String(g.exercise), verdict: 'unknown' }); continue; }
      const said = e.kind === 'choose' && typeof g.given === 'string' ? e.options.findIndex((o) => o.trim().toLowerCase() === String(g.given).trim().toLowerCase()) : g.given;
      const v = verdictOn(e, said);
      const as = typeof g.given === 'string' ? g.given : e.kind === 'choose' && typeof g.given === 'number' ? e.options[g.given] ?? '' : JSON.stringify(g.given);
      kept.answered({ exercise: e.id, tests: e.tests, kind: e.kind, verdict: v.verdict, given: as });
      if (v.verdict !== 'ask' && habitsNow.has(e.tests)) seen.push({ habit: e.tests, ok: v.verdict === 'right', place: 'exercise', said: as, meant: v.expected ?? as });
      out.push({ exercise: e.id, verdict: v.verdict, ...(v.expected !== undefined ? { expected: v.expected } : {}), ...(e.after ? { after: e.after } : {}) });
    }
    if (seen.length > 0) {
      for (const id of new Set(seen.map((o) => o.habit))) { const p = pitfalls.get(id); if (p !== undefined && !kept.habits().some((h) => h.habit === id && h.title !== '')) kept.name(p); }
      kept.observe(seen);
    }
    return out;
  };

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
        about, subjects: lines(a, 'subjects'), spent: lines(a, 'spent'), ...(topic ? { topic: topic.title } : {}), own: NATIVE[course.native] ?? course.native,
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
        const below = placeAt(level);
        const now = open(course, kept.standing() as Record<string, Standing>);
        return `Placed at ${level}: ${below} topic${below === 1 ? '' : 's'} of the levels before it taken as in practice, none as mastered. Open now: ${now.map((t) => t.id).join(', ')}.`;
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
      description: 'Have a card made for your learner on ONE pattern: read in two minutes, in their own language, begun from a sentence they really said. It is not a chapter of grammar and never stands alone: it goes with a talk. Before a talk it is the warm-up, the one pattern today\'s subject will need; after a talk it is the review, the error that cost them most there. Give the `topic` and, where you can, the one `habit` it is about (theirs, or a pitfall of the course), and `talk`: what the talk is about, so that its examples are ones they could say there. One request writes it; it is checked as data; a second request reads every sentence and rule for mistakes. A card in which a mistake is found is not kept, and you are told what was found.',
      parameters: { type: 'object', required: ['topic', 'level'], properties: { topic: { type: 'string', description: 'A topic\'s id' }, level: { type: 'string' }, habit: { type: 'string', description: 'The one habit or pitfall of that topic the card is about, by id' }, talk: { type: 'string', description: 'What the talk it goes with is about, in a few words' }, about: { type: 'array', items: { type: 'string' }, description: 'What this learner cares about, for the examples' } } },
    },
    async run(args: unknown): Promise<string> {
      theirs();
      const a = args as Args;
      const id = text(a, 'topic');
      const topic = course.topics.find((t) => t.id === id);
      if (topic === undefined) throw new Error(`${id} is no topic of the course ${course.id}`);
      const level = text(a, 'level');
      const one = typeof a.habit === 'string' && a.habit.trim() !== '' ? a.habit.trim() : undefined;
      if (one !== undefined && !topic.pitfalls.some((p) => p.id === one) && !kept.habits().some((h) => h.habit === one && h.topic === id)) throw new Error(`${one} is no pitfall of ${id} and no habit of this learner in it`);
      const own = kept.habits().filter((h) => h.topic === id && h.wrongs > 0 && (one === undefined || h.habit === one)).map((h) => ({ wrong: h.wrong, right: h.good, note: `this learner's own, heard wrong ${h.wrongs} time${h.wrongs === 1 ? '' : 's'}` }));
      const heard = new Set(own.map((p) => p.wrong));
      const native = NATIVE[course.native] ?? course.native;
      const made = await makeLesson(env.core.model, {
        topic: id, title: topic.title, covers: topic.covers, level, teaches: course.subject, native, about: lines(a, 'about'), said: kept.saidWrong(id, 6, one),
        ...(typeof a.talk === 'string' && a.talk.trim() !== '' ? { talk: a.talk.trim().slice(0, 200) } : {}),
        pitfalls: [...own, ...topic.pitfalls.filter((p) => !heard.has(p.wrong) && (one === undefined || p.id === one)).map((p) => ({ wrong: p.wrong, right: p.right, ...(p.note ? { note: p.note } : {}) }))],
        // Explained in their own language at every level: a card read in two minutes is not where one practises reading.
        explainIn: native,
      }, `${id}-${Date.now().toString(36)}`);
      if (made.faults.length > 0) return `Not kept: the lesson is not sound as data (${made.faults.join('; ')}). Ask again.`;
      if (made.found.length > 0) return `Not kept: a second reading found ${made.found.length === 1 ? 'a mistake' : `${made.found.length} mistakes`} in it.\n${made.found.map((f) => `- "${f.where}": ${f.why}`).join('\n')}\nAsk again, or explain it yourself with these in mind.`;
      kept.taught(made.lesson);
      const standing = kept.standing();
      if (standing[id] === undefined) kept.stands(id, 'explained', `lesson ${made.lesson.id}`);
      return `Kept as ${made.lesson.id}, read through with nothing found; ${id} stands as ${standing[id] ?? 'explained'}. Where your learner has the application, it shows them the card once you put it in a day (tutor_today), before the talk or after it; otherwise give it in your own voice. Then a few exercises on the same pattern (tutor_exercises):\n\n${lessonText(made.lesson)}`;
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
      return take(given).map((v) => `${v.exercise}: ${v.verdict === 'unknown' ? 'no exercise of this id was made' : v.verdict === 'right' ? 'right' : v.verdict === 'wrong' ? `wrong; the key: ${String(v.expected).replace(/[.!?]+$/, '')}${v.after ? `. ${v.after}` : ''}` : `not in the key (${v.expected ?? 'open'}): judge it yourself, and if it shows a habit set that down with tutor_observe`}`).join('\n');
    },
  };

  // What the application opens on: the tutor's words for the day and the units of the session, in order.
  type Unit = { kind: 'lesson'; lesson: string } | { kind: 'exercises'; on: string } | { kind: 'talk'; minutes: number; subject: string; scene: string };
  const titleOf = (id: string): string => course.topics.find((t) => t.id === id)?.title ?? kept.habits().find((h) => h.habit === id)?.title ?? pitfalls.get(id)?.title ?? id;
  const day = {
    spec: {
      name: 'tutor_today',
      description: `Set what your learner sees when they open the application. The day is built round the talk by voice: it is the lesson, and the rest serves it. Before a talk, set: a card on the one pattern the talk will need (\`lesson\`), a few exercises on it (\`on\`), then the talk (\`minutes\`, its \`subject\` and a \`scene\`). The units before the talk are its warm-up, three minutes at most. After you reviewed a call, set the day again without a talk: a card on the error that cost them most in it, begun from their own sentence, and exercises made of what they said; a next talk is added when its briefing is ready. Make the card and the exercises first. What you set stands until you set it again. Scenes: ${SCENES.join(', ')}.`,
      parameters: { type: 'object', required: ['note', 'units'], properties: {
        note: { type: 'string', description: 'Two or three sentences to the learner in their own language, as you would say them: what you will talk about today and why, from what you know of them and what you heard last time. Not a list of the units, and no grammar terms' },
        units: { type: 'array', items: { type: 'object', required: ['kind'], properties: { kind: { type: 'string', enum: ['lesson', 'exercises', 'talk'] }, lesson: { type: 'string' }, on: { type: 'string' }, minutes: { type: 'integer' }, subject: { type: 'string', description: 'For a talk: what it is about, in the learner\'s own language, as an inviting line of a few words; the same subject its briefing offers first' }, scene: { type: 'string', enum: [...SCENES], description: 'For a talk: the picture nearest its subject' } } } },
      } },
    },
    async run(args: unknown): Promise<string> {
      const a = args as Args;
      const note = text(a, 'note');
      if (note.length > 700) throw new Error('note is two or three sentences: at most 700 characters');
      const asked = items(a, 'units');
      if (asked.length === 0 || asked.length > 6) throw new Error('units holds one to six units');
      if (asked.filter((u) => u.kind === 'talk').length > 1) throw new Error('a day has one talk');
      const units: Unit[] = asked.map((u) => {
        if (u.kind === 'lesson') { const id = text(u, 'lesson'); if (kept.lesson(id) === null) throw new Error(`no lesson of the id ${id} was made: make it with tutor_lesson first`); return { kind: 'lesson', lesson: id }; }
        if (u.kind === 'exercises') { const on = text(u, 'on'); if (kept.waiting(on).length === 0) throw new Error(`no exercises wait on ${on}: make them with tutor_exercises first`); return { kind: 'exercises', on }; }
        if (u.kind === 'talk') {
          const minutes = Math.trunc(Number(u.minutes)); if (!(minutes >= 1 && minutes <= 60)) throw new Error('a talk has minutes, 1 to 60');
          const subject = text(u, 'subject'); if (subject.length > 90) throw new Error('the subject of a talk is a line of a few words: at most 90 characters');
          if (!SCENES.includes(String(u.scene))) throw new Error(`a talk has a scene, one of: ${SCENES.join(', ')}`);
          return { kind: 'talk', minutes, subject, scene: String(u.scene) };
        }
        throw new Error('a unit is a lesson, exercises or a talk');
      });
      kept.plan({ note, units });
      return `Set. They will see your words and: ${units.map((u) => (u.kind === 'lesson' ? `the lesson ${u.lesson}` : u.kind === 'exercises' ? `${kept.waiting(u.on).length} exercises on ${u.on}` : `a talk of ${u.minutes} minutes on "${u.subject}"`)).join(', then ')}.${units.some((u) => u.kind === 'talk') && kept.briefing() === null ? ' No briefing is prepared for the talk yet: make it with tutor_briefing.' : ''}`;
    },
  };

  const tell = {
    spec: {
      name: 'tutor_tell',
      description: 'Say something to your learner in the application: it appears in their chat with you, whole. This is the only way your words reach them there: an ordinary reply of yours is not shown to them. Use it to answer what they wrote, to say what you found in an answer that was yours to judge, and when you have something worth their hearing; not for every event you are told of.',
      parameters: { type: 'object', required: ['text'], properties: { text: { type: 'string' } } },
    },
    async run(args: unknown): Promise<string> {
      const said = text(args as Args, 'text');
      if (said.length > 2000) throw new Error('at most 2000 characters at a time');
      kept.wrote('tutor', said);
      return 'Told: it is in their chat.';
    },
  };

  // What the application asks for through the door. Nothing here asks a model.
  const reads: Record<string, (query: URLSearchParams) => unknown> = {
    '/course': () => { theirs(); return { id: course.id, subject: course.subject, teaches: course.teaches, native: course.native, levels: course.levels, pairs: [...courses.values()].map(({ course: c }) => ({ id: c.id, subject: c.subject, teaches: c.teaches, native: c.native, levels: c.levels })) }; },
    '/placement': (query) => { theirs(); const of = courses.get(query.get('course') ?? '')?.course ?? course; return { course: of.id, items: placementItems(of) }; },
    '/today': () => {
      theirs();
      const met = kept.met() as { name?: string; level?: string } | null;
      if (met === null) return { met: false };
      const planned = kept.planned() as { day: string; body: { note: string; units: Unit[] } } | null;
      const units = planned === null ? [] : planned.body.units.map((u) => (
        u.kind === 'lesson' ? { kind: u.kind, lesson: kept.lesson(u.lesson) as Lesson | null }
        : u.kind === 'exercises' ? { kind: u.kind, on: u.on, title: titleOf(u.on), exercises: kept.waiting(u.on) }
        : u)).filter((u) => u.kind !== 'lesson' || u.lesson !== null);
      return { met: true, name: met.name ?? '', level: met.level ?? '', day: planned?.day ?? null, note: planned?.body.note ?? null, units, briefed: kept.briefing() !== null };
    },
    '/path': () => {
      theirs();
      const standing = kept.standing();
      return {
        levels: course.levels,
        topics: inOrder(course).map((t) => ({ id: t.id, level: t.level, title: t.title, covers: t.covers, stands: standing[t.id] ?? 'new' })),
        habits: kept.habits().filter((h) => h.title !== '').map((h) => ({ habit: h.habit, topic: h.topic, title: h.title, wrong: h.wrong, right: h.good, seen: h.seen, wrongs: h.wrongs, streak: h.streak, last: h.last, due: h.due })),
      };
    },
    '/chat': () => ({ lines: kept.chat() }),
  };
  const takes = (emit: (text: string) => void): Record<string, (body: Args) => unknown> => ({
    '/meet': (b) => {
      const was = kept.met() as { level?: string } | null;
      if (was !== null) return { level: was.level, already: true };
      // The pair of languages they chose is the course they follow from here on.
      if (typeof b.course === 'string') follow(b.course);
      chosen = true;
      const name = text(b, 'name').slice(0, 80);
      const tested = typeof b.answers === 'object' && b.answers !== null ? placed(course, b.answers as Record<string, unknown>) : null;
      const level = tested?.level ?? text(b, 'level');
      const below = placeAt(level);
      const aims = typeof b.aims === 'string' ? b.aims.trim().slice(0, 500) : '';
      const minutes = Math.min(60, Math.max(5, Math.trunc(Number(b.minutes)) || 15)), days = Math.min(7, Math.max(1, Math.trunc(Number(b.days)) || 5)), talk = b.talk !== false;
      // What they picked wrong in the test is the first that is heard of their habits; what they did not know is no habit.
      const picked = tested === null ? [] : placementItems(course).filter((i) => { const g = (b.answers as Record<string, unknown>)[i.id]; return (g === 0 || g === 1) && g !== i.answer; });
      if (picked.length > 0) {
        for (const i of picked) kept.name(pitfalls.get(i.id)!);
        kept.observe(picked.map((i) => ({ habit: i.id, ok: false, place: 'exercise' as const, said: i.options[1 - i.answer]!, meant: i.options[i.answer]! })));
      }
      kept.meet({ name, course: course.id, level, aims, minutes, days, talk, by: tested === null ? 'word' : 'test', ...(tested === null ? {} : { right: tested.right, of: tested.of }) });
      emit([
        `A new learner has come to you through the application. Name: ${name}. Their own language is ${NATIVE[course.native] ?? course.native}; they learn ${course.subject}.`,
        tested === null
          ? `Level: ${level}, by their own word, with no test.`
          : `Level: ${level}, by the placement test: ${tested.right} of ${tested.of} right (${course.levels.map((l) => `${l}: ${tested.byLevel[l]?.right ?? 0}/${tested.byLevel[l]?.of ?? 0}`).join(', ')}).${picked.length === 0 ? '' : ` They chose the wrong form in: ${picked.map((i) => i.id).join(', ')}; these are set down as their first habits.`} The test is a first guess of a few minutes: move them (tutor_topics, place) when their speech shows otherwise.`,
        `They are on the map: ${below} topic${below === 1 ? '' : 's'} before ${level} taken as in practice.`,
        aims === '' ? 'They did not say what they want it for: ask when you talk.' : `What they want it for, in their words: ${aims}`,
        `They asked for sessions of about ${minutes} minutes, ${days} day${days === 1 ? '' : 's'} a week, ${talk ? 'with a talk by voice' : 'without talks by voice for now'}.`,
        '',
        `Keep who they are in your own memory. Then make ready what they see first${talk ? ': a first talk to get acquainted. Choose its subject from what they said they want; make its briefing (tutor_briefing); a card on the one pattern that talk will need most at their level (tutor_lesson with talk) and three or four exercises on it (tutor_exercises) as its warm-up; and set the day (tutor_today): the card, the exercises, the talk with its subject and scene' : ': a card on the open pattern that fits them best (tutor_lesson), exercises on it (tutor_exercises), and set the day (tutor_today)'}. Greet them in a few words with tutor_tell, in their own language: they are waiting on the first screen.`,
      ].join('\n'));
      return { level, ...(tested === null ? {} : { right: tested.right, of: tested.of }) };
    },
    '/answer': (b) => {
      const [v] = take([{ exercise: text(b, 'exercise'), given: b.given }]);
      if (v!.verdict === 'unknown') throw new Error(`no exercise of the id ${v!.exercise} was made`);
      return v;
    },
    '/done': () => {
      const answers = kept.answersOn(today());
      const count = (v: string): number => answers.filter((x) => x.verdict === v).length;
      const shown = answers.filter((x) => x.verdict !== 'right').map((x) => {
        const e = kept.exercise(x.exercise) as Exercise | null;
        return `- ${x.exercise} (${x.tests}, ${x.verdict === 'ask' ? 'yours to judge' : 'wrong'}): ${e === null ? '' : `${e.kind === 'mend' ? `${e.prompt} ${e.wrong}` : e.kind === 'translate' ? `${e.prompt} ${e.from}` : e.prompt} — `}they gave "${x.given}"`;
      });
      emit([
        `Your learner finished a session in the application. Answers today: ${answers.length}; right ${count('right')}, wrong ${count('wrong')}, yours to judge ${count('ask')}. All are set down already.`,
        ...shown,
        '',
        `${count('ask') > 0 ? 'Judge the ones that are yours: set down what they show (tutor_observe), and tell the learner what you found (tutor_tell). ' : ''}Then make the next session ready while nobody waits: a lesson or exercises where they are needed, and set the day (tutor_today) with new words from you.`,
      ].join('\n'));
      return { told: true, answers: answers.length };
    },
    '/say': (b) => {
      const said = text(b, 'text').slice(0, 4000);
      kept.wrote('learner', said);
      emit(`Your learner wrote to you in the application's chat:\n\n${said}\n\nAnswer them with tutor_tell. If it is in the language they learn, set down what you heard (tutor_observe, place: chat).`);
      return { taken: true };
    },
  });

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
    reads: Object.fromEntries(Object.entries(reads).map(([path, read]) => [path, (query: URLSearchParams) => { theirs(); return read(query); }])),
    takes: Object.fromEntries(Object.entries(takes((said) => line.emit(said))).map(([path, take]) => [path, (body: Args) => { theirs(); return take(body); }])),
  }) : null;

  // Whatever is asked first, the course is the one the learner chose.
  const tools = [observe, habits, brief, topics, check, teach, exercises, answer, day, tell].map((t) => ({ ...t, run: (args: unknown): Promise<string> => { theirs(); return t.run(args); } }));
  return { tools, sensors: door === null ? [] : [door] };
};
