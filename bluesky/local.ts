import { constants as F } from 'node:fs';
import { open, link, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

export function isLocalFilename(name: string) {
  return !!name && name !== '.' && name !== '..' && !/[\/\\\x00]/.test(name);
}

/** Linux: select one leaf relative to the open trusted directory. */
export async function bounded(root: string, name: string, limit: number) {
  if (process.platform !== 'linux' || !isLocalFilename(name)) throw Error('Expected a local filename');
  const dir = await open(root, F.O_RDONLY | F.O_DIRECTORY | F.O_NOFOLLOW);
  try {
    const file = await open('/proc/self/fd/' + dir.fd + '/' + name, F.O_RDONLY | F.O_NOFOLLOW | F.O_NONBLOCK);
    try {
      const info = await file.stat();
      if (!info.isFile() || info.size > limit) throw Error('Invalid local file');
    const bytes = Buffer.alloc(limit + 1);
    let n = 0;
    while (n <= limit) {
      const { bytesRead } = await file.read(bytes, n, bytes.length - n, n);
      if (!bytesRead) return bytes.subarray(0, n);
      n += bytesRead;
    }
    throw Error('File too large');
    } finally { await file.close(); }
  } finally { await dir.close(); }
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
