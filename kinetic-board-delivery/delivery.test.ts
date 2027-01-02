import { afterAll, expect, test } from 'bun:test';
import { existsSync, mkdirSync, mkdtempSync, rmSync, symlinkSync, writeFileSync, truncateSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createHash } from 'node:crypto';
import { inspect, findEntry, findChunk, LIMITS } from './delivery';

// Synthetic snapshots only. The fixture JS would write a marker file if anything ever executed it.
const work = mkdtempSync(join(tmpdir(), 'board delivery '));
afterAll(() => rmSync(work, { recursive: true, force: true }));
const marker = join(work, 'EXECUTED');

const meta = (build = BUILD, version = '1.4.2') => JSON.stringify({ build, version });
const page = `<!doctype html><html><head>
<!-- <script type="module" src="/assets/old-AAAAAAAA.js"></script> -->
<script type="module" crossorigin src="/assets/index-X-a2Z-90.js"></script>
<link rel="modulepreload" href="/assets/vendor-BBBBBBBB.js">
<script>window.x=1</script></head><body><div id="app"></div></body></html>`;
const BUILD = createHash('sha256').update(page).digest('hex').slice(0,16);
const HTML = page.replace('</head>', '  <meta name="kinetic-build" content="'+BUILD+'" />\n  </head>');
const ENTRY = `require('node:fs').writeFileSync(${JSON.stringify(marker)},'x');
const routes={rooms:()=>__vitePreload(()=>import(\`./rooms-AbCd0123.js\`),__vite__mapDeps([0,1])),lobby:()=>import("./lobby-Zz9_-aQ1.js"),roomsettings:()=>import('./roomsettings-QQQQQQQQ.js')};`;
const CHUNK = `require('node:fs').writeFileSync(${JSON.stringify(marker)},'x');export default function Rooms(){}`;
const sha = (s: string) => createHash('sha256').update(s).digest('hex');

let n = 0;
function snap(files: Record<string, string | null> = {}) {
  const dir = join(work, `s${n++}`);
  mkdirSync(join(dir, 'assets'), { recursive: true });
  const all: Record<string, string | null> = {
    'build.json': meta(), 'index.html': HTML, 'assets/index-X-a2Z-90.js': ENTRY,
    'assets/rooms-AbCd0123.js': CHUNK, 'build.after.json': meta(), ...files,
  };
  for (const [k, v] of Object.entries(all)) if (v !== null) writeFileSync(join(dir, k), v);
  return dir;
}
const rejected = (r: any, re: RegExp) => { expect(r.status).toBe('rejected'); expect(r.reason).toMatch(re); };

test('identifies the unique entry and literal lazy chunk with digests only, and executes nothing', () => {
  const r: any = inspect(snap(), '1.4.2', 'rooms');
  expect(r.status).toBe('identified');
  expect(r.build).toBe(BUILD);
  expect(r.entry).toEqual({ src: '/assets/index-X-a2Z-90.js', path: 'assets/index-X-a2Z-90.js', bytes: ENTRY.length, sha256: sha(ENTRY) });
  expect(r.chunk).toMatchObject({ name: 'rooms', specifier: './rooms-AbCd0123.js', path: 'assets/rooms-AbCd0123.js', sha256: sha(CHUNK), literalImports: 1 });
  expect(r.html.sha256).toBe(sha(HTML));
  expect(r.metadata.match).toBe(true);
  expect(r.note).toMatch(/NOT verified/);
  expect(JSON.stringify(r)).not.toContain('writeFileSync');
  expect(existsSync(marker)).toBe(false);
});

test('staged outputs name the safe local path needed, in capture order', () => {
  let r: any = inspect(snap({ 'assets/index-X-a2Z-90.js': null, 'assets/rooms-AbCd0123.js': null }), '1.4.2', 'rooms');
  expect([r.status, r.need]).toEqual(['staged', 'assets/index-X-a2Z-90.js']);
  r = inspect(snap({ 'assets/rooms-AbCd0123.js': null }), '1.4.2', 'rooms');
  expect([r.status, r.need]).toEqual(['staged', 'assets/rooms-AbCd0123.js']);
  expect(r.entry.sha256).toBe(sha(ENTRY));
  r = inspect(snap({ 'build.after.json': null }), '1.4.2', 'rooms');
  expect([r.status, r.need]).toEqual(['staged', 'build.after.json']);
  expect(r.reason).toMatch(/after the HTML and assets/);
  expect(inspect(snap({ 'index.html': null }), '1.4.2', 'rooms')).toMatchObject({ status: 'staged', need: 'index.html' });
  expect(inspect(snap({ 'build.json': null }), '1.4.2', 'rooms')).toMatchObject({ status: 'staged', need: 'build.json' });
});

test('metadata: requested version, format, and the second capture must match', () => {
  rejected(inspect(snap(), '1.4.3', 'rooms'), /version differs/);
  rejected(inspect(snap({ 'build.after.json': meta('fedcba9876543210') }), '1.4.2', 'rooms'), /changed during sampling/);
  rejected(inspect(snap({ 'build.after.json': meta(BUILD, '1.4.3') }), '1.4.2', 'rooms'), /changed during sampling/);
  rejected(inspect(snap({ 'build.json': meta('0123456789ABCDEF') }), '1.4.2', 'rooms'), /16 lowercase hex/);
  rejected(inspect(snap({ 'build.json': JSON.stringify({ build: BUILD, version: '1.4.2', extra: 1 }) }), '1.4.2', 'rooms'), /exactly the keys/);
  rejected(inspect(snap({ 'build.json': `{"build":"${BUILD}","build":"${BUILD}","version":"1.4.2"}` }), '1.4.2', 'rooms'), /duplicate/);
  rejected(inspect(snap({ 'build.json': HTML }), '1.4.2', 'rooms'), /HTML/);
  rejected(inspect(snap(), '1.4', 'rooms'), /x\.y\.z/);
  rejected(inspect(snap(), '1.4.2', '../rooms'), /logical name/);
});

test('HTML fallback served in place of an asset is rejected', () => {
  rejected(inspect(snap({ 'assets/index-X-a2Z-90.js': HTML }), '1.4.2', 'rooms'), /identical to index.html/);
  rejected(inspect(snap({ 'assets/rooms-AbCd0123.js': '<!DOCTYPE html><html><body>app</body></html>' }), '1.4.2', 'rooms'), /HTML/);
  rejected(inspect(snap({ 'assets/rooms-AbCd0123.js': ENTRY }), '1.4.2', 'rooms'), /identical to the entry/);
});

test('ambiguous or unsafe entry references are rejected', () => {
  const two = HTML.replace('<link', '<script type="module" src="/assets/other-CCCCCCCC.js"></script><link');
  rejected(inspect(snap({ 'index.html': two }), '1.4.2', 'rooms'), /ambiguous/);
  rejected(inspect(snap({ 'index.html': '<html><script src="/assets/a.js"></script></html>' }), '1.4.2', 'rooms'), /no module script/);
  for (const src of ['/assets/../index-X-a2Z-90.js', '/assets/sub/x.js', 'assets/index-X-a2Z-90.js', 'https://cdn.example/assets/x.js',
    '/assets/index-X-a2Z-90.js?v=1', '/assets/%2e%2e.js', '/assets/..js', '//evil/assets/x.js', '/assets/x.mjs'])
    rejected(inspect(snap({ 'index.html': HTML.replace('/assets/index-X-a2Z-90.js', src) }), '1.4.2', 'rooms'), /safe local/);
  rejected(inspect(snap({ 'index.html': HTML.replace('<head>', '<head><base href="/v2/">') }), '1.4.2', 'rooms'), /base/);
  expect(findEntry('<script type=module src=/assets/a-12345678.js></script><script type="module">import "x"</script>'))
    .toEqual({ src: '/assets/a-12345678.js', file: 'a-12345678.js', inlineModuleScripts: 1 });
});

test('chunk import must be a unique literal ./NAME-HASH.js', () => {
  expect(findChunk('a(()=>import("./rooms-AbCd0123.js"));b(()=>import("./rooms-AbCd0123.js"))', 'rooms')).toEqual({ file: 'rooms-AbCd0123.js', occurrences: 2 });
  const bad: [string, RegExp][] = [
    ['/* import("./rooms-AbCd0123.js") */', /no literal/],
    ['import("./rooms-AbCd0123.js");import("./rooms-D1XqCCn1.js")', /different literal/],
    ['import("./lobby-AAAAAAAA.js")', /no literal dynamic import/],
    ['import("./roomsettings-AAAAAAAA.js")', /no literal dynamic import/],
    ['import(`./rooms-${h}.js`)', /computed/],
    ['import("../rooms-AbCd0123.js")', /non \.\/NAME/],
    ['import("/assets/rooms-AbCd0123.js")', /non \.\/NAME/],
    ['import("./rooms-AbCd0123.js");const legacy="rooms-Old00000.js"', /mentions 2/],
    ['const f="./rooms-AbCd0123.js";import(f)', /no literal/],
  ];
  for (const [js, re] of bad) {
    let result: any = null;
    try { findChunk(js, 'rooms'); } catch (e: any) { result = e.result; }
    rejected(result, re);
  }
});

test('snapshot files must be bounded regular non-symlink files', () => {
  let d = snap({ 'assets/rooms-AbCd0123.js': null });
  symlinkSync(join(d, 'assets/index-X-a2Z-90.js'), join(d, 'assets/rooms-AbCd0123.js'));
  rejected(inspect(d, '1.4.2', 'rooms'), /symlink/);
  d = snap();
  const outside = snap();
  rmSync(join(d, 'assets'), { recursive: true });
  symlinkSync(join(outside, 'assets'), join(d, 'assets'));
  rejected(inspect(d, '1.4.2', 'rooms'), /assets is a symlink/);
  d = snap({ 'build.json': null });
  symlinkSync(join(outside, 'build.json'), join(d, 'build.json'));
  rejected(inspect(d, '1.4.2', 'rooms'), /symlink/);
  d = snap({ 'assets/rooms-AbCd0123.js': null });
  mkdirSync(join(d, 'assets/rooms-AbCd0123.js'));
  rejected(inspect(d, '1.4.2', 'rooms'), /not a regular file/);
  d = snap();
  truncateSync(join(d, 'assets/rooms-AbCd0123.js'), LIMITS.js + 1);
  rejected(inspect(d, '1.4.2', 'rooms'), /exceeds/);
  rejected(inspect(snap({ 'assets/rooms-AbCd0123.js': '' }), '1.4.2', 'rooms'), /empty/);
  rejected(inspect(join(work, 'missing'), '1.4.2', 'rooms'), /not found/);
});

test('PATH launcher works outside the kit with no network and exit codes 0/3/1/2', () => {
  const bin = join(work, 'path bin');
  mkdirSync(bin);
  symlinkSync(join(import.meta.dir, 'bin/kinetic-board-delivery'), join(bin, 'kinetic-board-delivery'));
  symlinkSync(process.execPath, join(bin, 'bun'));
  const run = (...a: string[]) => Bun.spawnSync(['kinetic-board-delivery', ...a], { cwd: work, env: { PATH: `${bin}:/usr/bin:/bin`, HTTP_PROXY: 'http://127.0.0.1:9', HTTPS_PROXY: 'http://127.0.0.1:9' } });
  const ok = run(snap(), '1.4.2', 'rooms');
  expect(ok.exitCode).toBe(0);
  expect(JSON.parse(ok.stdout.toString()).chunk.path).toBe('assets/rooms-AbCd0123.js');
  const staged = run(snap({ 'assets/rooms-AbCd0123.js': null }), '1.4.2', 'rooms');
  expect([staged.exitCode, JSON.parse(staged.stdout.toString()).need]).toEqual([3, 'assets/rooms-AbCd0123.js']);
  expect(run(snap(), '9.9.9', 'rooms').exitCode).toBe(1);
  expect(run(snap(), '1.4.2').exitCode).toBe(2);
  expect(existsSync(marker)).toBe(false);
});

test('stale HTML between identical metadata captures',()=>{
  rejected(inspect(snap({'index.html':HTML+' '}),'1.4.2','rooms'),/fingerprint/);
});

test('plain text error body cannot stand in for a JS asset',()=>{
  for(const path of ['assets/index-X-a2Z-90.js','assets/rooms-AbCd0123.js'])
    rejected(inspect(snap({[path]:'404 Not Found'}),'1.4.2','rooms'),/syntax/);
});
