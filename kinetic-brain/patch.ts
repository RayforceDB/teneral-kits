import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

// Kinetic 1.11.12 task_patch_read. Keep bytes, not strings: pages may split a UTF-8 character.
// Bound both memory and round trips even for a broken hub (node patches normally fit 2 MiB).
const LIMIT = 192 * 1024;
const MAX_BYTES = 16 * 1024 * 1024;
type Row = Record<string, unknown>;
const natural = (v: unknown): v is number => typeof v === 'number' && Number.isSafeInteger(v) && v >= 0;
const text = (v: unknown): v is string => typeof v === 'string' && v.length > 0 && v.length <= 1024 && !/[\x00-\x1f\x7f]/.test(v);

function metadata(p: Row, id: string) {
  const { task, state, attempt, repo, kind, number, ref, ref_is_commit, base, draft, draft_rev, relative_to, digest, bytes } = p;
  if (task !== Number(id) || !text(state) || !natural(attempt) || !text(repo) || (kind !== 'issue' && kind !== 'pr')
    || !natural(number) || !text(ref) || ref_is_commit !== /^[0-9a-f]{40}$/.test(ref) || !(base === null || text(base))
    || !(draft === null || natural(draft)) || !(draft_rev === null || natural(draft_rev))
    || !(relative_to === 'ref' || (relative_to === 'draft_revision' && draft && draft_rev))
    || typeof digest !== 'string' || !/^sha256:[0-9a-f]{64}$/.test(digest) || !natural(bytes)) {
    throw new Error('Invalid task_patch_read metadata');
  }
  if (bytes > MAX_BYTES) throw new Error('Stored patch exceeds the 16 MiB local export limit');
  return { task, state, attempt, repo, kind, number, ref, ref_is_commit, base, draft, draft_rev, relative_to, digest, bytes };
}

export async function patchFile(id: unknown, read: (args: Row) => Promise<unknown>, signal?: AbortSignal): Promise<string> {
  if (typeof id !== 'string' || !/^\d{1,15}$/.test(id) || Number(id) < 1) throw new Error('Expected a task id');
  let first: ReturnType<typeof metadata> | undefined;
  const chunks: Buffer[] = [];
  let offset = 0;
  for (;;) {
    signal?.throwIfAborted();
    if (chunks.length >= 512) throw new Error('Too many task_patch_read pages');
    const reply = await read({ id, offset, limit: LIMIT, ...(first ? { digest: first.digest } : {}) });
    signal?.throwIfAborted();
    if (!reply || typeof reply !== 'object' || Array.isArray(reply)) throw new Error('Invalid task_patch_read response');
    const page = reply as Row;
    const info = metadata(page, id);
    first ??= info;
    if (JSON.stringify(info) !== JSON.stringify(first)) throw new Error('Stored patch metadata changed; read again');
    if (page.offset !== offset || page.encoding !== 'base64' || typeof page.data !== 'string' || page.data.length > LIMIT * 4 / 3) {
      throw new Error('Invalid task_patch_read offset or encoding');
    }
    const chunk = Buffer.from(page.data, 'base64');
    const end = offset + chunk.length;
    const eof = end === first.bytes;
    if (chunk.toString('base64') !== page.data || chunk.length !== page.length || end > first.bytes
      || (!chunk.length && !eof) || page.eof !== eof || page.next !== (eof ? null : end)) {
      throw new Error('Invalid task_patch_read data, length or continuation');
    }
    chunks.push(chunk);
    offset = end;
    if (eof) break;
  }
  const patch = Buffer.concat(chunks);
  if (`sha256:${createHash('sha256').update(patch).digest('hex')}` !== first.digest) throw new Error('Stored patch digest mismatch');

  // KitEnv permits system temp. Nothing from the caller or hub becomes a path component.
  const dir = mkdtempSync(join(tmpdir(), 'kinetic-patch-'));
  const path = join(dir, 'stored.patch');
  try {
    writeFileSync(path, patch, { flag: 'wx', mode: 0o600 });
    return JSON.stringify({ path, ...first });
  } catch (error) {
    rmSync(dir, { recursive: true, force: true });
    throw error;
  }
}
