import {expect, test} from 'bun:test';
import {join} from 'node:path';
import {rm} from 'node:fs/promises';
import kit from './index';
import manifest from './kit.json';

test('loads the four tools with the real kit core and validates input before connecting', async () => {
  const root = process.env.TENERAL_DIR ?? join(import.meta.dir, '..', '..', 'teneral');
  const {bench} = await import(join(root, 'test/body/kit-bench.ts'));
  const b = bench('bluesky', manifest);
  try {
    let requests = 0;
    const {tools} = kit(b, async () => { requests++; throw Error('unexpected network request'); });
    expect(tools.map(t => t.spec.name)).toEqual(['bluesky_profile_view','bluesky_profile_patch','bluesky_profile_set_banner','bluesky_post_send']);
    await expect(tools[0]!.run({}, b.ctx)).rejects.toThrow('setup');
    await expect(tools[2]!.run({}, b.ctx)).rejects.toThrow('Invalid arguments');
    await expect(tools[3]!.run({text:'\uD800'}, b.ctx)).rejects.toThrow('Unicode');
    await expect(tools[1]!.run({bio:'Café 🌱'}, b.ctx)).rejects.toThrow('setup');
    expect(requests).toBe(0);
  } finally { b.dispose(); await rm(b.dir, {recursive:true, force:true}); }
});
