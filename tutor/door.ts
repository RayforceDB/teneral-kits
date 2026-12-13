// The door: how the service that shows the learner their lessons and carries their calls speaks to
// the tutor. It is the kit's own small HTTP server, open only to who holds the key the owner set.
// What comes through it is nobody's word: a call that ended is told to the agent as an event of
// the kit's, and the agent decides what to make of it.
//
//   GET  /briefing   the briefing the tutor last prepared for a call, as text; 404 when there is none
//   POST /call       { session, minutes, turns: [{ who: 'learner' | 'tutor', text }] }: a call that ended
//   POST /recall     { said }: what the learner said before that holds the words of what they just asked, with no model asked
//
// And for the application the learner sees, which shows what the tutor made and decides nothing:
//
//   GET  /course     what is taught and its levels, and the courses a new learner may choose from (`pairs`)
//   GET  /placement  the test a new learner is placed by, with its key; `?course=` for one of the pairs
//   POST /meet       { name, course, level | answers, aims, minutes, days, talk }: a learner came; gives the level they begin at
//   GET  /today      what the tutor set for the day: its words and the units, each whole
//   POST /answer     { exercise, given }: one answer; gives the verdict at once, and wakes nobody
//   POST /done       the session is over: the tutor is told once what was answered
//   GET  /path       the map with where the learner stands, and the habits in work
//   POST /say        { text }: the learner wrote in the chat
//   GET  /chat       the chat

export interface DoorDeps {
  port: number;
  key: string;
  /** The briefing last prepared, or null. */
  briefing: () => string | null;
  /** What the tutor's memory finds for these words, as text; '' when nothing. Asked in the middle of a call, so it asks no model. */
  recall: (said: string) => Promise<string>;
  /** Takes a call that ended. Thrown from: the call was not taken, and the service gives it again. */
  ended: (call: { session: string; minutes: number; turns: { who: 'learner' | 'tutor'; text: string }[] }) => void;
  /** What the application reads, by path: each gives what is sent as JSON. */
  reads?: Record<string, (query: URLSearchParams) => unknown>;
  /** What the application hands over, by path: each takes the body and gives what is sent back. Thrown from: the body was not right, and the reason is said back. */
  takes?: Record<string, (body: Record<string, unknown>) => unknown>;
}

/** The most that is handed to a call of what memory found, in characters: the voice takes 500 tokens at a time. */
export const RECALL_CHARS = 1500;

/** The most of a transcript that is told to the agent at once, in characters: a longer call is told by its end, which is what was last heard. */
export const TRANSCRIPT_CHARS = 24_000;

/** A transcript as the tutor reads it, a line a turn, cut from the front when it is too long. */
export function transcript(turns: { who: string; text: string }[]): string {
  const lines = turns.filter((t) => t.text.trim() !== '').map((t) => `${t.who === 'learner' ? 'Learner' : 'You'}: ${t.text.trim().replace(/\s+/g, ' ')}`);
  let kept = lines.join('\n');
  if (kept.length <= TRANSCRIPT_CHARS) return kept;
  while (kept.length > TRANSCRIPT_CHARS && lines.length > 1) { lines.shift(); kept = lines.join('\n'); }
  return `[the beginning of the call is not shown]\n${kept}`;
}

/** What the agent is told when a call ended. */
export function callTold(call: { session: string; minutes: number; turns: { who: string; text: string }[] }): string {
  return [
    `A voice call with your learner has ended: ${call.minutes} minute${call.minutes === 1 ? '' : 's'}, session ${call.session}. This is what was said, as the speech was transcribed: a word may be misheard, and the learner's pronunciation is not in it.`,
    '',
    transcript(call.turns),
    '',
    'Review it now, while nobody waits: set down what you heard with tutor_observe (place: call, session as above), the errors and the right uses of what they used to get wrong; keep in your own memory what the talk was about and what is worth coming back to; and prepare the briefing of the next call (tutor_briefing). Say nothing to the learner about this unless there is something they should hear.',
  ].join('\n');
}

/** Opens the door. Returns how to close it. */
export function openDoor(d: DoorDeps): () => void {
  const json = (body: unknown, status = 200): Response => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
  const server = Bun.serve({
    port: d.port, hostname: '0.0.0.0',
    async fetch(req) {
      if (req.headers.get('authorization') !== `Bearer ${d.key}`) return json({ error: 'the key is not this door\'s' }, 401);
      const url = new URL(req.url);
      if (req.method === 'GET' && url.pathname === '/briefing') {
        const text = d.briefing();
        return text === null ? json({ error: 'no briefing is prepared' }, 404) : new Response(text, { headers: { 'content-type': 'text/plain; charset=utf-8' } });
      }
      if (req.method === 'POST' && url.pathname === '/recall') {
        let asked: { said?: unknown };
        try { asked = await req.json() as typeof asked; } catch { return json({ error: 'the question is not JSON' }, 400); }
        if (typeof asked.said !== 'string' || asked.said.trim() === '') return json({ found: '' });
        try { return json({ found: (await d.recall(asked.said.slice(0, 500))).slice(0, RECALL_CHARS) }); }
        catch (err) { return json({ found: '', error: err instanceof Error ? err.message : String(err) }); }
      }
      if (req.method === 'POST' && url.pathname === '/call') {
        let call: { session?: unknown; minutes?: unknown; turns?: unknown };
        try { call = await req.json() as typeof call; } catch { return json({ error: 'the call is not JSON' }, 400); }
        if (typeof call.session !== 'string' || !/^[A-Za-z0-9_-]{1,80}$/.test(call.session) || !Array.isArray(call.turns)) return json({ error: 'a call is { session, minutes, turns: [{ who, text }] }' }, 400);
        const turns = (call.turns as { who?: unknown; text?: unknown }[]).filter((t) => (t.who === 'learner' || t.who === 'tutor') && typeof t.text === 'string') as { who: 'learner' | 'tutor'; text: string }[];
        if (!turns.some((t) => t.who === 'learner')) return json({ error: 'the learner said nothing in this call' }, 400);
        try { d.ended({ session: call.session, minutes: Math.max(0, Math.round(Number(call.minutes) || 0)), turns }); }
        catch (err) { return json({ error: err instanceof Error ? err.message : String(err) }, 503); }
        return json({ taken: true });
      }
      const reads = d.reads?.[url.pathname], takes = d.takes?.[url.pathname];
      if (req.method === 'GET' && reads !== undefined) {
        try { return json(reads(url.searchParams)); } catch (err) { return json({ error: err instanceof Error ? err.message : String(err) }, 500); }
      }
      if (req.method === 'POST' && takes !== undefined) {
        let body: unknown;
        try { body = await req.json(); } catch { return json({ error: 'the body is not JSON' }, 400); }
        if (typeof body !== 'object' || body === null || Array.isArray(body)) return json({ error: 'the body is an object' }, 400);
        try { return json(takes(body as Record<string, unknown>)); } catch (err) { return json({ error: err instanceof Error ? err.message : String(err) }, 400); }
      }
      return json({ error: 'not found' }, 404);
    },
  });
  return () => { server.stop(true); };
}
