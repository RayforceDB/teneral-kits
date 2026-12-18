import { closeSync, fstatSync, openSync, readSync } from 'node:fs';

// Whether the lead can think now, read from the body's own journal: the body writes a note `turn.failed` for each
// turn its model's provider failed (a limit, a key, an outage, no answer), with what the provider said and when it
// tries again, and a refusal it gives up on as a reply `[not from the model] ...`. A turn the model answered is
// an `assistant` record with its usage. The kit tells the hub (lead.status), so the people who write to the lead
// see why no answer comes, instead of silence: the body itself cannot say it, its model is what failed.
// Only a category (reasonOf, a fixed phrase) and the times leave the body: what the provider said may name an
// account, an organization, a request or part of a key, and it is read here only to pick the category.

export type Health = { state: 'ok' | 'unavailable'; reason?: string; retry_at?: number | null; since: number };
type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);

/** Why, in a few words, from what the provider said (the error's message, or its refusal): one of a fixed set, never its text. */
export function reasonOf(message: string, kind?: string): string {
  if (kind === 'own') return 'an error in its own code';
  if (/\b429\b|rate.?limit|usage.?limit|quota|too many requests|limit (was )?reached|exceeded/i.test(message)) return 'a usage or rate limit of its model';
  if (/\b40[13]\b|unauthori[sz]ed|forbidden|invalid.{0,20}key|authentication|expired|not eligible|subscription/i.test(message)) return 'its provider refuses its key or account';
  if (/\b5\d\d\b|overloaded|server error|bad gateway|service unavailable|internal error/i.test(message)) return 'its model\'s provider is failing';
  if (/timed? ?out|ECONN|ENOTFOUND|EAI_AGAIN|network|fetch failed|socket|no answer|not reachable/i.test(message)) return 'its model\'s provider cannot be reached';
  if (kind === 'refused' || kind === 'long') return 'its provider refuses the request';
  return 'its model\'s provider fails';
}

/** What one journal record says of the model, or null when it says nothing of it. */
export function healthOf(e: unknown, now = Date.now()): Omit<Health, 'since'> | null {
  if (!isRow(e)) return null;
  if (e.type === 'note' && e.kind === 'turn.failed' && isRow(e.data)) {
    const d = e.data, message = typeof d.message === 'string' ? d.message : '';
    const at = typeof d.retryAt === 'string' ? Date.parse(d.retryAt) : NaN;
    return { state: 'unavailable', reason: reasonOf(message, typeof d.kind === 'string' ? d.kind : undefined), retry_at: Number.isFinite(at) && at > now - 60_000 ? at : null };
  }
  if (e.type === 'assistant') {
    const text = typeof e.text === 'string' ? e.text : '';
    // The body gave up on a request the provider refuses: said as a reply, not from the model.
    if (text.startsWith('[not from the model]')) {
      const first = text.split('\n')[0]!.replace(/^\[not from the model\]\s*/, '');
      return { state: 'unavailable', reason: reasonOf(first, 'refused'), retry_at: null };
    }
    if (isRow(e.usage)) return { state: 'ok' };
  }
  return null;
}

/** Folds a record into the health: unavailability keeps when it began; ok is ok. */
export function fold(was: Health | null, e: unknown, now = Date.now()): Health | null {
  const h = healthOf(e, now);
  if (h === null) return was;
  const ts = isRow(e) && typeof e.ts === 'string' ? Date.parse(e.ts) : NaN;
  const at = Number.isFinite(ts) ? ts : now;
  if (h.state === 'ok') return was?.state === 'ok' ? was : { state: 'ok', since: at };
  return { ...h, since: was?.state === 'unavailable' ? was.since : at };
}

const same = (a: Health | null, b: Health | null) => JSON.stringify(a) === JSON.stringify(b);

/**
 * A sensor that reads what the journal gains, every `everyMs`, and calls `told` with the health each time it changes.
 * It starts from the journal's last `tailBytes`, so the health at the start is what the last records say.
 */
export function watchJournal(path: string, told: (h: Health) => void, o: { everyMs?: number; tailBytes?: number } = {}): () => () => void {
  return () => {
    let offset = -1, rest = '', health: Health | null = null, timer: ReturnType<typeof setInterval> | undefined;
    const read = () => {
      let fd: number;
      try { fd = openSync(path, 'r'); } catch { return; }
      try {
        const size = fstatSync(fd).size;
        if (offset < 0) offset = Math.max(0, size - (o.tailBytes ?? 512 * 1024));
        if (size < offset) { offset = 0; rest = ''; }
        if (size === offset) return;
        const buf = Buffer.alloc(Math.min(size - offset, 4 * 1024 * 1024));
        const n = readSync(fd, buf, 0, buf.length, offset);
        offset += n;
        const lines = (rest + buf.subarray(0, n).toString('utf8')).split('\n');
        rest = lines.pop() ?? '';
        let next = health;
        for (const l of lines) {
          if (!l.includes('"turn.failed"') && !l.startsWith('{"type":"assistant"')) continue;
          try { next = fold(next, JSON.parse(l)); } catch { /* a line cut at the tail's start */ }
        }
        if (next !== null && !same(next, health)) { health = next; told(next); }
      } finally { closeSync(fd); }
    };
    read();
    timer = setInterval(read, o.everyMs ?? 5000);
    return () => { if (timer !== undefined) clearInterval(timer); };
  };
}
