// What the tutor keeps of its learner, in a database of the kit's own (teneral's `core.db`):
// real tables on disk, by day. Nothing is updated: an observation, an answer or a change of
// standing is a row, and what stands now is asked of the rows. The asking is the database's:
// how often, how many right since the last wrong, what is due today are queries, not code here.

export interface Db {
  insert: (table: string, rows: Record<string, unknown>[]) => void;
  ask: (source: string) => { rows: number; columns: Record<string, unknown> };
  count: (table: string) => number;
}

/** The layout. Its number changes with any column: a new number is a new, empty database, filled again from the journal's notes of that number. */
export const LAYOUT = { version: 5, tables: {
  // One case: what was said and what was meant, where it was heard, and whether it was right. A right use is an observation too: it is the evidence of mastery.
  observations: { by: 'day', columns: { habit: 'sym', ok: 'bool', place: 'sym', said: 'str', meant: 'str', session: 'str' } },
  // What a habit is: named once when it is first seen, and again when the tutor words it better. A course's pitfall keeps the pitfall's id.
  habits: { by: 'day', columns: { habit: 'sym', topic: 'sym', title: 'str', wrong: 'str', good: 'str' } },
  // An answer to an exercise, with the verdict it got.
  answers: { by: 'day', columns: { exercise: 'str', tests: 'sym', kind: 'sym', verdict: 'sym', given: 'str' } },
  // Where the learner stands with a topic, each time it changed, and on what evidence.
  standing: { by: 'day', columns: { topic: 'sym', stands: 'sym', why: 'str' } },
  // An exercise that was made and passed its checks, whole, for whoever shows it to the learner.
  made: { by: 'day', columns: { id: 'str', tests: 'sym', kind: 'sym', body: 'str' } },
  // A lesson that was made and read through, whole.
  lessons: { by: 'day', columns: { id: 'str', topic: 'sym', title: 'str', body: 'str' } },
  // The briefing of a call, each time one was prepared: the last is the one a call begins with.
  briefings: { by: 'day', columns: { body: 'str' } },
  // A call that ended, as it was handed over.
  calls: { by: 'day', columns: { session: 'str', minutes: 'i64', body: 'str' } },
  // How the learner came: what they said of themselves when they met the tutor in the application, and the level they were placed at.
  met: { by: 'day', columns: { body: 'str' } },
  // What the tutor set for a day: its words to the learner and the units of the session. The last is what the application opens on.
  days: { by: 'day', columns: { body: 'str' } },
  // What was written in the application's chat, by the learner and by the tutor.
  chat: { by: 'day', columns: { who: 'sym', body: 'str' } },
} } as const;

export interface Observation { habit: string; ok: boolean; place: 'call' | 'exercise' | 'chat'; said: string; meant: string; session?: string }
export interface Habit { habit: string; topic: string; title: string; wrong: string; good: string }
export interface Due extends Habit { seen: number; wrongs: number; streak: number; last: string; due: string }

const list = (t: { rows: number; columns: Record<string, unknown> }, column: string): unknown[] => Array.from((t.columns[column] ?? []) as ArrayLike<unknown>);
/** A day as the database gives it, days since 2000-01-01, as `2026-12-13`. */
const dayOf = (n: unknown): string => new Date(Date.UTC(2000, 0, 1) + Number(n) * 86_400_000).toISOString().slice(0, 10);
/** A day as a query writes it. */
const literal = (isoDay: string): string => isoDay.slice(0, 10).replaceAll('-', '.');

/** Not said that many times, so far as counting goes: a habit is checked again at most this many days after its last right use. */
export const LONGEST_DAYS = 64;

// For every habit: how often it was heard, how often wrong, how many right uses in a row since
// the last wrong one, and the day it was last heard. A wrong use makes it due the next day; each
// right use in a row doubles the wait, to LONGEST_DAYS at most.
const TALLY = `(select {from: {observations} by: habit
  seen: (count ok)
  wrongs: (sum (as 'I64 (not ok)))
  streak: (sum (as 'I64 (and ok (== (sums (as 'I64 (not ok))) (sum (as 'I64 (not ok)))))))
  last: (max date)})`;
const NAMED = '(select {from: {habits} by: habit topic: (last topic) title: (last title) wrong: (last wrong) good: (last good)})';
const WAIT = `(as 'I32 (min ${LONGEST_DAYS} (pow 2 streak)))`;

export function store(db: Db) {
  const habitsFrom = (source: string): Due[] => {
    const t = db.ask(source);
    const col = (name: string) => list(t, name);
    return Array.from({ length: t.rows }, (_, i): Due => ({
      habit: String(col('habit')[i]), topic: String(col('topic')[i] ?? ''), title: String(col('title')[i] ?? ''), wrong: String(col('wrong')[i] ?? ''), good: String(col('good')[i] ?? ''),
      seen: Number(col('seen')[i]), wrongs: Number(col('wrongs')[i]), streak: Number(col('streak')[i]), last: dayOf(col('last')[i]), due: dayOf(col('due')[i]),
    }));
  };
  const tallied = `(select {from: (left-join ['habit] ${TALLY} ${NAMED}) habit: habit topic: topic title: title wrong: wrong good: good seen: seen wrongs: wrongs streak: streak last: last due: (+ last ${WAIT})})`;
  return {
    /** Says what a habit is. Said again, the newer wording stands. */
    name(h: Habit): void { db.insert('habits', [{ ...h }]); },
    /** Sets down what was heard: wrong uses and right ones alike. */
    observe(seen: Observation[]): void { db.insert('observations', seen.map((o) => ({ ...o, session: o.session ?? '' }))); },
    /** Every habit with how it stands, the most pressing first: the earliest due, then the most often wrong. */
    habits: (): Due[] => habitsFrom(`(select {from: ${tallied} asc: due desc: wrongs})`),
    /** The habits due for a check on this day or before it, the most pressing first, `most` at most. */
    due: (today: string, most = 5): Due[] => habitsFrom(`(select {from: ${tallied} where: (<= due ${literal(today)}) asc: due desc: wrongs take: ${Math.max(1, Math.trunc(most))}})`),
    /** What a call is to listen for: what is due on this day, and after it what was last wrong and has not been got right since, `most` in all. A habit that was wrong this morning is due tomorrow, and a call this evening should still hear it. */
    focus(today: string, most = 5): Due[] {
      const due = this.due(today, most);
      if (due.length >= most) return due;
      const have = new Set(due.map((h) => h.habit));
      const fresh = habitsFrom(`(select {from: ${tallied} where: (and (== streak 0) (> wrongs 0)) desc: last desc: wrongs})`).filter((h) => !have.has(h.habit));
      return [...due, ...fresh].slice(0, most);
    },
    /** What the learner said that holds any of these words, with what was meant and the day, the latest first, `most` at most. The words are taken as letters and digits only. */
    heard(words: string[], most = 6): { said: string; meant: string; day: string }[] {
      const clean = [...new Set(words.map((w) => w.toLowerCase().replace(/[^a-z0-9]/g, '')).filter((w) => w.length >= 4))].slice(0, 8);
      if (clean.length === 0) return [];
      const t = db.ask(`(select {from: {observations} where: (or ${clean.map((w) => `(>= (str-find (lower said) "${w}") 0)`).join(' ')} false) said: said meant: meant date: date})`);
      return list(t, 'said').map((said, i) => ({ said: String(said), meant: String(list(t, 'meant')[i]), day: dayOf(list(t, 'date')[i]) })).reverse().slice(0, most);
    },
    /** Sets down an answer to an exercise. */
    answered(a: { exercise: string; tests: string; kind: string; verdict: 'right' | 'wrong' | 'ask' | 'withdrawn'; given: string }): void { db.insert('answers', [{ ...a }]); },
    /** Keeps exercises that passed their checks. */
    made(exercises: { id: string; tests: string; kind: string }[]): void { db.insert('made', exercises.map((e) => ({ id: e.id, tests: e.tests, kind: e.kind, body: JSON.stringify(e) }))); },
    /** The exercises made for a topic or habit and not answered yet, the oldest first. */
    waiting(tests: string): unknown[] {
      const t = db.ask(`(select {from: {made} where: (and (== tests '${tests.replace(/[^a-z0-9-]/g, '')}) (not (in id (at (select {from: {answers} exercise: exercise}) 'exercise)))) body: body})`);
      return list(t, 'body').map((body) => JSON.parse(String(body)) as unknown);
    },
    /** What the learner really said wrong in a topic's habits (or in one of them), and what was meant: the latest first, `most` at most. */
    saidWrong(topic: string, most = 6, habit?: string): { said: string; meant: string }[] {
      const clean = (s: string): string => s.replace(/[^a-z0-9-]/g, '');
      const where = habit === undefined ? `(== topic '${clean(topic)})` : `(and (== topic '${clean(topic)}) (== habit '${clean(habit)}))`;
      const t = db.ask(`(select {from: (left-join ['habit] (select {from: {observations} where: (not ok) habit: habit said: said meant: meant date: date}) ${NAMED}) where: ${where} said: said meant: meant})`);
      const all = list(t, 'said').map((said, i) => ({ said: String(said), meant: String(list(t, 'meant')[i]) }));
      return all.reverse().filter((s, i, a) => a.findIndex((o) => o.said === s.said) === i).slice(0, most);
    },
    /** Keeps the briefing prepared for the next call. */
    briefed(body: string): void { db.insert('briefings', [{ body }]); },
    /** The briefing last prepared, or null. */
    briefing(): string | null {
      const t = db.ask('(select {from: {briefings} body: body})');
      const last = list(t, 'body').at(-1);
      return last === undefined ? null : String(last);
    },
    /** Keeps a call that ended; false when this session was already kept. */
    called(call: { session: string; minutes: number; turns: unknown[] }): boolean {
      const held = db.ask(`(select {from: {calls} where: (== session "${call.session.replace(/[^A-Za-z0-9_-]/g, '')}") session: session})`);
      if (held.rows > 0) return false;
      db.insert('calls', [{ session: call.session, minutes: call.minutes, body: JSON.stringify(call.turns) }]);
      return true;
    },
    /** Keeps a lesson that passed its checks. */
    taught(l: { id: string; topic: string; title: string }): void { db.insert('lessons', [{ id: l.id, topic: l.topic, title: l.title, body: JSON.stringify(l) }]); },
    /** How many lessons were given on each topic. */
    lessons(): Record<string, number> {
      const t = db.ask('(select {from: {lessons} by: topic n: (count id)})');
      return Object.fromEntries(list(t, 'topic').map((topic, i) => [String(topic), Number(list(t, 'n')[i])]));
    },
    /** The exercise of this id as it was made, or null. */
    exercise(id: string): unknown {
      const t = db.ask(`(select {from: {made} where: (== id "${id.replace(/[^A-Za-z0-9_-]/g, '')}") body: body})`);
      const body = list(t, 'body').at(-1);
      return body === undefined ? null : JSON.parse(String(body)) as unknown;
    },
    /** The lesson of this id as it was made, or null. */
    lesson(id: string): unknown {
      const t = db.ask(`(select {from: {lessons} where: (== id "${id.replace(/[^A-Za-z0-9_-]/g, '')}") body: body})`);
      const body = list(t, 'body').at(-1);
      return body === undefined ? null : JSON.parse(String(body)) as unknown;
    },
    /** The answers given on a day, in the order they came. */
    answersOn(day: string): { exercise: string; tests: string; verdict: string; given: string }[] {
      const t = db.ask(`(select {from: {answers} where: (and (== date ${literal(day)}) (!= verdict 'withdrawn)) exercise: exercise tests: tests verdict: verdict given: given})`);
      return list(t, 'exercise').map((exercise, i) => ({ exercise: String(exercise), tests: String(list(t, 'tests')[i]), verdict: String(list(t, 'verdict')[i]), given: String(list(t, 'given')[i]) }));
    },
    /** Keeps how the learner came. */
    meet(body: unknown): void { db.insert('met', [{ body: JSON.stringify(body) }]); },
    /** How the learner came, as last said, or null when nobody came yet. */
    met(): unknown {
      const t = db.ask('(select {from: {met} body: body})');
      const last = list(t, 'body').at(-1);
      return last === undefined ? null : JSON.parse(String(last)) as unknown;
    },
    /** Keeps what the tutor set for a day. */
    plan(body: unknown): void { db.insert('days', [{ body: JSON.stringify(body) }]); },
    /** What the tutor last set for a day, with the day it was set on, or null. */
    planned(): { day: string; body: unknown } | null {
      const t = db.ask('(select {from: {days} body: body date: date})');
      const last = list(t, 'body').at(-1);
      return last === undefined ? null : { day: dayOf(list(t, 'date').at(-1)), body: JSON.parse(String(last)) as unknown };
    },
    /** Keeps a line of the application's chat. */
    wrote(who: 'learner' | 'tutor', body: string): void { db.insert('chat', [{ who, body }]); },
    /** The chat, the oldest first, the last `most` lines of it; `n` is a line's place in the whole. */
    chat(most = 200): { n: number; who: string; text: string; day: string }[] {
      const t = db.ask('(select {from: {chat} who: who body: body date: date})');
      return list(t, 'body').map((body, i) => ({ n: i + 1, who: String(list(t, 'who')[i]), text: String(body), day: dayOf(list(t, 'date')[i]) })).slice(-most);
    },
    /** Sets down where the learner now stands with a topic. */
    stands(topic: string, stands: 'explained' | 'practice' | 'mastered', why: string): void { db.insert('standing', [{ topic, stands, why }]); },
    /** Where the learner stands with every topic they have met. */
    standing(): Record<string, string> {
      const t = db.ask('(select {from: {standing} by: topic stands: (last stands)})');
      return Object.fromEntries(list(t, 'topic').map((topic, i) => [String(topic), String(list(t, 'stands')[i])]));
    },
    /** On how many different days a habit, or a topic's habits, were used rightly in free speech (a call or the chat) since they were last wrong: the evidence a topic is mastered by. */
    rightDays(topic: string): number {
      const t = db.ask(`(select {from: (select {from: (left-join ['habit] (select {from: {observations} where: (!= place 'exercise) habit: habit ok: ok date: date}) ${NAMED}) where: (== topic '${topic.replace(/[^a-z0-9-]/g, '')}) by: date oks: (sum (as 'I64 ok)) wrongs: (sum (as 'I64 (not ok)))}) where: (and (> oks 0) (== wrongs 0)) n: (count date)})`);
      return Number(list(t, 'n')[0] ?? 0);
    },
  };
}
