// Launcher template, bundled by pack.ts into run.js together with the operator's trial module. Not run directly.
//
//   bun run.js DIR
//
// Checks, in order, before any trial code is evaluated: exactly one argument; DIR is absolute, canonical (equal to
// its realpath, so no symlink anywhere in it), not "/", and a directory; DIR/IMPORTING does not exist; DIR/CURRENT
// is a regular file holding a canonical decimal safe integer N with at most one trailing newline; DIR/gen-N and
// DIR/gen-N/aof are real directories; aof/ holds at least one regular file named <digits>.aof and no symlinks; the
// adjacent librayforce.so is a regular file matching the SHA-256 pinned at packaging time. Only then is
// KINETIC_RAYFORCE_LIB set and the trial module (and anything it imports, such as Rdb) evaluated.
//
// Output: stdout gets exactly {"receipt":"kinetic-host-trial","count":N} (N a non-negative safe integer returned by
// trial). On any failure stderr gets {"receipt":"kinetic-host-trial","error":"<fixed code>"} and the exit code is 1.
// Errors never carry paths, file contents or exception messages. Console output from the trial is discarded.
import { closeSync, constants, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync, writeSync } from 'node:fs';
import { createHash } from 'node:crypto';

declare const KHT_LIB_SHA256: string;
const PIN: string = KHT_LIB_SHA256;
const SCOPE = 'kinetic-host-trial';

class Fail { constructor(readonly code: string) {} }
const stop = (code: string): never => { throw new Fail(code); };
const emit = (fd: number, obj: object) => { try { writeSync(fd, JSON.stringify({ receipt: SCOPE, ...obj }) + '\n'); } catch {} };
let done = false;
const fail = (code: string): never => { if (!done) { done = true; emit(2, { error: code }); } process.exit(1); };
process.on('uncaughtException', () => fail('trial_failed'));
process.on('unhandledRejection', () => fail('trial_failed'));

const lst = (p: string) => { try { return lstatSync(p); } catch (e: any) { return e?.code === 'ENOENT' ? null : undefined; } };

// Read a regular, non-symlink file: opened with O_NOFOLLOW, identity-checked against lstat, bounded.
function readRegular(p: string, limit: number, code: string): Uint8Array {
  const before = lst(p);
  if (!before || !before.isFile()) return stop(code);
  let fd: number;
  try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return stop(code); }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.ino !== before.ino || st.dev !== before.dev || st.size > limit) return stop(code);
    const buf = new Uint8Array(st.size + 1);
    let n = 0;
    for (;;) { const r = readSync(fd, buf, n, buf.length - n, null); if (r === 0) break; n += r; if (n > st.size) return stop(code); }
    if (n !== st.size) return stop(code);
    return buf.subarray(0, n);
  } finally { closeSync(fd); }
}

function checkDir(arg: unknown): string {
  if (typeof arg !== 'string' || arg.length === 0 || arg.length > 4096 || arg.includes('\0')) return stop('dir_invalid');
  if (!arg.startsWith('/') || arg === '/') return stop('dir_invalid');
  let real: string;
  try { real = realpathSync(arg); } catch { return stop('dir_invalid'); }
  if (real !== arg) return stop('dir_invalid');
  const d = lst(arg);
  if (!d || !d.isDirectory()) return stop('dir_invalid');

  if (lst(arg + '/IMPORTING') !== null) return stop('importing_present');

  const cur = readRegular(arg + '/CURRENT', 32, 'current_invalid');
  let text = '';
  for (const b of cur) text += String.fromCharCode(b);
  const m = /^(0|[1-9][0-9]{0,15})\n?$/.exec(text);
  if (!m || Number(m[1]) >= Number.MAX_SAFE_INTEGER) return stop('current_invalid');

  const gen = arg + '/gen-' + m[1];
  const g = lst(gen);
  if (!g || !g.isDirectory()) return stop('generation_invalid');
  const aof = gen + '/aof';
  const a = lst(aof);
  if (!a || !a.isDirectory()) return stop('aof_invalid');
  let names: string[];
  try { names = readdirSync(aof); } catch { return stop('aof_invalid'); }
  let numbered = 0;
  for (const name of names) {
    const s = lst(aof + '/' + name);
    if (!s || s.isSymbolicLink()) return stop('aof_invalid');
    if (/^[0-9]{1,20}\.aof$/.test(name)) { if (!s.isFile()) return stop('aof_invalid'); numbered++; }
  }
  if (numbered === 0) return stop('aof_invalid');
  return arg;
}

function checkLib(p: string) {
  if (!/^[0-9a-f]{64}$/.test(PIN)) stop('lib_invalid');
  const bytes = readRegular(p, 512 * 1024 * 1024, 'lib_invalid');
  if (createHash('sha256').update(bytes).digest('hex') !== PIN) stop('lib_invalid');
}

try {
  if (process.argv.length !== 3) stop('usage');
  const dir = checkDir(process.argv[2]);
  const lib = import.meta.dir + '/librayforce.so';
  checkLib(lib);
  process.env.KINETIC_RAYFORCE_LIB = lib;
  const quiet = () => {};
  for (const k of ['log', 'info', 'warn', 'error', 'debug', 'trace', 'dir', 'dirxml', 'table', 'count', 'countReset', 'time', 'timeEnd', 'timeLog', 'assert', 'group', 'groupCollapsed', 'groupEnd', 'write'] as const) (console as any)[k] = quiet;
  // Resolved by pack.ts to the operator's trial module. Bundled lazily: nothing in it runs before this line.
  // @ts-ignore virtual module
  const { trial } = await import('kht:trial');
  if (typeof trial !== 'function') stop('trial_invalid');
  let n: unknown;
  try { n = await trial(dir); } catch { stop('trial_failed'); }
  if (typeof n !== 'number' || !Number.isSafeInteger(n) || n < 0) stop('count_invalid');
  process.once('beforeExit', () => {
    const line = JSON.stringify({receipt:SCOPE,count:n}) + '\n';
    try { if (writeSync(1,line) !== line.length) fail('receipt_failed'); }
    catch { fail('receipt_failed'); }
    done = true;
  });
} catch (e) {
  fail(e instanceof Fail ? e.code : 'internal');
}
