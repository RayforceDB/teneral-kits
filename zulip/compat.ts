import { readFileSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import * as kit from './index';

// The kit's listeners as its tests make them: over the body's real core, from a checkout of the
// species (TENERAL_DIR, or ../teneral beside this repository), with a journal the test holds. A
// test says what the journal holds (`events`), is handed each stimulus (`emit`) and each note
// (`reached`, `checkpoint`), and answers the service itself (`send`). What it says of the owner,
// of who is known and of how the agent listens goes to the core, which is where a kit's listener
// finds them; nothing of that is the kit's own.

const TENERAL = process.env.TENERAL_DIR ?? join(import.meta.dir, '..', '..', 'teneral');
const { bench } = await import(join(TENERAL, 'test', 'body', 'kit-bench.ts'));
export const MANIFEST = JSON.parse(readFileSync(join(import.meta.dir, 'kit.json'), 'utf8'));
const benches: { dispose: () => void; dir: string }[] = [];
/** Takes away every listener made so far, and what it left on the machine. */
export const drop = (): void => { for (const b of benches.splice(0)) { b.dispose(); rmSync(b.dir, { recursive: true, force: true }); } };
type Emit = (s: { source: string; text: string; overheard?: string }) => void;

function over(o: Record<string, any>, emit: Emit) {
  if (o.ownerId === undefined) delete process.env.TENERAL_ZULIP_OWNER_ID; else process.env.TENERAL_ZULIP_OWNER_ID = String(o.ownerId);
  process.env.TENERAL_ZULIP_AMBIENT = o.ambient === true ? '1' : '0';
  delete process.env.TENERAL_ZULIP_CREDENTIALS_FILE;
  // One service of a name at a time, as in a body: the listener made before gives way.
  drop();
  const b = bench('zulip', MANIFEST, {
    owners: o.owners ?? { is: (id: string) => o.ownerId !== undefined && String(o.ownerId) === id, claim: () => false, any: () => true },
    ...(o.who ? { who: o.who } : {}), ...(o.mode ? { mode: o.mode } : {}), ...(o.heard ? { heard: o.heard } : {}), ...(o.peer ? { peer: o.peer } : {}),
    ...(o.entered ? { entered: o.entered } : {}), ...(o.keepImage ? { keepImage: async (bytes: Buffer) => o.keepImage(bytes) } : {}),
    emit,
    held: { events: o.events ?? (() => []), note: (kind: string, data: unknown) => { if (kind === kit.ZULIP_MESSAGE_CURSOR_KIND) o.reached?.(data); else if (kind === kit.ZULIP_QUEUE_CURSOR_KIND) o.checkpoint?.(data); } },
  });
  benches.push(b);
  const { ownerId: _o, owners: _os, who: _w, mode: _m, heard: _h, peer: _p, entered: _e, keepImage: _k, ambient: _a, events: _ev, reached: _r, checkpoint: _c, ...rest } = o;
  return kit.zulipAt({ core: b.core, workspace: b.workspace }, { conversations: false, people: o.ambient === true || o.entered !== undefined, images: o.keepImage !== undefined, ...rest }).options;
}
export const zulipPoller = (o: Record<string, any>, emit: Emit) => kit.zulipPoller(over(o, emit));
export const zulipReactionPoller = (o: Record<string, any>, emit: Emit) => kit.zulipReactionPoller(over(o, emit));
export const zulipLive = (o: Record<string, any>, startMs?: number) => (emit: Emit) => kit.zulipLive(over(o, emit), startMs)();
