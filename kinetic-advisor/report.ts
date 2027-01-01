// Reads a task's final report from a Kinetic hub in pages (task_get with report_from), read-only. The hub's contract
// (src/hub/mcp.ts taskReport, context.ts reportSlice): report_from:0 alone gives the first page; every later page needs
// report_from = the page before's next (a UTF-8 byte offset), with report_attempt and report_sha256 from the first page.
// A page is {task, attempt, sha256, bytes, from, next, text}; next is null on the last. The hub refuses a continuation
// whose pins no longer match (the task ran again, or its report changed) or whose offset is not on a UTF-8 character
// boundary of it; it does not check that the offset is the page before's next: the caller gives next, and each page is
// checked here to begin where it was asked. Only those two refusals, word for word, are a rejected continuation.
// Here several contiguous pages are joined per call, all of one attempt and sha256, and never one revision's bytes with
// another's: what does not hold is refused, nothing is started again from 0 behind the caller's back.

import { createHash } from 'node:crypto';

type Row = Record<string, unknown>;
const isRow = (v: unknown): v is Row => typeof v === 'object' && v !== null && !Array.isArray(v);
const HEX = /^[0-9a-f]{64}$/;
/** The hub's refusals of a pinned read, word for word: its pins (mcp.ts taskReport) and its offset (context.ts reportSlice). */
export const PINS_REFUSED = 'Give report_attempt and report_sha256 from the first page; if the report changed, start again at report_from:0';
export const OFFSET_REFUSED = 'from is next of the page before, or 0';

/** A continuation (from > 0) without both pins of the first page: nothing was asked of the hub. */
export class ReportPointerMissing extends Error { override name = 'ReportPointerMissing'; }
/** Arguments that are no continuation at all (a negative offset, a sha256 that is not one): nothing was asked. */
export class ReportContinuationMalformed extends Error { override name = 'ReportContinuationMalformed'; }
/** The hub refused a pinned continuation in its own words: another attempt or report since, or an offset off a UTF-8 boundary. */
export class ReportContinuationRejected extends Error { override name = 'ReportContinuationRejected'; }
/** The hub answered a page that breaks the contract (other pins, a gap, a wrong length), or one too big to show. */
export class ReportPageInvalid extends Error { override name = 'ReportPageInvalid'; }

export interface ReportAsk { task: unknown; from?: unknown; attempt?: unknown; sha256?: unknown; pages?: unknown }
export interface ReportRead {
  task: string; attempt: number; sha256: string; bytes: number;
  /** The byte offset of text's first byte, and of the byte after its last (null: the report ends with text). */
  from: number; next: number | null;
  pages: number; text: string;
  /** Whether text is the whole report and its sha256 was checked here. */
  verified: boolean;
  /** The arguments that read on, exactly; null once next is null. */
  continue: { task: string; from: number; attempt: number; sha256: string } | null;
}
export interface ReportOptions {
  /** One task_get on the hub. */
  call: (args: Row) => Promise<unknown>;
  /** The hub's own words when an error of call is a tool's refusal (isError); null for anything else (no answer, an RPC error). */
  refusal: (err: unknown) => string | null;
  /** The most characters the rendered answer may have (render). */
  cap: number;
  /** Pages per call, at most; the default when the caller gives none. */
  maxPages?: number; defaultPages?: number;
}

/** How a read is shown: this text, whole, is what has to fit the cap. */
export const render = (r: ReportRead) => JSON.stringify(r, null, 1);

const int = (v: unknown, min: number) => typeof v === 'number' && Number.isSafeInteger(v) && v >= min;

function parse(a: ReportAsk, maxPages: number, defaultPages: number) {
  const task = typeof a.task === 'number' && Number.isSafeInteger(a.task) && a.task >= 0 ? String(a.task)
    : typeof a.task === 'string' && /^\d{1,15}$/.test(a.task.trim()) ? a.task.trim() : null;
  if (task === null) throw new ReportContinuationMalformed('task is a task id, such as 345');
  if (a.from !== undefined && !int(a.from, 0)) throw new ReportContinuationMalformed('from is 0 or the next of the read before: a whole number of bytes');
  if (a.attempt !== undefined && !int(a.attempt, 0)) throw new ReportContinuationMalformed('attempt is the attempt of the first page, a whole number');
  if (a.sha256 !== undefined && (typeof a.sha256 !== 'string' || !HEX.test(a.sha256))) throw new ReportContinuationMalformed('sha256 is the sha256 of the first page: 64 lowercase hex digits');
  if (a.pages !== undefined && !(int(a.pages, 1) && (a.pages as number) <= maxPages)) throw new ReportContinuationMalformed(`pages is 1 to ${maxPages}`);
  const from = (a.from as number | undefined) ?? 0;
  const hasA = a.attempt !== undefined, hasS = a.sha256 !== undefined;
  if (hasA !== hasS) throw new ReportPointerMissing(`give both attempt and sha256 of the first page, or neither${from > 0 ? '' : ' to start at 0'}`);
  if (from > 0 && !hasA) throw new ReportPointerMissing('a read from past 0 needs the attempt and sha256 of the first page (the continue of the read before); without them start at from 0');
  const pins = hasA ? { attempt: a.attempt as number, sha256: a.sha256 as string } : null;
  return { task, from, pins, pages: (a.pages as number | undefined) ?? defaultPages };
}

/** One page as the hub answered it, checked against the contract and what was asked. */
function page(v: unknown, task: string, from: number, pins: { attempt: number; sha256: string } | null, bytes: number | null) {
  const bad = (why: string) => new ReportPageInvalid(`the hub answered a page of task ${task} from ${from} that ${why}; nothing of this read is given`);
  if (!isRow(v)) throw bad('is no page');
  const { attempt, sha256, text, next } = v;
  if (String(v.task) !== task) throw bad(`is of task ${String(v.task)}`);
  if (!int(attempt, 0) || typeof sha256 !== 'string' || !HEX.test(sha256) || !int(v.bytes, 0) || typeof text !== 'string') throw bad('lacks attempt, sha256, bytes or text');
  if (pins && (attempt !== pins.attempt || sha256 !== pins.sha256)) throw bad(`is of attempt ${attempt as number}, sha256 ${sha256}, not the pinned attempt ${pins.attempt}, sha256 ${pins.sha256}`);
  if (bytes !== null && v.bytes !== bytes) throw bad(`says the report is ${v.bytes as number} bytes, not ${bytes}`);
  if (v.from !== from) throw bad(`begins at ${String(v.from)}`);
  const total = v.bytes as number, end = next === null ? total : next;
  if (next !== null && !(int(next, 0) && (next as number) > from && (next as number) < total)) throw bad(`gives next ${String(next)}`);
  if (from > total || Buffer.byteLength(text) !== (end as number) - from) throw bad(`has ${Buffer.byteLength(text)} bytes of text for ${from} to ${String(end)}`);
  return { attempt: attempt as number, sha256, bytes: total, next: next as number | null, text };
}

/**
 * Reads up to pages contiguous pages of a task's final report, from ask.from (default 0), pinned to one attempt and sha256:
 * given ones (a continuation) or the first page's. Stops at the last page, at pages, or before a page that would make the
 * rendered answer longer than cap. Throws, giving nothing, when a page is refused or breaks the contract.
 */
export async function readReport(ask: ReportAsk, o: ReportOptions): Promise<ReportRead> {
  const maxPages = o.maxPages ?? 8;
  const { task, from, pins: given, pages } = parse(ask, maxPages, o.defaultPages ?? 4);
  let pins = given, bytes: number | null = null, at = from, next: number | null = from, text = '', got = 0, out: ReportRead | null = null;
  while (got < pages && next !== null) {
    let v: unknown;
    try {
      v = await o.call({ id: task, report_from: at, ...(pins ? { report_attempt: pins.attempt, report_sha256: pins.sha256 } : {}) });
    } catch (err) {
      // Any other refusal under pins (a permission, a disabled tool, no completed report) is passed on as it is.
      const said = pins ? o.refusal(err) : null;
      if (!pins || (said !== PINS_REFUSED && said !== OFFSET_REFUSED)) throw err;
      const at0 = `the hub refused the read of task ${task} from ${at} pinned to attempt ${pins.attempt}, sha256 ${pins.sha256}: `;
      throw new ReportContinuationRejected(said === PINS_REFUSED
        ? `${at0}its report is another since (the task ran again, or the report changed). Nothing of this read is given; pages already read belong to that revision alone: to read the current one, start at from 0 without attempt and sha256`
        : `${at0}${at} is not on a UTF-8 character boundary of that report. Nothing of this read is given; read on from the next of the read before`);
    }
    const p = page(v, task, at, pins, bytes);
    pins ??= { attempt: p.attempt, sha256: p.sha256 };
    bytes = p.bytes;
    const joined = text + p.text, read: ReportRead = {
      task, attempt: pins.attempt, sha256: pins.sha256, bytes, from, next: p.next, pages: got + 1, text: joined,
      verified: from === 0 && p.next === null && createHash('sha256').update(joined).digest('hex') === pins.sha256,
      continue: p.next === null ? null : { task, from: p.next, attempt: pins.attempt, sha256: pins.sha256 },
    };
    if (from === 0 && p.next === null && !read.verified) throw new ReportPageInvalid(`the report of task ${task} read whole does not have the sha256 ${pins.sha256} the hub gave; nothing of this read is given`);
    if (render(read).length > o.cap) {
      if (out) break;
      throw new ReportPageInvalid(`one page of task ${task} from ${at} is too big to show whole here (more than ${o.cap} characters rendered)`);
    }
    out = read; text = joined; next = p.next; got++;
    if (next !== null) at = next;
  }
  return out!;
}
