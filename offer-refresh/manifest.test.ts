import { expect, test } from 'bun:test';
import { readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';

test('the directory advertised on PATH contains both executable commands', () => {
  const manifest = JSON.parse(readFileSync(join(import.meta.dir, 'kit.json'), 'utf8'));
  expect(manifest.bin).toBe('bin');
  const dir = join(import.meta.dir, manifest.bin);
  for (const command of ['offer-refresh', 'offer-receipt']) {
    const path = join(dir, command);
    expect(statSync(path).isFile()).toBe(true);
    expect(Bun.which(command, { PATH: dir })).toBe(path);
  }
});
