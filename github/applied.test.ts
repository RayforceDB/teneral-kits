import { test, expect } from 'bun:test';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { execFileSync } from 'node:child_process';
import { alreadyTaken } from './index';

test('compares with the running commit, not the workspace HEAD', () => {
  const dir = mkdtempSync(join(tmpdir(), 'kit-ancestry-'));
  const git = (...args: string[]) => execFileSync('git', ['-c','user.name=fixture','-c','user.email=fixture@example.invalid','-c','commit.gpgsign=false', ...args], {cwd:dir,encoding:'utf8'}).trim();
  try {
    git('init','-q'); git('commit','--allow-empty','-qm','first'); const first = git('rev-parse','HEAD');
    git('commit','--allow-empty','-qm','next'); const next = git('rev-parse','HEAD');
    expect(alreadyTaken(dir,next,first)).toBe(true);
    expect(alreadyTaken(dir,first,next)).toBe(false);
    expect(alreadyTaken(dir,next,'f'.repeat(40))).toBe(false);
    expect(alreadyTaken(dir,undefined,first)).toBe(false);
  } finally { rmSync(dir,{recursive:true,force:true}); }
});
