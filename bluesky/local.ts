import { constants as F } from 'node:fs';
import { open, link, realpath, unlink, stat } from 'node:fs/promises';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { randomUUID } from 'node:crypto';

/** Never read past limit+1, including files that grow after stat. Check that the
 * opened inode is still the target under the trusted root before reading. */
export async function bounded(root: string, name: string, limit: number) {
  const base = await realpath(root);
  const path = resolve(base, name);
  const check = (p: string) => {
    const r = relative(base, p);
    if (!r || r === '..' || r.startsWith('..' + sep) || isAbsolute(r)) throw Error('Outside directory');
  };
  check(path);
  const target = await realpath(path);
  check(target);
  const file = await open(target, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
  try {
    const info = await file.stat();
    const now = await stat(target);
    check(await realpath(target));
    if (!info.isFile() || info.size > limit || info.dev !== now.dev || info.ino !== now.ino) throw Error('Invalid local file');
    const bytes = Buffer.alloc(limit + 1);
    let n = 0;
    while (n <= limit) {
      const { bytesRead } = await file.read(bytes, n, bytes.length - n, n);
      if (!bytesRead) return bytes.subarray(0, n);
      n += bytesRead;
    }
    throw Error('File too large');
  } finally { await file.close(); }
}

/** Publish complete immutable JSON exactly once; a concurrent loser only reads. */
export async function publish(dir: string, name: string, value: unknown) {
  const tmp = join(dir, '.tmp-' + randomUUID());
  const file = await open(tmp, 'wx', 0o600);
  try {
    try { await file.writeFile(JSON.stringify(value)); await file.sync(); } finally { await file.close(); }
    try { await link(tmp, join(dir, name)); } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'EEXIST') return false;
      throw e;
    }
    const directory = await open(dir, 'r');
    try { await directory.sync(); } finally { await directory.close(); }
    return true;
  } finally { await unlink(tmp); }
}
