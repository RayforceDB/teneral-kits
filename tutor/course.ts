// A course: the map of what is learned, in what order, and how one tells it was learned. One for a
// subject and a native language, the same for every learner of it and changed only by its
// authors. Lessons and exercises are not in it: those the tutor makes for its own learner.

export interface Pitfall {
  /** Its own in the whole course: a learner's habit that began as this pitfall carries the id. */
  id: string;
  title: string;
  wrong: string;
  right: string;
  /** Why speakers of the native language go wrong here, in a line. */
  note?: string;
}

export interface Topic {
  id: string;
  level: string;
  title: string;
  /** What the topic holds, each in a few words. */
  covers: string[];
  /** The topics that come before it, by id. */
  needs: string[];
  /** By what one tells the learner has it: what they do by themselves, in free speech or a free answer. */
  mastered: string;
  /** The errors typical here of speakers of the course's native language. */
  pitfalls: Pitfall[];
}

export interface Course {
  id: string;
  /** What is taught, as it is said to a person. */
  subject: string;
  /** The language taught and the learner's own, as tags (`en`, `ru`). A course of something else than a language has `teaches` equal to `native`. */
  teaches: string;
  native: string;
  /** From the first to the last. */
  levels: string[];
  topics: Topic[];
}

/** Where a learner stands with a topic. Exercises take it to `practice`; only free use makes it `mastered`. */
export type Standing = 'new' | 'explained' | 'practice' | 'mastered';

const blank = (s: unknown): boolean => typeof s !== 'string' || s.trim() === '';

/** What is wrong with a course as data; empty when nothing is. */
export function faultsOfCourse(c: Course): string[] {
  const faults: string[] = [];
  const byId = new Map<string, Topic>();
  for (const t of c.topics) {
    if (byId.has(t.id)) faults.push(`two topics have the id ${t.id}`);
    byId.set(t.id, t);
  }
  const rank = (level: string): number => c.levels.indexOf(level);
  const pitfalls = new Set<string>();
  for (const t of c.topics) {
    if (blank(t.id) || blank(t.title)) faults.push(`a topic has no id or no title (${t.id || t.title || '?'})`);
    if (rank(t.level) < 0) faults.push(`${t.id} is of the level ${t.level}, which the course does not have`);
    if (t.covers.length === 0) faults.push(`${t.id} does not say what it covers`);
    if (blank(t.mastered)) faults.push(`${t.id} does not say by what it is mastered`);
    for (const need of t.needs) {
      const needed = byId.get(need);
      if (needed === undefined) faults.push(`${t.id} needs ${need}, which is no topic of the course`);
      else if (rank(needed.level) > rank(t.level) && rank(t.level) >= 0) faults.push(`${t.id} (${t.level}) needs ${need}, which is of a later level (${needed.level})`);
    }
    for (const p of t.pitfalls) {
      if (pitfalls.has(p.id)) faults.push(`two pitfalls have the id ${p.id}`);
      pitfalls.add(p.id);
      if (blank(p.id) || blank(p.title) || blank(p.wrong) || blank(p.right)) faults.push(`a pitfall of ${t.id} lacks an id, a title, a wrong form or a right one`);
      else if (p.wrong === p.right) faults.push(`the pitfall ${p.id} of ${t.id} has the same wrong and right form`);
    }
  }
  // What is left once every topic whose needs are placed has been placed needs itself, through others or directly.
  const placed = new Set<string>();
  for (let moved = true; moved;) {
    moved = false;
    for (const t of c.topics) if (!placed.has(t.id) && t.needs.every((n) => placed.has(n) || !byId.has(n))) { placed.add(t.id); moved = true; }
  }
  const circle = [...byId.keys()].filter((id) => !placed.has(id));
  if (circle.length > 0) faults.push(`the topics need each other in a circle: ${circle.sort().join(', ')}`);
  return faults;
}

/** The topics in an order one can learn them in: level by level, each after what it needs, otherwise as the course lists them. */
export function inOrder(c: Course): Topic[] {
  const out: Topic[] = [];
  const placed = new Set<string>();
  for (const level of c.levels) {
    const left = c.topics.filter((t) => t.level === level);
    while (left.length > 0) {
      const at = left.findIndex((t) => t.needs.every((n) => placed.has(n) || !c.topics.some((o) => o.id === n)));
      const [next] = left.splice(at < 0 ? 0 : at, 1);
      out.push(next!); placed.add(next!.id);
    }
  }
  return out;
}

/** The topics a learner may work on now, in order: not mastered yet, with everything they need at least in practice. */
export function open(c: Course, standing: Readonly<Record<string, Standing>>): Topic[] {
  const ready = (id: string): boolean => standing[id] === 'practice' || standing[id] === 'mastered';
  return inOrder(c).filter((t) => standing[t.id] !== 'mastered' && t.needs.every(ready));
}
