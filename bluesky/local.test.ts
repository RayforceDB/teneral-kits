import { test, expect } from 'bun:test';
import { mkdtemp, writeFile, rm, mkdir, symlink } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { bounded } from './local';

test('bounded reads one regular file directly under the root up to the exact limit', async () => {
  const root = await mkdtemp(join(tmpdir(), 'kit-input-'));
  try {
    await writeFile(join(root, 'sample'), 'abc');
    await mkdir(join(root, 'folder'));
    await symlink('sample', join(root, 'alias'));
    expect((await bounded(root, 'sample', 3)).toString()).toBe('abc');
    await expect(bounded(root, 'sample', 2)).rejects.toThrow();
    for (const name of ['alias', 'folder', './sample', join(root, 'sample')]) {
      await expect(bounded(root, name, 3)).rejects.toThrow();
    }
  } finally { await rm(root, {recursive: true, force: true}); }
});
