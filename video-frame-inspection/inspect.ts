// video-frame-inspection: sample a local MP4 into a timestamped contact sheet (and optionally a few full-size
// JPEG frames) with a fresh, non-persistent headless Chromium that only ever talks to a same-origin Bun.serve
// on 127.0.0.1. Offline: nothing is downloaded or installed, no audio is played, no external request is allowed.
//
//   video-frame-inspection VIDEO.mp4 --out NEW_DIR [--samples N] [--tile-width PX] [--frames-at S,S,...]
//
// Exit: 0 done, 1 rejected or failed (nothing left behind), 2 usage, 130 interrupted.
import { closeSync, constants, fstatSync, lstatSync, mkdirSync, openSync, readSync, rmdirSync, unlinkSync, writeSync, chmodSync } from 'node:fs';
import { createHash, randomBytes } from 'node:crypto';
import { basename, dirname, join, resolve } from 'node:path';

export const VERSION = '0.1.0';

// Defaults and hard caps. A flag may lower a limit or raise it up to its cap, never past it.
export const LIMITS = {
  inputBytes: { def: 1024 * 1024 * 1024, max: 4 * 1024 * 1024 * 1024 },
  samples: { def: 16, min: 1, max: 100 },
  tileWidth: { def: 320, min: 64, max: 1024 },
  framesAt: { max: 8 },
  frameMaxSide: { def: 3840, min: 64, max: 7680 },
  videoSide: { max: 16384 },
  durationSec: { max: 24 * 3600 },
  sheetSide: { max: 8192 },
  sheetPixels: { max: 32 * 1024 * 1024 },
  jpegBytes: { def: 16 * 1024 * 1024, max: 32 * 1024 * 1024 },
  totalBytes: { def: 96 * 1024 * 1024, max: 256 * 1024 * 1024 },
  timeoutSec: { def: 120, min: 5, max: 900 },
  seekTimeoutSec: { def: 10, min: 1, max: 60 },
  rangeChunk: 4 * 1024 * 1024,
  ftypBox: { min: 16, max: 4096 },
};

export class Fail extends Error { constructor(msg: string, public code = 1) { super(msg); } }
const fail = (msg: string): never => { throw new Fail(msg); };

// ---------- arguments ----------

export type Options = {
  video: string; out: string; samples: number; tileWidth: number; framesAt: number[]; frameMaxSide: number;
  maxInputBytes: number; maxJpegBytes: number; maxTotalBytes: number; timeoutMs: number; seekTimeoutMs: number;
};

export const USAGE = `usage: video-frame-inspection VIDEO.mp4 --out NEW_DIR [options]
  --samples N          contact sheet samples, evenly spaced (default ${LIMITS.samples.def}, 1..${LIMITS.samples.max})
  --tile-width PX      contact sheet tile width (default ${LIMITS.tileWidth.def}, ${LIMITS.tileWidth.min}..${LIMITS.tileWidth.max}; shrunk to fit the sheet cap)
  --frames-at S,S,...  also save up to ${LIMITS.framesAt.max} full-size JPEGs nearest these times in seconds
  --frame-max PX       longest side of a saved frame (default ${LIMITS.frameMaxSide.def}, max ${LIMITS.frameMaxSide.max}); larger video is scaled down
  --max-input-mb N     reject larger input (default ${LIMITS.inputBytes.def / 2 ** 20}, max ${LIMITS.inputBytes.max / 2 ** 20})
  --max-jpeg-mb N      per output JPEG (default ${LIMITS.jpegBytes.def / 2 ** 20}, max ${LIMITS.jpegBytes.max / 2 ** 20})
  --max-total-mb N     all outputs together (default ${LIMITS.totalBytes.def / 2 ** 20}, max ${LIMITS.totalBytes.max / 2 ** 20})
  --timeout S          whole run (default ${LIMITS.timeoutSec.def}, ${LIMITS.timeoutSec.min}..${LIMITS.timeoutSec.max})
  --seek-timeout S     each seek (default ${LIMITS.seekTimeoutSec.def}, ${LIMITS.seekTimeoutSec.min}..${LIMITS.seekTimeoutSec.max})
NEW_DIR must not exist; its parent must. It is created with mode 700, files with mode 600.
Run from a directory where playwright-core resolves; Chromium is \`chromium\` on PATH (the browser kit).`;

const usage = (msg: string): never => { throw new Fail(`${msg}\n${USAGE}`, 2); };

function num(v: string | undefined, flag: string, lo: number, hi: number, int = true): number {
  if (v === undefined || !/^\d+(\.\d+)?$/.test(v)) return usage(`${flag} needs a number`);
  const n = Number(v);
  if (!Number.isFinite(n) || (int && !Number.isInteger(n)) || n < lo || n > hi) return usage(`${flag} must be ${int ? 'an integer ' : ''}in ${lo}..${hi}`);
  return n;
}

export function parseArgs(argv: string[]): Options {
  const o: Partial<Options> = {};
  const pos: string[] = [];
  const mb = (v: string | undefined, flag: string, max: number) => num(v, flag, 1, max / 2 ** 20) * 2 ** 20;
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const v = () => argv[++i];
    switch (a) {
      case '--out': o.out = v() ?? usage('--out needs a directory'); break;
      case '--samples': o.samples = num(v(), a, LIMITS.samples.min, LIMITS.samples.max); break;
      case '--tile-width': o.tileWidth = num(v(), a, LIMITS.tileWidth.min, LIMITS.tileWidth.max); break;
      case '--frame-max': o.frameMaxSide = num(v(), a, LIMITS.frameMaxSide.min, LIMITS.frameMaxSide.max); break;
      case '--max-input-mb': o.maxInputBytes = mb(v(), a, LIMITS.inputBytes.max); break;
      case '--max-jpeg-mb': o.maxJpegBytes = mb(v(), a, LIMITS.jpegBytes.max); break;
      case '--max-total-mb': o.maxTotalBytes = mb(v(), a, LIMITS.totalBytes.max); break;
      case '--timeout': o.timeoutMs = num(v(), a, LIMITS.timeoutSec.min, LIMITS.timeoutSec.max) * 1000; break;
      case '--seek-timeout': o.seekTimeoutMs = num(v(), a, LIMITS.seekTimeoutSec.min, LIMITS.seekTimeoutSec.max) * 1000; break;
      case '--frames-at': {
        const s = v() ?? usage('--frames-at needs times');
        const ts = s.split(',').map(x => num(x.trim(), a, 0, LIMITS.durationSec.max, false));
        if (ts.length > LIMITS.framesAt.max) usage(`--frames-at takes at most ${LIMITS.framesAt.max} times`);
        o.framesAt = [...new Set(ts)].sort((x, y) => x - y);
        break;
      }
      case '-h': case '--help': usage('help');
      default:
        if (a.startsWith('-')) usage(`unknown option ${a}`);
        pos.push(a);
    }
  }
  if (pos.length !== 1) usage('exactly one VIDEO.mp4 is needed');
  if (!o.out) usage('--out NEW_DIR is required');
  return {
    video: pos[0], out: o.out!, samples: o.samples ?? LIMITS.samples.def, tileWidth: o.tileWidth ?? LIMITS.tileWidth.def,
    framesAt: o.framesAt ?? [], frameMaxSide: o.frameMaxSide ?? LIMITS.frameMaxSide.def,
    maxInputBytes: o.maxInputBytes ?? LIMITS.inputBytes.def, maxJpegBytes: o.maxJpegBytes ?? LIMITS.jpegBytes.def,
    maxTotalBytes: o.maxTotalBytes ?? LIMITS.totalBytes.def, timeoutMs: o.timeoutMs ?? LIMITS.timeoutSec.def * 1000,
    seekTimeoutMs: o.seekTimeoutMs ?? LIMITS.seekTimeoutSec.def * 1000,
  };
}

// ---------- input ----------

export type Video = { fd: number; size: number; ino: number; dev: number; mtimeMs: number; brand: string; sha256: string; name: string };

// The first box of an MP4 is `ftyp`: 32-bit big-endian size, the ASCII type, a printable 4-byte major brand.
export function checkFtyp(head: Uint8Array, fileSize: number): string {
  if (head.length < 12) return fail('not an MP4: too short for an ftyp box');
  const size = ((head[0] << 24) >>> 0) + (head[1] << 16) + (head[2] << 8) + head[3];
  const type = String.fromCharCode(head[4], head[5], head[6], head[7]);
  if (type !== 'ftyp') return fail('not an MP4: the first box is not ftyp');
  if (size < LIMITS.ftypBox.min || size > LIMITS.ftypBox.max || size > fileSize) return fail('not an MP4: implausible ftyp box size');
  const brand = head.subarray(8, 12);
  if (![...brand].every(c => c >= 0x20 && c <= 0x7e)) return fail('not an MP4: ftyp major brand is not printable');
  return String.fromCharCode(...brand);
}

// Opens a local regular .mp4 without following links and keeps the descriptor: the server reads only this fd,
// so the served bytes are the checked file even if the path is swapped afterwards.
export function openVideo(path: string, maxBytes: number): Video {
  if (/^[a-z][a-z0-9+.-]*:/i.test(path)) return fail('local files only, not URLs');
  if (!/\.mp4$/i.test(path)) return fail('only .mp4 files are accepted');
  let st;
  try { st = lstatSync(path); } catch { return fail('video not found'); }
  if (st.isSymbolicLink()) return fail('video is a symlink');
  if (!st.isFile()) return fail('video is not a regular file');
  let fd: number;
  try { fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return fail('cannot open video without following links'); }
  try {
    const f = fstatSync(fd);
    if (!f.isFile() || f.ino !== st.ino || f.dev !== st.dev) fail('video changed identity while opening');
    if (f.size === 0) fail('video is empty');
    if (f.size > maxBytes) fail(`video exceeds ${maxBytes} bytes`);
    const head = new Uint8Array(12);
    readSync(fd, head, 0, 12, 0);
    const brand = checkFtyp(head, f.size);
    const h = createHash('sha256');
    const buf = Buffer.allocUnsafe(1024 * 1024);
    for (let pos = 0; pos < f.size;) {
      const n = readSync(fd, buf, 0, Math.min(buf.length, f.size - pos), pos);
      if (n <= 0) fail('video shrank while reading');
      h.update(buf.subarray(0, n)); pos += n;
    }
    return { fd, size: f.size, ino: f.ino, dev: f.dev, mtimeMs: f.mtimeMs, brand, sha256: h.digest('hex'), name: basename(path) };
  } catch (e) { closeSync(fd); throw e; }
}

export function recheckVideo(v: Video) {
  const f = fstatSync(v.fd);
  if (f.size !== v.size || f.mtimeMs !== v.mtimeMs || f.ino !== v.ino) fail('video changed during the run');
}

// ---------- server ----------

// One range per request; open or oversized ranges are answered with at most LIMITS.rangeChunk bytes.
export function parseRange(h: string | null, size: number): { start: number; end: number } | 'bad' | null {
  if (h === null) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(h.trim());
  if (!m || (m[1] === '' && m[2] === '')) return 'bad';
  let start: number, end: number;
  if (m[1] === '') { const n = Number(m[2]); if (n === 0) return 'bad'; start = Math.max(0, size - n); end = size - 1; }
  else { start = Number(m[1]); end = m[2] === '' ? size - 1 : Math.min(Number(m[2]), size - 1); }
  if (!Number.isSafeInteger(start) || start >= size || end < start) return 'bad';
  return { start, end: Math.min(end, start + LIMITS.rangeChunk - 1) };
}

// Constant page. No script of its own (CSP script-src 'none'); the runner drives it through the DevTools protocol.
export const PAGE = '<!doctype html><html><head><meta charset="utf-8"><title>frames</title></head>'
  + '<body style="margin:0;background:#000"><video id="v" muted playsinline preload="auto" disableremoteplayback src="v.mp4"></video></body></html>';

const COMMON = {
  'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer',
  'cross-origin-resource-policy': 'same-origin', 'cross-origin-opener-policy': 'same-origin',
};
const CSP = "default-src 'none'; media-src 'self'; script-src 'none'; style-src 'unsafe-inline'; img-src 'none'; connect-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'";

export type Served = { origin: string; base: string; stop: () => void; refused: () => number };

export function serve(video: Pick<Video, 'fd' | 'size'>): Served {
  const token = randomBytes(32).toString('base64url');
  let refused = 0;
  let host = '';
  const no = (status = 404) => { refused++; return new Response(null, { status, headers: COMMON }); };
  const read = (start: number, len: number) => {
    const b = Buffer.allocUnsafe(len);
    let got = 0;
    while (got < len) { const n = readSync(video.fd, b, got, len - got, start + got); if (n <= 0) break; got += n; }
    if (got !== len) fail('video shrank while serving');
    return b;
  };
  const server = Bun.serve({
    hostname: '127.0.0.1', port: 0, reusePort: false, idleTimeout: 30,
    fetch(req) {
      if (req.method !== 'GET' && req.method !== 'HEAD') return no(405);
      if (req.headers.get('host') !== host) return no(421);
      const site = req.headers.get('sec-fetch-site');
      if (site !== null && site !== 'same-origin' && site !== 'none') return no(403);
      const url = new URL(req.url);
      if (url.search !== '') return no();
      if (url.pathname === `/${token}/`) {
        return new Response(req.method === 'HEAD' ? null : PAGE, { headers: { ...COMMON, 'content-type': 'text/html; charset=utf-8', 'content-security-policy': CSP } });
      }
      if (url.pathname !== `/${token}/v.mp4`) return no();
      const r = parseRange(req.headers.get('range'), video.size);
      const h = { ...COMMON, 'content-type': 'video/mp4', 'accept-ranges': 'bytes' };
      if (r === 'bad') { refused++; return new Response(null, { status: 416, headers: { ...h, 'content-range': `bytes */${video.size}` } }); }
      const { start, end } = r ?? { start: 0, end: Math.min(video.size, LIMITS.rangeChunk) - 1 };
      const body = req.method === 'HEAD' ? null : read(start, end - start + 1);
      if (r === null && end === video.size - 1) return new Response(body, { status: 200, headers: { ...h, 'content-length': String(video.size) } });
      return new Response(body, { status: 206, headers: { ...h, 'content-length': String(end - start + 1), 'content-range': `bytes ${start}-${end}/${video.size}` } });
    },
  });
  host = `127.0.0.1:${server.port}`;
  const origin = `http://${host}`;
  return { origin, base: `${origin}/${token}/`, stop: () => server.stop(true), refused: () => refused };
}

// ---------- layout ----------

export function sampleTimes(duration: number, n: number): number[] {
  const last = Math.max(0, duration - 0.001);
  return Array.from({ length: n }, (_, i) => Math.min(last, (duration * (i + 0.5)) / n));
}

export const LABEL_PX = 22;

// Columns ~ square sheet; tiles keep the video aspect; the tile width shrinks until the sheet fits the caps.
export function sheetLayout(n: number, vw: number, vh: number, tileWidth: number) {
  const cols = Math.ceil(Math.sqrt(n));
  const rows = Math.ceil(n / cols);
  let tw = Math.min(tileWidth, vw);
  for (;;) {
    const th = Math.max(1, Math.round((tw * vh) / vw));
    const w = cols * tw, h = rows * (th + LABEL_PX);
    if ((w <= LIMITS.sheetSide.max && h <= LIMITS.sheetSide.max && w * h <= LIMITS.sheetPixels.max) || tw <= 16) {
      if (w > LIMITS.sheetSide.max || h > LIMITS.sheetSide.max) return fail('video aspect ratio is too extreme for a contact sheet');
      return { cols, rows, tileW: tw, tileH: th, width: w, height: h };
    }
    tw = Math.floor(tw * 0.9);
  }
}

export function fitFrame(vw: number, vh: number, maxSide: number) {
  const s = Math.min(1, maxSide / Math.max(vw, vh));
  return { width: Math.max(1, Math.round(vw * s)), height: Math.max(1, Math.round(vh * s)), scaled: s < 1 };
}

export const fmtTime = (t: number) => {
  const ms = Math.round(t * 1000);
  const h = Math.floor(ms / 3600000), m = Math.floor(ms / 60000) % 60, s = Math.floor(ms / 1000) % 60;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(ms % 1000).padStart(3, '0')}`;
};

// ---------- in-page functions (run inside Chromium via page.evaluate; must be self-contained) ----------

const pageLoad = async ({ timeoutMs }: { timeoutMs: number }) => {
  const v = document.getElementById('v') as HTMLVideoElement;
  v.muted = true; v.volume = 0;
  if (v.readyState < 1) {
    await new Promise<void>((res, rej) => {
      const t = setTimeout(() => rej(new Error('timed out loading video metadata')), timeoutMs);
      v.addEventListener('loadedmetadata', () => { clearTimeout(t); res(); }, { once: true });
      v.addEventListener('error', () => { clearTimeout(t); rej(new Error(`video error ${v.error?.code ?? '?'}: the browser cannot decode this file`)); }, { once: true });
    });
  }
  return { duration: v.duration, width: v.videoWidth, height: v.videoHeight };
};

const pageSheetInit = ({ width, height }: { width: number; height: number }) => {
  const c = document.createElement('canvas');
  c.id = 'sheet'; c.width = width; c.height = height; c.style.display = 'none';
  const g = c.getContext('2d')!;
  g.fillStyle = '#111'; g.fillRect(0, 0, width, height);
  document.body.appendChild(c);
};

// Waits for `seeked` and reports the media clock after it. It deliberately does not claim which frame was
// presented: a frame callback cannot be tied to the canvas draw that follows (it may report an earlier frame).
const pageSeek = async ({ t, timeoutMs }: { t: number; timeoutMs: number }) => {
  const v = document.getElementById('v') as HTMLVideoElement;
  await new Promise<void>((res, rej) => {
    const done = (f: () => void) => { clearTimeout(timer); v.removeEventListener('seeked', ok); v.removeEventListener('error', bad); f(); };
    const ok = () => done(res);
    const bad = () => done(() => rej(new Error(`video error ${v.error?.code ?? '?'} while seeking to ${t}s`)));
    const timer = setTimeout(() => done(() => rej(new Error(`timed out seeking to ${t}s`))), timeoutMs);
    v.addEventListener('seeked', ok); v.addEventListener('error', bad);
    v.currentTime = t;
  });
  if (v.readyState < 2) throw new Error(`no decoded frame at ${t}s`);
  return { currentTime: v.currentTime };
};

const pageTile = ({ x, y, w, h, label, labelPx }: { x: number; y: number; w: number; h: number; label: string; labelPx: number }) => {
  const v = document.getElementById('v') as HTMLVideoElement;
  const g = (document.getElementById('sheet') as HTMLCanvasElement).getContext('2d')!;
  g.drawImage(v, x, y, w, h);
  g.fillStyle = '#000'; g.fillRect(x, y + h, w, labelPx);
  g.fillStyle = '#fff'; g.font = `${labelPx - 8}px monospace`; g.textBaseline = 'middle';
  g.fillText(label, x + 4, y + h + labelPx / 2, w - 8);
};

const pageExport = ({ id, width, height, quality }: { id: string | null; width: number; height: number; quality: number }) => {
  let c: HTMLCanvasElement;
  if (id) c = document.getElementById(id) as HTMLCanvasElement;
  else {
    c = document.createElement('canvas'); c.width = width; c.height = height;
    c.getContext('2d')!.drawImage(document.getElementById('v') as HTMLVideoElement, 0, 0, width, height);
  }
  const url = c.toDataURL('image/jpeg', quality);
  return url.startsWith('data:image/jpeg;base64,') ? url.slice(23) : '';
};

export const PAGE_FNS = { pageLoad, pageSheetInit, pageSeek, pageTile, pageExport };

// ---------- browser ----------

// Minimal surface of playwright-core that is used; tests substitute a stub.
export type PW = { chromium: { launch(o: object): Promise<any> } };

export async function loadPlaywright(cwd = process.cwd()): Promise<PW> {
  let p: string;
  try { p = Bun.resolveSync('playwright-core', cwd); } catch {
    return fail('playwright-core does not resolve from the current directory. Run from a scratch directory that has it (see the browser kit); this tool installs nothing.');
  }
  return (await import(p)) as PW;
}

export function chromiumPath(): string {
  const p = Bun.which('chromium');
  return p ?? fail('`chromium` is not on PATH: load the browser kit');
}

export const CHROME_ARGS = [
  '--disable-dev-shm-usage', '--disable-gpu', '--mute-audio', '--no-first-run', '--no-default-browser-check',
  '--disable-background-networking', '--disable-component-update', '--disable-default-apps', '--disable-extensions',
  '--disable-sync', '--disable-domain-reliability', '--disable-client-side-phishing-detection', '--metrics-recording-only',
  '--disable-features=MediaRouter,OptimizationHints,Translate,AutofillServerCommunication,CertificateTransparencyComponentUpdater',
  '--host-resolver-rules=MAP * ~NOTFOUND, EXCLUDE 127.0.0.1',
];

// ---------- output ----------

// Filesystem calls used for outputs; tests substitute failing ones.
export const REAL_IO = {
  mkdir: (p: string) => mkdirSync(p, { mode: 0o700 }), chmod: chmodSync,
  open: (p: string) => openSync(p, constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600),
  write: (fd: number, b: Uint8Array, off: number) => writeSync(fd, b, off, b.length - off), close: closeSync,
  unlink: unlinkSync, rmdir: rmdirSync,
};
export type IO = typeof REAL_IO;

// Everything is tracked *before* the step that could fail after creating it: the directory right after mkdir
// (before chmod), each file right after its exclusive open (before any byte is written).
export class Out {
  written: string[] = [];
  created = false;
  total = 0;
  dir: string;
  constructor(dir: string, private maxJpeg: number, private maxTotal: number, private io: IO = REAL_IO) { this.dir = resolve(dir); }
  create() {
    let pst;
    try { pst = lstatSync(dirname(this.dir)); } catch { return fail('parent of --out does not exist'); }
    if (!pst.isDirectory()) fail('parent of --out is not a directory');
    try { this.io.mkdir(this.dir); } catch (e: any) { return fail(e?.code === 'EEXIST' ? '--out already exists; give a new directory' : 'cannot create --out'); }
    this.created = true;
    this.io.chmod(this.dir, 0o700);
  }
  write(name: string, data: Uint8Array, jpeg: boolean) {
    if (jpeg && data.length > this.maxJpeg) fail(`${name} would exceed ${this.maxJpeg} bytes`);
    if (this.total + data.length > this.maxTotal) fail(`outputs would exceed ${this.maxTotal} bytes`);
    const p = join(this.dir, name);
    const fd = this.io.open(p);
    this.written.push(p);
    try {
      for (let off = 0; off < data.length;) {
        const n = this.io.write(fd, data, off);
        if (n <= 0) fail(`short write to ${name}`);
        off += n;
      }
    } finally { this.io.close(fd); }
    this.total += data.length;
    return { file: name, bytes: data.length, sha256: createHash('sha256').update(data).digest('hex') };
  }
  // Returns what could not be removed.
  discard(): string[] {
    const errs: string[] = [];
    for (const p of this.written) try { this.io.unlink(p); } catch (e: any) { if (e?.code !== 'ENOENT') errs.push(`could not remove ${basename(p)} (${e?.code ?? e?.message ?? e})`); }
    this.written = [];
    if (this.created) try { this.io.rmdir(this.dir); this.created = false; } catch (e: any) { errs.push(`could not remove the output directory ${this.dir} (${e?.code ?? e?.message ?? e})`); }
    return errs;
  }
}

export function decodeJpeg(b64: string, what: string): Uint8Array {
  const b = Buffer.from(b64, 'base64');
  if (b.length < 4 || b[0] !== 0xff || b[1] !== 0xd8 || b[b.length - 2] !== 0xff || b[b.length - 1] !== 0xd9) fail(`${what}: browser did not return a JPEG`);
  return b;
}

// ---------- run ----------

export type Deps = { playwright: () => Promise<PW>; chromium: () => string; signal?: AbortSignal; io?: IO; closeTimeoutMs?: number; lateLaunchTimeoutMs?: number };

// Cleanup has its own bounds: it never uses the run's deadline or interrupt, which may already have fired.
const within = <T>(p: Promise<T>, ms: number, what: string): Promise<T> => {
  let timer: Timer;
  return Promise.race([p, new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Error(`${what} timed out after ${ms}ms`)), ms); })])
    .finally(() => clearTimeout(timer));
};
const msg = (e: any) => String(e?.message ?? e).split('\n')[0].slice(0, 300);

export async function run(o: Options, deps: Deps = { playwright: loadPlaywright, chromium: chromiumPath }) {
  const started = Date.now();
  const deadline = started + o.timeoutMs;
  const closeMs = deps.closeTimeoutMs ?? 10000;
  const cleanups: [string, () => Promise<unknown> | unknown][] = [];
  let out: Out | null = null;
  let ok = false;
  let primary: unknown = null;

  // Every await of the run is bounded by the overall deadline and by an interrupt.
  const bounded = <T>(p: Promise<T>, what: string, ms = deadline - Date.now()): Promise<T> => {
    const left = Math.min(ms, deadline - Date.now());
    if (left <= 0) { p.catch(() => {}); return Promise.reject(new Fail(`timed out (${what})`)); }
    let timer: Timer;
    let onAbort: () => void = () => {};
    return Promise.race([
      p,
      new Promise<never>((_, rej) => { timer = setTimeout(() => rej(new Fail(`timed out (${what})`)), left); }),
      new Promise<never>((_, rej) => {
        if (!deps.signal) return;
        onAbort = () => rej(new Fail('interrupted', 130));
        if (deps.signal.aborted) onAbort(); else deps.signal.addEventListener('abort', onAbort, { once: true });
      }),
    ]).finally(() => { clearTimeout(timer); deps.signal?.removeEventListener('abort', onAbort); });
  };
  const jpeg = async (page: any, arg: object, what: string) => {
    for (const quality of [0.85, 0.7, 0.5]) {
      const b = decodeJpeg(await bounded(page.evaluate(pageExport, { ...arg, quality }), `encoding ${what}`), what);
      if (b.length <= o.maxJpegBytes) return { bytes: b, quality };
    }
    return fail(`${what} exceeds ${o.maxJpegBytes} bytes even at low quality`);
  };

  try {
    const video = openVideo(o.video, o.maxInputBytes);
    cleanups.push(['closing the video', () => closeSync(video.fd)]);
    const exe = deps.chromium();
    const pw = await bounded(deps.playwright(), 'loading playwright-core');
    out = new Out(o.out, o.maxJpegBytes, o.maxTotalBytes, deps.io);
    out.create();

    const srv = serve(video);
    cleanups.push(['stopping the server', () => srv.stop()]);

    // The launch promise is kept: if the run gives up waiting (deadline, interrupt), a browser that starts
    // afterwards is still awaited and closed by cleanup.
    const launching: Promise<any> = pw.chromium.launch({ executablePath: exe, headless: true, args: CHROME_ARGS, timeout: 30000 });
    launching.catch(() => {});
    cleanups.push(['closing chromium', async () => {
      let b: any;
      try { b = await within(launching, deps.lateLaunchTimeoutMs ?? 35000, 'waiting for a pending chromium launch'); } catch (e) {
        if (e instanceof Error && /pending chromium launch timed out/.test(e.message)) throw e;
        return; // the launch itself failed: nothing to close
      }
      await within(Promise.resolve(b.close()), closeMs, 'closing chromium');
    }]);
    const browser = await bounded(launching, 'launching chromium');
    const context = await bounded(browser.newContext({
      acceptDownloads: false, serviceWorkers: 'block', viewport: { width: 640, height: 360 }, bypassCSP: false,
    }), 'creating a browser context');
    let blocked = 0;
    await bounded(context.route('**/*', (r: any) => {
      if (r.request().url().startsWith(srv.base)) return r.continue();
      blocked++; return r.abort('blockedbyclient');
    }), 'routing');
    let page: any = null;
    context.on?.('page', (p: any) => { if (page !== null && p !== page) { blocked++; p.close().catch(() => {}); } });
    page = await bounded(context.newPage(), 'opening a page');
    await bounded(page.goto(srv.base, { waitUntil: 'load', timeout: Math.max(1, deadline - Date.now()) }), 'loading the page');

    const meta = await bounded(page.evaluate(pageLoad, { timeoutMs: Math.min(o.seekTimeoutMs * 3, deadline - Date.now()) }), 'loading video metadata');
    const { duration, width, height } = meta as { duration: number; width: number; height: number };
    if (!Number.isFinite(duration) || duration <= 0) fail('video duration is unknown or zero; it cannot be sampled by seeking');
    if (duration > LIMITS.durationSec.max) fail(`video is longer than ${LIMITS.durationSec.max}s`);
    if (!(width > 0 && height > 0)) fail('video has no picture (no decodable video track)');
    if (width > LIMITS.videoSide.max || height > LIMITS.videoSide.max) fail(`video is larger than ${LIMITS.videoSide.max}px`);
    for (const t of o.framesAt) if (t > duration) fail(`--frames-at ${t} is past the end (${duration.toFixed(3)}s)`);

    const seek = async (t: number) => {
      const r = await bounded(page.evaluate(pageSeek, { t, timeoutMs: o.seekTimeoutMs }), `seeking to ${t}s`, o.seekTimeoutMs + 3000) as { currentTime: number };
      if (!Number.isFinite(r?.currentTime)) fail(`seek to ${t}s gave no time`);
      return r.currentTime;
    };

    const layout = sheetLayout(o.samples, width, height, o.tileWidth);
    await bounded(page.evaluate(pageSheetInit, { width: layout.width, height: layout.height }), 'preparing the sheet');
    const samples = [];
    const times = sampleTimes(duration, o.samples);
    for (let i = 0; i < times.length; i++) {
      const seeked = await seek(times[i]);
      const x = (i % layout.cols) * layout.tileW, y = Math.floor(i / layout.cols) * (layout.tileH + LABEL_PX);
      await bounded(page.evaluate(pageTile, { x, y, w: layout.tileW, h: layout.tileH, label: tileLabel(i + 1, seeked), labelPx: LABEL_PX }), 'drawing a tile');
      samples.push({ index: i + 1, requested: round(times[i]), seekedCurrentTime: round(seeked), tile: { x, y, width: layout.tileW, height: layout.tileH } });
    }
    const sj = await jpeg(page, { id: 'sheet', width: 0, height: 0 }, 'contact sheet');
    const sheet = { ...out.write('contact-sheet.jpg', sj.bytes, true), width: layout.width, height: layout.height, quality: sj.quality, cols: layout.cols, rows: layout.rows };

    const fit = fitFrame(width, height, o.frameMaxSide);
    const frames = [];
    for (let i = 0; i < o.framesAt.length; i++) {
      const req = Math.min(o.framesAt[i], Math.max(0, duration - 0.001));
      const seeked = await seek(req);
      const fj = await jpeg(page, { id: null, width: fit.width, height: fit.height }, `frame at ${req}s`);
      frames.push({ ...out.write(frameName(i + 1, seeked), fj.bytes, true), requested: round(o.framesAt[i]), seekedCurrentTime: round(seeked), width: fit.width, height: fit.height, scaledDown: fit.scaled, quality: fj.quality });
    }

    recheckVideo(video);
    const result = {
      status: 'done', tool: 'video-frame-inspection', version: VERSION,
      input: { name: video.name, bytes: video.size, sha256: video.sha256, ftypBrand: video.brand },
      video: { duration: round(duration), width, height },
      sheet, samples, frames,
      requests: { refusedByServer: srv.refused(), blockedInBrowser: blocked },
      elapsedMs: Date.now() - started,
      note: TIME_NOTE,
    };
    out.write('metadata.json', new TextEncoder().encode(JSON.stringify(result, null, 2) + '\n'), false);
    ok = true;
    return { ...result, out: out.dir };
  } catch (e) {
    primary = e;
    throw e;
  } finally {
    // Each step runs whatever happened before, with its own timeout; failures are collected and surfaced.
    const problems: string[] = [];
    for (const [what, c] of cleanups.reverse()) {
      try { await c(); } catch (e) { problems.push(`${what}: ${msg(e)}`); }
    }
    if (problems.length) ok = false;
    if (!ok && out) problems.push(...out.discard());
    if (problems.length) {
      const base = primary === null ? 'the run finished but cleanup failed, so its outputs were discarded'
        : primary instanceof Fail ? primary.message : `unexpected error: ${msg(primary)}`;
      // eslint-disable-next-line no-unsafe-finally
      throw new Fail(`${base}; cleanup failed: ${problems.join('; ')}`, primary instanceof Fail ? primary.code : 1);
    }
  }
}

export const TIME_NOTE = 'requested is the time asked for; seekedCurrentTime is video.currentTime after the browser fired `seeked`. '
  + 'The image is what the browser drew for that position; the exact presentation time of that frame is not measured. '
  + 'Audio was never played. No external request was allowed.';
export const tileLabel = (i: number, seeked: number) => `#${i} seek ${fmtTime(seeked)}`;
export const frameName = (i: number, seeked: number) => `frame-${String(i).padStart(2, '0')}-seek-${seeked.toFixed(3)}s.jpg`;

const round = (t: number) => Math.round(t * 1e6) / 1e6;

// ---------- cli ----------

if (import.meta.main) {
  const ac = new AbortController();
  for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP'] as const) process.on(s, () => ac.abort());
  let code = 0;
  try {
    const o = parseArgs(process.argv.slice(2));
    const r = await run(o, { playwright: loadPlaywright, chromium: chromiumPath, signal: ac.signal });
    console.log(JSON.stringify(r));
  } catch (e: any) {
    code = e instanceof Fail ? e.code : 1;
    if (code === 2) console.error(e.message);
    else console.log(JSON.stringify({ status: 'failed', reason: e instanceof Fail ? e.message : `unexpected error: ${String(e?.message ?? e).split('\n')[0].slice(0, 300)}` }));
  }
  process.exit(code);
}
