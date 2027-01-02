import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, statSync, symlinkSync, writeFileSync, writeSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  CHROME_ARGS, Fail, LIMITS, Out, PAGE, PAGE_FNS, REAL_IO, TIME_NOTE, checkFtyp, fitFrame, fmtTime, openVideo, parseArgs, parseRange, run,
  sampleTimes, serve, sheetLayout, type Deps, type IO, type Options, type PW,
} from './inspect';

// Synthetic inputs only: fake MP4 bytes for the file checks and a stub browser for the runner. A real-browser
// test at the end runs only where `chromium` is on PATH and playwright-core resolves from the current directory.
const work = mkdtempSync(join(tmpdir(), 'vfi test '));
afterAll(() => rmSync(work, { recursive: true, force: true }));
let n = 0;
const ftyp = (brand = 'isom', size = 24) => {
  const b = Buffer.alloc(size);
  b.writeUInt32BE(size, 0); b.write('ftyp', 4, 'latin1'); b.write(brand, 8, 'latin1'); b.writeUInt32BE(512, 12);
  return b;
};
const fakeMp4 = (extra = 4096, head = ftyp()) => {
  const p = join(work, `v${n++}.mp4`);
  writeFileSync(p, Buffer.concat([head, Buffer.alloc(extra, 7)]));
  return p;
};
const failsWith = (f: () => unknown, re: RegExp) => { expect(f).toThrow(re); };
const opts = (o: Partial<Options> = {}): Options => ({ ...parseArgs([fakeMp4(), '--out', join(work, `o${n++}`)]), ...o });

// ---------- arguments ----------

test('parses arguments within caps and rejects the rest as usage', () => {
  const o = parseArgs(['a.mp4', '--out', 'x', '--samples', '9', '--frames-at', '3,1.5,3', '--timeout', '30']);
  expect(o).toMatchObject({ video: 'a.mp4', out: 'x', samples: 9, framesAt: [1.5, 3], timeoutMs: 30000 });
  for (const bad of [[], ['a.mp4'], ['a.mp4', 'b.mp4', '--out', 'x'], ['a.mp4', '--out', 'x', '--samples', '0'],
    ['a.mp4', '--out', 'x', '--samples', '101'], ['a.mp4', '--out', 'x', '--frames-at', '1,2,3,4,5,6,7,8,9'],
    ['a.mp4', '--out', 'x', '--frames-at', '-1'], ['a.mp4', '--out', 'x', '--max-input-mb', '999999'], ['a.mp4', '--out', 'x', '--bogus']]) {
    try { parseArgs(bad); throw new Error('accepted'); } catch (e) { expect(e).toBeInstanceOf(Fail); expect((e as Fail).code).toBe(2); }
  }
});

// ---------- input ----------

test('accepts only a plausible leading ftyp box', () => {
  expect(checkFtyp(ftyp('mp42'), 100)).toBe('mp42');
  failsWith(() => checkFtyp(Buffer.from('RIFF....WEBP'), 100), /first box is not ftyp/);
  const small = ftyp(); small.writeUInt32BE(8, 0); failsWith(() => checkFtyp(small, 100), /implausible/);
  failsWith(() => checkFtyp(ftyp('isom', 24), 20), /implausible/);
  const big = ftyp(); big.writeUInt32BE(1, 0); failsWith(() => checkFtyp(big, 100), /implausible/);
  failsWith(() => checkFtyp(ftyp('is\u0001m'), 100), /not printable/);
  failsWith(() => checkFtyp(new Uint8Array(4), 100), /too short/);
});

test('opens only a local regular bounded .mp4, never following links', () => {
  const p = fakeMp4();
  const v = openVideo(p, 1 << 20);
  expect(v).toMatchObject({ brand: 'isom', size: 24 + 4096 });
  expect(v.name).toBe(p.split('/').pop()!);
  expect(v.sha256).toMatch(/^[0-9a-f]{64}$/);
  const link = join(work, 'link.mp4'); symlinkSync(p, link);
  failsWith(() => openVideo(link, 1 << 20), /symlink/);
  const dir = join(work, 'dir.mp4'); mkdirSync(dir);
  failsWith(() => openVideo(dir, 1 << 20), /not a regular file/);
  failsWith(() => openVideo(p, 1000), /exceeds 1000 bytes/);
  failsWith(() => openVideo(join(work, 'missing.mp4'), 1 << 20), /not found/);
  failsWith(() => openVideo('https://example.invalid/a.mp4', 1 << 20), /not URLs/);
  const webm = join(work, 'a.webm'); writeFileSync(webm, ftyp());
  failsWith(() => openVideo(webm, 1 << 20), /only \.mp4/);
  failsWith(() => openVideo(fakeMp4(100, Buffer.from('not a video at all')), 1 << 20), /not ftyp/);
  const empty = join(work, 'empty.mp4'); writeFileSync(empty, '');
  failsWith(() => openVideo(empty, 1 << 20), /empty/);
});

// ---------- server ----------

test('parses single byte ranges and bounds each answer', () => {
  expect(parseRange(null, 100)).toBeNull();
  expect(parseRange('bytes=0-', 100)).toEqual({ start: 0, end: 99 });
  expect(parseRange('bytes=10-19', 100)).toEqual({ start: 10, end: 19 });
  expect(parseRange('bytes=90-500', 100)).toEqual({ start: 90, end: 99 });
  expect(parseRange('bytes=-10', 100)).toEqual({ start: 90, end: 99 });
  expect(parseRange('bytes=0-', 10 * LIMITS.rangeChunk)).toEqual({ start: 0, end: LIMITS.rangeChunk - 1 });
  for (const bad of ['bytes=100-', 'bytes=5-1', 'bytes=-', 'bytes=-0', 'bytes=0-1,5-6', 'items=0-1']) expect(parseRange(bad, 100)).toBe('bad');
});

test('serves the constant page and the video with seeking, on 127.0.0.1 at an unguessable path only', async () => {
  const v = openVideo(fakeMp4(5000), 1 << 20);
  const s = serve(v);
  try {
    expect(s.origin).toMatch(/^http:\/\/127\.0\.0\.1:\d+$/);
    expect(s.base).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/[A-Za-z0-9_-]{43}\/$/);
    const page = await fetch(s.base);
    expect(page.status).toBe(200);
    expect(await page.text()).toBe(PAGE);
    expect(page.headers.get('content-security-policy')).toContain("script-src 'none'");
    expect(page.headers.get('content-security-policy')).toContain("connect-src 'none'");
    expect(PAGE).not.toMatch(/https?:|<script|<link|<img/i);

    const r = await fetch(s.base + 'v.mp4', { headers: { range: 'bytes=4-11' } });
    expect(r.status).toBe(206);
    expect(r.headers.get('content-range')).toBe(`bytes 4-11/${v.size}`);
    expect(Buffer.from(await r.arrayBuffer()).toString('latin1')).toBe('ftypisom');
    const full = await fetch(s.base + 'v.mp4');
    expect(full.status).toBe(200);
    expect((await full.arrayBuffer()).byteLength).toBe(v.size);
    expect((await fetch(s.base + 'v.mp4', { headers: { range: `bytes=${v.size}-` } })).status).toBe(416);

    const before = s.refused();
    expect((await fetch(`${s.origin}/`)).status).toBe(404);
    expect((await fetch(`${s.origin}/v.mp4`)).status).toBe(404);
    expect((await fetch(s.base.replace(/\/[^/]+\/$/, '/AAAA/') + 'v.mp4')).status).toBe(404);
    expect((await fetch(s.base + '?x=1')).status).toBe(404);
    expect((await fetch(s.base, { method: 'POST' })).status).toBe(405);
    expect((await fetch(s.base, { headers: { host: 'evil.example' } })).status).toBe(421);
    expect((await fetch(s.base, { headers: { 'sec-fetch-site': 'cross-site' } })).status).toBe(403);
    expect(s.refused()).toBe(before + 7);
  } finally { s.stop(); }
  await expect(fetch(s.base)).rejects.toThrow();
});

// ---------- layout ----------

test('spaces samples inside the duration and keeps sheets and frames within caps', () => {
  expect(sampleTimes(10, 4)).toEqual([1.25, 3.75, 6.25, 8.75]);
  expect(sampleTimes(0.0005, 1)[0]).toBe(0);
  const l = sheetLayout(16, 1920, 1080, 320);
  expect(l).toMatchObject({ cols: 4, rows: 4, tileW: 320, tileH: 180, width: 1280 });
  const big = sheetLayout(100, 16384, 16384, 1024);
  expect(big.width).toBeLessThanOrEqual(LIMITS.sheetSide.max);
  expect(big.height).toBeLessThanOrEqual(LIMITS.sheetSide.max);
  expect(big.width * big.height).toBeLessThanOrEqual(LIMITS.sheetPixels.max);
  expect(sheetLayout(4, 100, 50, 320).tileW).toBe(100);
  failsWith(() => sheetLayout(100, 1, 16384, 1024), /aspect/);
  expect(fitFrame(7680, 4320, 3840)).toEqual({ width: 3840, height: 2160, scaled: true });
  expect(fitFrame(640, 360, 3840)).toEqual({ width: 640, height: 360, scaled: false });
  expect(fmtTime(3723.0456)).toBe('01:02:03.046');
});

// ---------- runner with a stub browser ----------

const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1, 2, 3, 0xff, 0xd9]).toString('base64');
const SEEK_OFFSET = 0.004; // the stub's seeked clock differs from the request, so the two can be told apart

type StubCfg = {
  duration?: number; width?: number; height?: number; seek?: (t: number) => Promise<unknown>; jpeg?: () => string;
  launch?: () => Promise<void>; close?: () => Promise<void>;
};
function stub(cfg: StubCfg = {}) {
  const log: any = { launched: null, closed: 0, closeDone: 0, goto: null, route: null, evaluated: [] as string[], labels: [] as string[], servedPage: '', servedRange: 0, contextOpts: null };
  const page = {
    goto: async (url: string) => {
      log.goto = url;
      log.servedPage = await (await fetch(url)).text();
      log.servedRange = (await fetch(url + 'v.mp4', { headers: { range: 'bytes=0-3' } })).status;
    },
    evaluate: async (fn: Function, arg: any) => {
      const name = Object.entries(PAGE_FNS).find(([, f]) => f === fn)?.[0] ?? '?';
      log.evaluated.push(name);
      if (name === 'pageLoad') return { duration: cfg.duration ?? 10, width: cfg.width ?? 640, height: cfg.height ?? 360 };
      if (name === 'pageSeek') return cfg.seek ? cfg.seek(arg.t) : { currentTime: arg.t + SEEK_OFFSET };
      if (name === 'pageTile') log.labels.push(arg.label);
      if (name === 'pageExport') return cfg.jpeg ? cfg.jpeg() : JPEG;
      return undefined;
    },
  };
  const context = { route: async (_: string, h: any) => { log.route = h; }, on: () => {}, newPage: async () => page };
  const pw: PW = {
    chromium: {
      launch: async (o: any) => {
        log.launched = o;
        if (cfg.launch) await cfg.launch();
        return {
          newContext: async (c: any) => { log.contextOpts = c; return context; },
          close: async () => { log.closed++; if (cfg.close) await cfg.close(); log.closeDone++; },
        };
      },
    },
  };
  return { log, deps: { playwright: async () => pw, chromium: () => '/stub/chromium' } as Deps };
}
const sleep = (ms: number) => new Promise(r => setTimeout(r, ms));

test('writes a private output dir with sheet, frames and metadata of requested and seeked times, then cleans up', async () => {
  const { log, deps } = stub();
  const o = opts({ samples: 4, framesAt: [2, 9.5] });
  const r: any = await run(o, deps);
  expect(r.status).toBe('done');
  expect(statSync(o.out).mode & 0o777).toBe(0o700);
  expect(readdirSync(o.out).sort()).toEqual(['contact-sheet.jpg', 'frame-01-seek-2.004s.jpg', 'frame-02-seek-9.504s.jpg', 'metadata.json']);
  for (const f of readdirSync(o.out)) expect(statSync(join(o.out, f)).mode & 0o777).toBe(0o600);
  const meta = JSON.parse(readFileSync(join(o.out, 'metadata.json'), 'utf8'));
  expect(meta.samples.map((s: any) => [s.requested, s.seekedCurrentTime])).toEqual([[1.25, 1.254], [3.75, 3.754], [6.25, 6.254], [8.75, 8.754]]);
  expect(log.labels).toEqual(['#1 seek 00:00:01.254', '#2 seek 00:00:03.754', '#3 seek 00:00:06.254', '#4 seek 00:00:08.754']);
  expect(meta.frames.map((f: any) => [f.requested, f.seekedCurrentTime, f.width, f.height])).toEqual([[2, 2.004, 640, 360], [9.5, 9.504, 640, 360]]);
  // No claim about which frame was presented.
  expect(JSON.stringify(meta)).not.toMatch(/presented|mediaTime/i);
  expect(meta.note).toBe(TIME_NOTE);
  expect(String(PAGE_FNS.pageSeek)).not.toContain('requestVideoFrameCallback');
  expect(meta.input).toMatchObject({ ftypBrand: 'isom' });
  expect(JSON.stringify(meta)).not.toContain(work); // no local paths in the metadata
  // Fresh, non-persistent, headless, no downloads, no audio, no name resolution beyond loopback.
  expect(log.launched).toMatchObject({ executablePath: '/stub/chromium', headless: true });
  expect(log.launched.userDataDir).toBeUndefined();
  expect(CHROME_ARGS).toContain('--mute-audio');
  expect(CHROME_ARGS.some(a => a.startsWith('--host-resolver-rules=MAP * ~NOTFOUND'))).toBe(true);
  expect(log.contextOpts).toMatchObject({ acceptDownloads: false, serviceWorkers: 'block' });
  expect(log.servedPage).toBe(PAGE);
  expect(log.servedRange).toBe(206);
  expect(log.closeDone).toBe(1);
  await expect(fetch(log.goto)).rejects.toThrow(); // server stopped
});

test('the browser route lets only the served base through', async () => {
  const { log, deps } = stub();
  await run(opts({ samples: 1 }), deps);
  const seen: string[] = [];
  const req = (url: string) => ({ request: () => ({ url: () => url }), continue: () => seen.push('continue ' + url), abort: () => seen.push('abort ' + url) });
  log.route(req(log.goto + 'v.mp4'));
  log.route(req('https://example.com/x.js'));
  log.route(req(log.goto.replace(/\/[^/]+\/$/, '/other/')));
  expect(seen.map(s => s.split(' ')[0])).toEqual(['continue', 'abort', 'abort']);
});

test('failures leave nothing behind and still close the browser and server', async () => {
  const cases: [StubCfg, Partial<Options>, RegExp][] = [
    [{ duration: Infinity }, {}, /duration is unknown/],
    [{ width: 0, height: 0 }, {}, /no picture/],
    [{ width: 20000 }, {}, /larger than/],
    [{}, { framesAt: [11] }, /past the end/],
    [{ seek: async (t) => { throw new Error(`video error 3 while seeking to ${t}s`); } }, {}, /video error 3/],
    [{ seek: () => new Promise(() => {}) }, { seekTimeoutMs: 100 }, /timed out \(seeking/],
    [{ seek: async () => ({ currentTime: NaN }) }, {}, /gave no time/],
    [{ jpeg: () => 'AAAA' }, {}, /did not return a JPEG/],
    [{ jpeg: () => Buffer.concat([Buffer.from([0xff, 0xd8]), Buffer.alloc(3000), Buffer.from([0xff, 0xd9])]).toString('base64') }, { maxJpegBytes: 1000 }, /exceeds 1000 bytes/],
    [{}, { samples: 2, framesAt: [1, 2], maxTotalBytes: 20 }, /outputs would exceed/],
  ];
  for (const [cfg, o, re] of cases) {
    const { log, deps } = stub(cfg);
    const op = opts(o);
    const err = await run(op, deps).then(() => null, e => e);
    expect(err?.message).toMatch(re);
    expect(err?.message).not.toMatch(/cleanup failed/);
    expect(existsSync(op.out)).toBe(false);
    expect(log.closeDone).toBe(1);
    await expect(fetch(log.goto)).rejects.toThrow();
  }
});

test('browser cleanup is awaited even after the run deadline has passed', async () => {
  // The run times out in a hung seek; closing takes a while and must still finish before run() returns.
  const { log, deps } = stub({ seek: () => new Promise(() => {}), close: () => sleep(150) });
  const o = opts({ timeoutMs: 200, seekTimeoutMs: 60000 });
  await expect(run(o, deps)).rejects.toThrow(/timed out \(seeking/);
  expect(log.closeDone).toBe(1);
  expect(existsSync(o.out)).toBe(false);
});

test('a browser that finishes launching after the run gave up is still closed', async () => {
  const late = stub({ launch: () => sleep(300) });
  const o = opts({ timeoutMs: 100 });
  await expect(run(o, late.deps)).rejects.toThrow(/timed out \(launching chromium\)/);
  expect(late.log.closeDone).toBe(1);
  expect(existsSync(o.out)).toBe(false);

  const ac = new AbortController();
  const cancelled = stub({ launch: () => { setTimeout(() => ac.abort(), 20); return sleep(200); } });
  await expect(run(opts(), { ...cancelled.deps, signal: ac.signal })).rejects.toThrow(/interrupted/);
  expect(cancelled.log.closeDone).toBe(1);
});

test('cleanup failures are surfaced, with the original error, and outputs are discarded', async () => {
  const boom = () => Promise.reject(new Error('boom'));
  let s = stub({ close: boom });
  let o = opts({ samples: 2 });
  await expect(run(o, s.deps)).rejects.toThrow(/run finished but cleanup failed.*closing chromium: boom/);
  expect(existsSync(o.out)).toBe(false);

  s = stub({ close: boom, duration: Infinity });
  o = opts();
  const e = await run(o, s.deps).then(() => null, x => x);
  expect(e).toBeInstanceOf(Fail);
  expect(e.message).toMatch(/^video duration is unknown.*; cleanup failed: closing chromium: boom$/);
  expect(existsSync(o.out)).toBe(false);

  s = stub({ close: () => new Promise(() => {}) });
  await expect(run(opts({ samples: 1 }), { ...s.deps, closeTimeoutMs: 50 })).rejects.toThrow(/closing chromium timed out after 50ms/);

  s = stub({ launch: () => new Promise(() => {}) });
  await expect(run(opts({ timeoutMs: 50 }), { ...s.deps, lateLaunchTimeoutMs: 50 })).rejects.toThrow(/timed out \(launching chromium\); cleanup failed: closing chromium: waiting for a pending chromium launch timed out/);

  // A launch that fails outright leaves nothing to close and is not a cleanup failure.
  const failing: Deps = { ...stub().deps, playwright: async () => ({ chromium: { launch: () => Promise.reject(new Error('no such binary')) } }) };
  const e2 = await run(opts(), failing).then(() => null, x => x);
  expect(e2.message).toMatch(/no such binary/);
  expect(e2.message).not.toMatch(/cleanup failed/);
});

test('the output dir is tracked before chmod and each file before its first byte', async () => {
  // chmod fails right after mkdir: the directory is still removed.
  let o = opts();
  await expect(run(o, { ...stub().deps, io: { ...REAL_IO, chmod: () => { throw new Error('EPERM chmod'); } } })).rejects.toThrow(/EPERM chmod/);
  expect(existsSync(o.out)).toBe(false);

  // A write fails after a partial write: the partial file and the directory are removed.
  o = opts({ samples: 1 });
  let calls = 0, partialSeen = false;
  const io: IO = {
    ...REAL_IO,
    write: (fd, b, off) => {
      if (calls++ === 0) return writeSync(fd, b, off, 2);
      partialSeen = statSync(join(o.out, 'contact-sheet.jpg')).size === 2;
      throw new Error('ENOSPC disk full');
    },
  };
  await expect(run(o, { ...stub().deps, io })).rejects.toThrow(/ENOSPC/);
  expect(partialSeen).toBe(true);
  expect(existsSync(o.out)).toBe(false);

  // If a partial file cannot be removed, that is reported, not hidden.
  o = opts({ samples: 1 });
  const stuck: IO = { ...REAL_IO, write: () => { throw new Error('EIO'); }, unlink: () => { const e: any = new Error('EACCES'); e.code = 'EACCES'; throw e; } };
  await expect(run(o, { ...stub().deps, io: stuck })).rejects.toThrow(/EIO; cleanup failed: could not remove contact-sheet\.jpg \(EACCES\); could not remove the output directory/);
  rmSync(o.out, { recursive: true, force: true });

  // Direct: a file is listed as written as soon as it is opened.
  const out = new Out(join(work, `direct${n++}`), 100, 100);
  out.create();
  const fails: IO = { ...REAL_IO, write: () => { throw new Error('EIO'); } };
  const o2 = new Out(out.dir, 100, 100, fails);
  expect(() => o2.write('x.jpg', new Uint8Array([1, 2]), true)).toThrow(/EIO/);
  expect(o2.written).toEqual([join(out.dir, 'x.jpg')]);
  expect(o2.discard()).toEqual([]);
  expect(readdirSync(out.dir)).toEqual([]);
  expect(out.discard()).toEqual([]);
  expect(existsSync(out.dir)).toBe(false);
});

test('refuses an existing output dir, and fails before making one when the browser is not available', async () => {
  const existing = join(work, 'exists'); mkdirSync(existing);
  await expect(run(opts({ out: existing }), stub().deps)).rejects.toThrow(/already exists/);
  expect(existsSync(existing)).toBe(true); // not ours, not removed
  const out = join(work, 'never');
  await expect(run(opts({ out }), { ...stub().deps, playwright: async () => { throw new Fail('playwright-core does not resolve'); } })).rejects.toThrow(/does not resolve/);
  await expect(run(opts({ out }), { ...stub().deps, chromium: () => { throw new Fail('`chromium` is not on PATH'); } })).rejects.toThrow(/not on PATH/);
  expect(existsSync(out)).toBe(false);
  await expect(run(opts({ out: join(work, 'no', 'parent') }), stub().deps)).rejects.toThrow(/parent of --out/);
});

test('an interrupt stops the run and cleans up', async () => {
  const ac = new AbortController();
  const { log, deps } = stub({ seek: () => { setTimeout(() => ac.abort(), 10); return new Promise(() => {}); } });
  const o = opts();
  await expect(run(o, { ...deps, signal: ac.signal })).rejects.toThrow(/interrupted/);
  expect(existsSync(o.out)).toBe(false);
  expect(log.closeDone).toBe(1);
});

test('the wrapper runs bun with auto-install disabled and keeps the caller directory', () => {
  const sh = readFileSync(join(import.meta.dir, 'bin', 'video-frame-inspection'), 'utf8');
  expect(sh).toMatch(/^exec bun --no-install "\$\(dirname "\$\(readlink -f "\$0"\)"\)\/\.\.\/inspect\.ts" "\$@"$/m);
  expect(sh).not.toMatch(/\bcd\b|bunx|bun (add|install|x)\b/);
});

// ---------- real browser, where available ----------

let pwPath: string | null = null;
try { pwPath = Bun.resolveSync('playwright-core', process.cwd()); } catch {}
const real = pwPath !== null && Bun.which('chromium') !== null;

// Chromium records the test video itself (MediaRecorder on a canvas): four 0.5 s segments of solid red, green,
// blue and white. The decoded pixels in the outputs must show the segment each requested time falls in.
const SEGMENTS: [number, number, number][] = [[255, 0, 0], [0, 255, 0], [0, 0, 255], [255, 255, 255]];
const near = (px: number[], want: number[]) => px.every((c, i) => Math.abs(c - want[i]) < 70);

test.skipIf(!real)('samples a synthetic MP4 with the real browser and shows the right decoded pixels (skipped without chromium + playwright-core)', async () => {
  const { chromium } = await import(pwPath!);
  const b = await chromium.launch({ executablePath: Bun.which('chromium'), headless: true, args: CHROME_ARGS });
  try {
    const p = await (await b.newContext()).newPage();
    const b64: string = await p.evaluate(async (segments: number[][]) => {
      const type = ['video/mp4;codecs=avc1.42E01E', 'video/mp4'].find(t => MediaRecorder.isTypeSupported(t));
      if (!type) return '';
      const c = document.createElement('canvas'); c.width = 160; c.height = 90;
      const g = c.getContext('2d')!;
      const rec = new MediaRecorder(c.captureStream(30), { mimeType: type }); const parts: Blob[] = [];
      rec.ondataavailable = e => parts.push(e.data);
      const paint = (s: number) => { const [r, gg, bb] = segments[Math.min(3, Math.floor(s / 0.5))]; g.fillStyle = `rgb(${r},${gg},${bb})`; g.fillRect(0, 0, 160, 90); };
      paint(0); rec.start();
      const t0 = performance.now();
      await new Promise<void>(res => { const f = () => { const s = (performance.now() - t0) / 1000; paint(s); if (s < 2) requestAnimationFrame(f); else res(); }; f(); });
      await new Promise(res => { rec.onstop = res; rec.stop(); });
      const u = new Uint8Array(await new Blob(parts).arrayBuffer()); let s = ''; for (const x of u) s += String.fromCharCode(x); return btoa(s);
    }, SEGMENTS);
    if (!b64) return; // this Chromium cannot record MP4; nothing to sample
    const video = join(work, 'synthetic.mp4'); writeFileSync(video, Buffer.from(b64, 'base64'));
    const out = join(work, 'real-out');
    const r: any = await run(parseArgs([video, '--out', out, '--samples', '4', '--frames-at', '1.25']));
    expect(r.video).toMatchObject({ width: 160, height: 90 });
    expect(r.video.duration).toBeGreaterThan(1.5);
    for (const s of r.samples) expect(Math.abs(s.seekedCurrentTime - s.requested)).toBeLessThan(0.05);
    expect(r.requests).toEqual({ refusedByServer: 0, blockedInBrowser: 0 });
    expect(readdirSync(out).sort()).toEqual(['contact-sheet.jpg', expect.stringMatching(/^frame-01-seek-1\.2\d\ds\.jpg$/), 'metadata.json']);

    // Decode the written JPEGs (in the same browser, from bytes, no network) and read pixels.
    const pixels = (file: string, points: [number, number][]) => p.evaluate(async ({ data, points }: { data: string; points: [number, number][] }) => {
      const img = new Image(); img.src = 'data:image/jpeg;base64,' + data; await img.decode();
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height;
      const g = c.getContext('2d')!; g.drawImage(img, 0, 0);
      return points.map(([x, y]) => Array.from(g.getImageData(x, y, 1, 1).data.slice(0, 3)));
    }, { data: readFileSync(join(out, file)).toString('base64'), points });
    const centres = r.samples.map((s: any) => [s.tile.x + s.tile.width / 2, s.tile.y + s.tile.height / 2] as [number, number]);
    const sheetPx = await pixels('contact-sheet.jpg', centres);
    r.samples.forEach((s: any, i: number) => {
      const want = SEGMENTS[Math.min(3, Math.floor(s.requested / 0.5))];
      expect({ t: s.requested, ok: near(sheetPx[i], want) }).toEqual({ t: s.requested, ok: true });
    });
    const [framePx] = await pixels(r.frames[0].file, [[80, 45]]);
    expect(near(framePx, SEGMENTS[2])).toBe(true);
    expect(r.frames[0]).toMatchObject({ width: 160, height: 90, requested: 1.25 });
  } finally { await b.close(); }
}, 60000);
