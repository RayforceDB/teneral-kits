import { afterAll, expect, test } from 'bun:test';
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pack, LIB_NAME } from './pack';

// Synthetic only: a dummy "library" (an ELF header and zero padding, never loaded) and a dummy trial that counts
// .aof files in a fake database directory. No real database or real library is touched, nothing leaves the machine.
const work = mkdtempSync(join(tmpdir(), 'host trial '));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const sha = (b: Uint8Array | string) => createHash('sha256').update(b).digest('hex');
const SECRET = 'SECRET-ROW-4f1c';

function elf({ cls = 2, data = 1, type = 3, machine = 62 } = {}) {
  const b = new Uint8Array(256);
  b.set([0x7f, 0x45, 0x4c, 0x46, cls, data, 1]);
  const v = new DataView(b.buffer);
  v.setUint16(16, type, true); v.setUint16(18, machine, true); v.setUint32(20, 1, true); v.setUint16(52, 64, true);
  b.set(new TextEncoder().encode('dummy, not a real library'), 128);
  return b;
}
let n = 0;
const fresh = (tag: string) => { const d = join(work, `${tag}${n++}`); mkdirSync(d, { recursive: true }); return d; };
function libFile(bytes = elf(), name = LIB_NAME) { const p = join(fresh('lib'), name); writeFileSync(p, bytes); return p; }

// Markers: written by trial code when it runs. `seen` records what the trial observed.
const ranAtBundle = join(work, 'RAN-AT-BUNDLE');
const macroRan = join(work, 'MACRO-RAN');
function trialFile(body?: string) {
  const d = fresh('trial');
  const seen = join(fresh("seen"), "seen.json"); // outside the trial dir: a literal path into it would be refused as a leak
  writeFileSync(join(d, 'rdb.ts'), `// stands in for the Rdb binding: reads the library location at module evaluation
export const LIB_AT_IMPORT = process.env.KINETIC_RAYFORCE_LIB;\n`);
  writeFileSync(join(d, 'trial.ts'), body ?? `import { readdirSync, writeFileSync } from 'node:fs';
import { LIB_AT_IMPORT } from './rdb';
if (process.env.KHT_BUNDLE_PROBE) writeFileSync(${JSON.stringify(ranAtBundle)}, 'x');
export async function trial(dir: string): Promise<number> {
  console.log(${JSON.stringify(SECRET)}); console.error(${JSON.stringify(SECRET)});
  writeFileSync(${JSON.stringify(seen)}, JSON.stringify({ lib: LIB_AT_IMPORT, dir }));
  const cur = (await Bun.file(dir + '/CURRENT').text()).trim();
  return readdirSync(dir + '/gen-' + cur + '/aof').filter(f => f.endsWith('.aof')).length;
}\n`);
  return { path: join(d, 'trial.ts'), seen };
}

// Tiny ustar reader (the format pack.ts writes), so the test needs no external tar.
function untar(gz: Uint8Array) {
  const t = Bun.gunzipSync(gz);
  const out: { name: string; mode: number; type: string; data: Uint8Array }[] = [];
  for (let o = 0; o + 512 <= t.length;) {
    const h = t.subarray(o, o + 512);
    if (h.every(x => x === 0)) break;
    const str = (a: number, l: number) => new TextDecoder().decode(h.subarray(a, a + l)).replace(/\0.*$/s, '');
    const size = parseInt(str(124, 12), 8);
    out.push({ name: str(0, 100), mode: parseInt(str(100, 8), 8), type: str(156, 1), data: t.slice(o + 512, o + 512 + size) });
    o += 512 + Math.ceil(size / 512) * 512;
  }
  return out;
}

async function packOk(trial = trialFile().path, lib = libFile()) {
  const out = join(fresh('out'), 'trial.tar.gz');
  const r: any = await pack(trial, lib, sha(readFileSync(lib)), out);
  expect(r.status).toBe('packed');
  return { r, out, lib };
}
function extract(out: string) {
  const d = fresh('x');
  for (const e of untar(readFileSync(out))) { writeFileSync(join(d, e.name), e.data); chmodSync(join(d, e.name), e.mode); }
  return d;
}
function db(o: { current?: string | null; gen?: boolean; aof?: string[] } = {}) {
  const d = fresh('db');
  const cur = o.current === undefined ? '3\n' : o.current;
  if (cur !== null) writeFileSync(join(d, 'CURRENT'), cur);
  if (o.gen !== false) {
    mkdirSync(join(d, 'gen-3', 'aof'), { recursive: true });
    for (const f of o.aof ?? ['1.aof', '2.aof']) writeFileSync(join(d, 'gen-3', 'aof', f), 'synthetic');
  }
  return d;
}
function run(bundleDir: string, ...args: string[]) {
  const p = Bun.spawnSync([process.execPath, join(bundleDir, 'run.js'), ...args], { cwd: bundleDir, env: { PATH: process.env.PATH ?? '' } });
  return { code: p.exitCode, out: p.stdout.toString(), err: p.stderr.toString() };
}
const refused = (r: ReturnType<typeof run>, code: string) => {
  expect(r.code).toBe(1);
  expect(r.out).toBe('');
  expect(r.err).toBe(JSON.stringify({ receipt: 'kinetic-host-trial', error: code }) + '\n');
};

test('packs run.js and librayforce.so at the archive root, deterministically, without running the trial', async () => {
  process.env.KHT_BUNDLE_PROBE = '1';
  const trial = trialFile().path, lib = libFile();
  const a = await packOk(trial, lib);
  const b = await packOk(trial, lib);
  delete process.env.KHT_BUNDLE_PROBE;
  expect(existsSync(ranAtBundle)).toBe(false);
  const entries = untar(readFileSync(a.out));
  expect(entries.map(e => [e.name, e.type, e.mode])).toEqual([['run.js', '0', 0o644], ['librayforce.so', '0', 0o755]]);
  expect(sha(entries[1].data)).toBe(sha(readFileSync(lib)));
  expect(a.r.archive.sha256).toBe(sha(readFileSync(a.out)));
  expect(b.r.archive.sha256).toBe(a.r.archive.sha256);
  const js = new TextDecoder().decode(entries[0].data);
  // The dummy trial itself embeds marker paths; what must not appear is the trial location or module path comments.
  expect(js).not.toContain(join(trial, '..'));
  expect(js).not.toMatch(/trial\.ts|rdb\.ts|launcher\.ts/);
  expect(js.split('\n').filter(l => l.startsWith('//'))).toEqual(['// @bun']);
  expect(JSON.stringify(a.r)).not.toContain(work);
});

test('a bundle that would embed the trial location is refused', async () => {
  const t = trialFile();
  writeFileSync(t.path, `export async function trial() { return ${JSON.stringify(join(t.path, '..'))}.length; }`);
  const lib = libFile();
  expect(await pack(t.path, lib, sha(readFileSync(lib)), join(fresh('o'), 'a.tar.gz'))).toMatchObject({ reason: 'bundle would embed a local path; refusing' });
});

test('launcher sets KINETIC_RAYFORCE_LIB before the trial and Rdb evaluate, and prints only the count receipt', async () => {
  const t = trialFile();
  const x = extract((await packOk(t.path)).out);
  const d = db({ aof: ['1.aof', '2.aof', '10.aof', 'notes.txt'] });
  const r = run(x, d);
  expect(r).toEqual({ code: 0, out: '{"receipt":"kinetic-host-trial","count":3}\n', err: '' });
  expect(JSON.parse(readFileSync(t.seen, 'utf8'))).toEqual({ lib: x + '/librayforce.so', dir: d });
  expect(r.out + r.err).not.toContain(SECRET);
});

test('CURRENT accepts exactly a canonical decimal with an optional single newline', async () => {
  const x = extract((await packOk()).out);
  expect(run(x, db({ current: '3' })).code).toBe(0);
  for (const bad of ['03', '3\n\n', ' 3', '3 ', '+3', '3\r\n', '', '\n', '9007199254740991','9007199254740993', '1e3', '٣'])
    refused(run(x, db({ current: bad })), 'current_invalid');
  refused(run(x, db({ current: null })), 'current_invalid');
  const d = db({ current: null }); mkdirSync(join(d, 'CURRENT')); refused(run(x, d), 'current_invalid');
  const s = db({ current: null }); writeFileSync(join(s, 'cur.real'), '3\n'); symlinkSync(join(s, 'cur.real'), join(s, 'CURRENT'));
  refused(run(x, s), 'current_invalid');
});

test('the directory argument must be one absolute canonical directory other than /', async () => {
  const t = trialFile();
  const x = extract((await packOk(t.path)).out);
  const d = db();
  refused(run(x), 'usage');
  refused(run(x, d, d), 'usage');
  for (const bad of ['/', d + '/', d + '/.', d + '/../' + d.split('/').pop(), d.replace(/^\//, '//'), d.slice(1), 'rel', '', join(d, 'CURRENT')])
    refused(run(x, bad), 'dir_invalid');
  const link = join(fresh('l'), 'db'); symlinkSync(d, link);
  refused(run(x, link), 'dir_invalid');
  expect(existsSync(t.seen)).toBe(false);
});

test('IMPORTING, missing or symlinked generation and aof directories, and aof symlinks are refused before trial runs', async () => {
  const t = trialFile();
  const x = extract((await packOk(t.path)).out);
  let d = db(); writeFileSync(join(d, 'IMPORTING'), ''); refused(run(x, d), 'importing_present');
  d = db(); mkdirSync(join(d, 'IMPORTING')); refused(run(x, d), 'importing_present');
  d = db(); symlinkSync('/nonexistent', join(d, 'IMPORTING')); refused(run(x, d), 'importing_present');
  refused(run(x, db({ gen: false })), 'generation_invalid');
  d = db({ gen: false }); const g = fresh('g'); mkdirSync(join(g, 'aof')); writeFileSync(join(g, 'aof', '1.aof'), 's');
  symlinkSync(g, join(d, 'gen-3')); refused(run(x, d), 'generation_invalid');
  d = db({ gen: false }); writeFileSync(join(d, 'gen-3'), ''); refused(run(x, d), 'generation_invalid');
  d = db({ gen: false }); mkdirSync(join(d, 'gen-3')); refused(run(x, d), 'aof_invalid');
  d = db({ gen: false }); mkdirSync(join(d, 'gen-3')); symlinkSync(join(g, 'aof'), join(d, 'gen-3', 'aof')); refused(run(x, d), 'aof_invalid');
  refused(run(x, db({ aof: [] })), 'aof_invalid');
  refused(run(x, db({ aof: ['a.aof', '1.aof.bak', '1.AOF'] })), 'aof_invalid');
  d = db({ aof: ['1.aof'] }); symlinkSync(join(d, 'gen-3', 'aof', '1.aof'), join(d, 'gen-3', 'aof', '2.aof')); refused(run(x, d), 'aof_invalid');
  d = db({ aof: ['1.aof'] }); symlinkSync('/nonexistent', join(d, 'gen-3', 'aof', 'other')); refused(run(x, d), 'aof_invalid');
  d = db({ aof: ['1.aof'] }); mkdirSync(join(d, 'gen-3', 'aof', '2.aof')); refused(run(x, d), 'aof_invalid');
  expect(existsSync(t.seen)).toBe(false);
});

test('a tampered, missing or symlinked librayforce.so is refused before the trial is imported', async () => {
  const t = trialFile();
  const { out } = await packOk(t.path);
  let x = extract(out); writeFileSync(join(x, 'librayforce.so'), elf({ machine: 62 }).fill(1, 200)); refused(run(x, db()), 'lib_invalid');
  x = extract(out); rmSync(join(x, 'librayforce.so')); refused(run(x, db()), 'lib_invalid');
  x = extract(out); const real = join(fresh('r'), 'librayforce.so'); writeFileSync(real, elf());
  rmSync(join(x, 'librayforce.so')); symlinkSync(real, join(x, 'librayforce.so')); refused(run(x, db()), 'lib_invalid');
  expect(existsSync(t.seen)).toBe(false);
});

test('trial failures and bad counts fail closed without leaking messages or data', async () => {
  const cases: [string, string][] = [
    [`export async function trial(dir: string) { throw new Error(${JSON.stringify(SECRET)} + dir); }`, 'trial_failed'],
    [`export async function trial(dir: string) { setTimeout(() => { throw new Error(${JSON.stringify(SECRET)}); }); await new Promise(r => setTimeout(r, 50)); return 1; }`, 'trial_failed'],
    [`export async function trial(){ Promise.reject(Error('oops')); return 3; }`, 'trial_failed'],
    [`export async function trial() { return -1; }`, 'count_invalid'],
    [`export async function trial() { return 1.5; }`, 'count_invalid'],
    [`export async function trial() { return '3'; }`, 'count_invalid'],
    [`export async function trial() { return 2 ** 60; }`, 'count_invalid'],
    [`export async function trial() { return ${JSON.stringify(SECRET)}; }`, 'count_invalid'],
    [`export const trial = 5;`, 'trial_invalid'],
  ];
  for (const [body, code] of cases) {
    const x = extract((await packOk(trialFile(body).path)).out);
    const d = db();
    const r = run(x, d);
    refused(r, code);
    expect(r.err).not.toContain(SECRET);
    expect(r.err).not.toContain(d);
  }
  const x = extract((await packOk(trialFile('export async function trial() { return 0; }').path)).out);
  expect(run(x, db()).out).toBe('{"receipt":"kinetic-host-trial","count":0}\n');
});

test('requires the exact SHA-256 pin', async () => {
  const lib = libFile(), t = trialFile().path, pin = sha(readFileSync(lib));
  for (const bad of [pin.toUpperCase(), pin.slice(1), ' ' + pin, pin + '\n', '0'.repeat(64), ''])
    expect(await pack(t, lib, bad, join(fresh('o'), 'a.tar.gz'))).toMatchObject({ status: 'rejected' });
  expect(await pack(t, lib, '0'.repeat(64), join(fresh('o'), 'a.tar.gz'))).toMatchObject({ reason: 'library SHA-256 does not match the pin' });
});

test('library must be a regular librayforce-linux-x64.so ELF64 x86-64 shared object', async () => {
  const t = trialFile().path;
  const reason = async (lib: string) => ((await pack(t, lib, sha(readFileSync(lib)), join(fresh('o'), 'a.tar.gz'))) as any).reason;
  expect(await reason(libFile(new TextEncoder().encode('#!/bin/sh\n' + 'x'.repeat(100))))).toBe('library is not ELF');
  expect(await reason(libFile(elf({ cls: 1 })))).toBe('library is not ELF64');
  expect(await reason(libFile(elf({ data: 2 })))).toBe('library is not little-endian');
  expect(await reason(libFile(elf({ type: 2 })))).toBe('library is not a shared object');
  expect(await reason(libFile(elf({ machine: 183 })))).toBe('library is not x86-64');
  expect(await reason(libFile(elf().slice(0, 40)))).toBe('library is not ELF');
  expect(await reason(libFile(elf(), 'librayforce.so'))).toBe(`library must be named ${LIB_NAME}`);
  const real = libFile(); const link = join(fresh('s'), LIB_NAME); symlinkSync(real, link);
  expect(await reason(link)).toBe('library is a symlink');
});

test('never overwrites: existing files, dangling symlinks and directories at the output path are refused', async () => {
  const lib = libFile(), t = trialFile().path, pin = sha(readFileSync(lib));
  const o = fresh('o');
  writeFileSync(join(o, 'keep.tar.gz'), 'precious');
  expect(await pack(t, lib, pin, join(o, 'keep.tar.gz'))).toMatchObject({ status: 'rejected', reason: 'output already exists; it is never overwritten' });
  expect(readFileSync(join(o, 'keep.tar.gz'), 'utf8')).toBe('precious');
  symlinkSync(join(o, 'target.tar.gz'), join(o, 'dangling.tar.gz'));
  expect(await pack(t, lib, pin, join(o, 'dangling.tar.gz'))).toMatchObject({ status: 'rejected' });
  expect(existsSync(join(o, 'target.tar.gz'))).toBe(false);
  mkdirSync(join(o, 'dir.tar.gz'));
  expect(await pack(t, lib, pin, join(o, 'dir.tar.gz'))).toMatchObject({ status: 'rejected' });
  expect(await pack(t, lib, pin, join(o, 'missing', 'a.tar.gz'))).toMatchObject({ reason: 'output directory does not exist' });
  expect(await pack(t, lib, pin, join(o, 'a.tgz'))).toMatchObject({ status: 'rejected' });
});

test('trial module: must be a regular .ts exporting trial; macro imports are refused and never run', async () => {
  const lib = libFile(), pin = sha(readFileSync(lib));
  const reason = async (t: string) => ((await pack(t, lib, pin, join(fresh('o'), 'a.tar.gz'))) as any).reason;
  expect(await reason(trialFile('export async function run() { return 1; }').path)).toBe('trial module must export trial');
  const js = join(fresh('j'), 'trial.js'); writeFileSync(js, 'export async function trial() { return 1; }');
  expect(await reason(js)).toBe('trial must be a .ts module');
  const real = trialFile().path; const link = join(fresh('s'), 'trial.ts'); symlinkSync(real, link);
  expect(await reason(link)).toBe('trial module is a symlink');
  const t = trialFile(`import { m } from './macro' with { type: 'macro' };\nexport async function trial() { return m(); }`);
  writeFileSync(join(t.path, '..', 'macro.ts'), `export function m() { require('node:fs').writeFileSync(${JSON.stringify(macroRan)}, 'x'); return 1; }`);
  expect(await reason(t.path)).toMatch(/macro/);
  const dep = trialFile(`import { f } from './dep';\nexport async function trial() { return f(); }`);
  writeFileSync(join(dep.path, '..', 'dep.ts'), `import { m } from './macro' with { type: "macro" };\nexport const f = () => m();`);
  writeFileSync(join(dep.path, '..', 'macro.ts'), `export function m() { require('node:fs').writeFileSync(${JSON.stringify(macroRan)}, 'x'); return 1; }`);
  expect(await reason(dep.path)).toMatch(/macro/);
  expect(existsSync(macroRan)).toBe(false);
  expect(await reason(trialFile(`import './missing';\nexport async function trial() { return 1; }`).path)).toBe('bundling the trial failed');
});

test('rejection reasons never contain paths', async () => {
  const lib = libFile(), t = trialFile().path;
  const rs: any[] = [
    await pack(t, lib, '0'.repeat(64), join(fresh('o'), 'a.tar.gz')),
    await pack(join(work, 'nope.ts'), lib, sha(readFileSync(lib)), join(fresh('o'), 'a.tar.gz')),
    await pack(t, join(work, 'x', LIB_NAME), sha(readFileSync(lib)), join(fresh('o'), 'a.tar.gz')),
  ];
  for (const r of rs) { expect(r.status).toBe('rejected'); expect(JSON.stringify(r)).not.toContain(work); expect(JSON.stringify(r)).not.toContain('/'); }
});

test('count logging stays private and receipt delivery failure fails the process',async()=>{
  const x = extract((await packOk(trialFile('export async function trial(){console.count("sample"); return 3}').path)).out);
  expect(run(x,db())).toEqual({code:0,out:'{"receipt":"kinetic-host-trial","count":3}\n',err:''});
  if(existsSync('/dev/full')) {
    const p=Bun.spawnSync(['sh','-c','exec "$1" run.js "$2" >/dev/full','sh',process.execPath,db()],{cwd:x});
    expect(p.exitCode).toBe(1);
    expect(p.stderr.toString()).toContain('receipt_failed');
  }
});
