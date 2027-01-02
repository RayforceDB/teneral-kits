// kinetic-host-trial: offline packaging of a disposable Kinetic database trial. It never contacts a host and never
// runs the trial or the library: it only reads local bytes, bundles, and writes one new archive.
//
//   kinetic-host-trial TRIAL.ts LIBRARY SHA256 OUT.tar.gz
//
// TRIAL.ts  trusted, operator-written TypeScript module exporting `async function trial(dir): Promise<number>`.
// LIBRARY   a file named librayforce-linux-x64.so: regular, not a symlink, an ELF64 little-endian x86-64 shared
//           object whose SHA-256 equals SHA256 exactly (64 lowercase hex).
// OUT       must not exist; created exclusively (never overwritten) and holding exactly two root entries:
//           run.js (launcher.ts bundled with TRIAL.ts) and librayforce.so (the library bytes).
//
// Exit: 0 packed, 1 rejected, 2 usage. One JSON line on stdout; no paths or file contents in it.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync, unlinkSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { homedir } from 'node:os';
import { basename, dirname, join } from 'node:path';

export const LIB_NAME = 'librayforce-linux-x64.so';
export const LIMITS = { trial: 4 * 1024 * 1024, lib: 512 * 1024 * 1024 };
const NOTE = 'Offline packaging only. Nothing was executed or contacted; the trial has not run.';

export type Result = { status: 'packed'; [k: string]: unknown } | { status: 'rejected'; reason: string; note: string };
class Stop extends Error { constructor(readonly reason: string) { super(reason); } }
const reject = (reason: string): never => { throw new Stop(reason); };
const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');

// Regular file, not a symlink: opened with O_NOFOLLOW, identity-checked against lstat, bounded, re-checked.
function readRegular(p: string, limit: number, what: string): Uint8Array {
  let before;
  try { before = lstatSync(p); } catch { return reject(`${what} is missing or unreadable`); }
  if (before.isSymbolicLink()) return reject(`${what} is a symlink`);
  if (!before.isFile()) return reject(`${what} is not a regular file`);
  let fd: number;
  try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return reject(`${what} cannot be opened without following links`); }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.ino !== before.ino || st.dev !== before.dev) return reject(`${what} changed identity while opening`);
    if (st.size > limit) return reject(`${what} exceeds ${limit} bytes`);
    if (st.size === 0) return reject(`${what} is empty`);
    const buf = new Uint8Array(st.size + 1);
    let n = 0;
    for (;;) { const r = readSync(fd, buf, n, buf.length - n, null); if (r === 0) break; n += r; if (n > st.size) return reject(`${what} grew while reading`); }
    const after = fstatSync(fd);
    if (n !== st.size || after.size !== st.size || after.mtimeMs !== st.mtimeMs) return reject(`${what} changed while reading`);
    return buf.subarray(0, n);
  } finally { closeSync(fd); }
}

// ELF64, little-endian, current version, ET_DYN, EM_X86_64, standard 64-byte header.
export function checkElfX64(b: Uint8Array) {
  if (b.length < 64 || b[0] !== 0x7f || b[1] !== 0x45 || b[2] !== 0x4c || b[3] !== 0x46) reject('library is not ELF');
  const v = new DataView(b.buffer, b.byteOffset, b.byteLength);
  if (b[4] !== 2) reject('library is not ELF64');
  if (b[5] !== 1) reject('library is not little-endian');
  if (b[6] !== 1 || v.getUint32(20, true) !== 1) reject('library has an unknown ELF version');
  if (v.getUint16(16, true) !== 3) reject('library is not a shared object');
  if (v.getUint16(18, true) !== 62) reject('library is not x86-64');
  if (v.getUint16(52, true) !== 64) reject('library has a malformed ELF header');
}

const SOURCE = /\.(?:[cm]?[jt]sx?)$/;
const MACRO = /\b(?:with|assert)\s*\{[^}]*\btype\s*:\s*["']macro["']/;

// Bundle launcher.ts + trial into one ESM file for Bun. Bun.build has no switch to turn macros off, so every local
// source is screened for macro import attributes before Bun parses it (a macro would run code at bundle time).
async function bundle(trialReal: string, pin: string): Promise<string> {
  let screenFailed = false;
  const result = await Bun.build({
    entrypoints: [join(import.meta.dir, 'launcher.ts')],
    target: 'bun',
    format: 'esm',
    splitting: false,
    sourcemap: 'none',
    minify: { whitespace: true, syntax: false, identifiers: false }, // also drops the cwd-relative module path comments
    define: { KHT_LIB_SHA256: JSON.stringify(pin) },
    throw: false,
    plugins: [{
      name: 'kinetic-host-trial',
      setup(b) {
        b.onResolve({ filter: /^kht:trial$/ }, () => ({ path: trialReal }));
        b.onLoad({ filter: SOURCE }, async (args) => {
          const text = await Bun.file(args.path).text();
          if (MACRO.test(text)) { screenFailed = true; throw new Error('macro import refused'); }
          const ext = args.path.slice(args.path.lastIndexOf('.') + 1);
          const loader = (ext.startsWith('m') || ext.startsWith('c') ? ext.slice(1) : ext) as 'js' | 'jsx' | 'ts' | 'tsx';
          return { contents: text, loader };
        });
      },
    }],
  } as any);
  if (screenFailed) reject('trial sources use a macro import; macros run code at bundle time and are refused');
  if (!result.success) reject('bundling the trial failed');
  if (result.outputs.length !== 1 || result.outputs[0].kind !== 'entry-point') reject('bundle must be a single run.js with no extra assets');
  return await result.outputs[0].text();
}

// Minimal deterministic ustar writer: regular files at the archive root, mtime 0, uid/gid 0, no owner names.
export function tar(files: { name: string; mode: number; data: Uint8Array }[]): Uint8Array {
  const blocks: Uint8Array[] = [];
  const enc = new TextEncoder();
  for (const f of files) {
    if (!/^[A-Za-z0-9._-]{1,99}$/.test(f.name)) reject('internal: bad archive name');
    const h = new Uint8Array(512);
    const put = (off: number, s: string) => h.set(enc.encode(s), off);
    const oct = (n: number, width: number) => n.toString(8).padStart(width - 1, '0') + '\0';
    put(0, f.name);
    put(100, oct(f.mode, 8));
    put(108, oct(0, 8));
    put(116, oct(0, 8));
    put(124, oct(f.data.length, 12));
    put(136, oct(0, 12));
    put(148, '        ');
    put(156, '0');
    put(257, 'ustar\0');
    put(263, '00');
    let sum = 0;
    for (const x of h) sum += x;
    put(148, sum.toString(8).padStart(6, '0') + '\0 ');
    blocks.push(h, f.data);
    const pad = (512 - (f.data.length % 512)) % 512;
    if (pad) blocks.push(new Uint8Array(pad));
  }
  blocks.push(new Uint8Array(1024));
  const out = new Uint8Array(blocks.reduce((a, b) => a + b.length, 0));
  let o = 0;
  for (const b of blocks) { out.set(b, o); o += b.length; }
  return out;
}

function writeExclusive(p: string, bytes: Uint8Array) {
  let fd: number;
  try { fd = openSync(p, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o644); }
  catch (e: any) { return reject(e?.code === 'EEXIST' ? 'output already exists; it is never overwritten' : 'output cannot be created'); }
  let ok = false;
  try {
    let n = 0;
    while (n < bytes.length) n += writeSync(fd, bytes, n, bytes.length - n);
    ok = true;
  } catch { /* handled below */ } finally {
    closeSync(fd);
    if (!ok) { try { unlinkSync(p); } catch {} }
  }
  if (!ok) reject('writing the output failed');
}

export async function pack(trialPath: string, libPath: string, pin: string, outPath: string): Promise<Result> {
  try {
    if (!/^[0-9a-f]{64}$/.test(pin)) reject('SHA256 must be exactly 64 lowercase hex digits');
    if (!outPath.endsWith('.tar.gz') || basename(outPath) === '.tar.gz') reject('output must be a new *.tar.gz file');
    let parent;
    try { parent = lstatSync(dirname(outPath)); } catch { return reject('output directory does not exist'); }
    if (!parent.isDirectory()) reject('output directory is not a directory');
    try { lstatSync(outPath); return reject('output already exists; it is never overwritten'); } catch (e: any) { if (e instanceof Stop) throw e; if (e?.code !== 'ENOENT') reject('output path cannot be checked'); }

    if (basename(libPath) !== LIB_NAME) reject(`library must be named ${LIB_NAME}`);
    const lib = readRegular(libPath, LIMITS.lib, 'library');
    if (sha256(lib) !== pin) reject('library SHA-256 does not match the pin');
    checkElfX64(lib);

    if (!trialPath.endsWith('.ts')) reject('trial must be a .ts module');
    const src = readRegular(trialPath, LIMITS.trial, 'trial module');
    let text: string;
    try { text = new TextDecoder('utf-8', { fatal: true }).decode(src); } catch { return reject('trial module is not UTF-8'); }
    if (MACRO.test(text)) reject('trial sources use a macro import; macros run code at bundle time and are refused');
    let exports: string[];
    try { exports = new Bun.Transpiler({ loader: 'ts' }).scan(text).exports; } catch { return reject('trial module does not parse'); }
    if (!exports.includes('trial')) reject('trial module must export trial');
    const trialReal = realpathSync(trialPath);

    const js = await bundle(trialReal, pin);
    const leaks = [dirname(trialReal), realpathSync(import.meta.dir), homedir(), process.cwd()].filter(s => s.length > 1);
    if (leaks.some(s => js.includes(s))) reject('bundle would embed a local path; refusing');
    const run = new TextEncoder().encode(js);

    const archive = Bun.gzipSync(tar([
      { name: 'run.js', mode: 0o644, data: run },
      { name: 'librayforce.so', mode: 0o755, data: lib },
    ]), { level: 9 });
    writeExclusive(outPath, archive);
    return {
      status: 'packed',
      archive: { bytes: archive.length, sha256: sha256(archive) },
      entries: [
        { name: 'run.js', bytes: run.length, sha256: sha256(run) },
        { name: 'librayforce.so', bytes: lib.length, sha256: pin },
      ],
      usage: 'bun run.js /absolute/canonical/db/dir',
      note: NOTE,
    };
  } catch (x) {
    return { status: 'rejected', reason: x instanceof Stop ? x.reason : 'unexpected error while packaging', note: NOTE };
  }
}

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 4 || args.some(a => a.startsWith('-'))) {
    console.error(`usage: kinetic-host-trial TRIAL.ts ${LIB_NAME} SHA256 OUT.tar.gz`);
    process.exit(2);
  }
  const r = await pack(args[0], args[1], args[2], args[3]);
  console.log(JSON.stringify(r));
  process.exit(r.status === 'packed' ? 0 : 1);
}
