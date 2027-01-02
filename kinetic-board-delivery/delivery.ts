// kinetic-board-delivery: static, offline identification of the served Kinetic board entry and one lazy chunk
// from a local snapshot directory. It only reads bytes: no network, no module loading, no execution of any
// snapshot file. It reports safe metadata and SHA-256 digests; it never claims the behavior was verified.
//
// Snapshot layout (DIR):
//   build.json         {"build":"<16 lowercase hex>","version":"x.y.z"}  captured first
//   index.html         the served HTML
//   assets/<file>.js   the entry named by index.html and the lazy chunk named by the entry
//   build.after.json   build metadata captured again AFTER the HTML and assets; must match build.json
//
// Exit: 0 identified, 3 staged (a local file is needed; output names the safe path), 1 rejected, 2 usage.
import { closeSync, constants, fstatSync, lstatSync, openSync, readSync, realpathSync } from 'node:fs';
import { createHash } from 'node:crypto';
import { join } from 'node:path';

export const LIMITS = { json: 64 * 1024, html: 1024 * 1024, js: 16 * 1024 * 1024 };
const NOTE = 'Static identification from local snapshot bytes only. No network, no script executed; behavior NOT verified.';

export type Result =
  | { status: 'identified'; [k: string]: unknown }
  | { status: 'staged'; need: string; reason: string; [k: string]: unknown }
  | { status: 'rejected'; reason: string; [k: string]: unknown };

class Stop extends Error { constructor(public result: Result) { super(result.status); } }
const reject = (reason: string, extra: object = {}): never => { throw new Stop({ status: 'rejected', reason, ...extra, note: NOTE }); };
const stage = (need: string, reason: string, extra: object = {}): never => { throw new Stop({ status: 'staged', need, reason, ...extra, note: NOTE }); };

const VERSION = /^(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})\.(0|[1-9]\d{0,8})$/;
const BUILD = /^[0-9a-f]{16}$/;
const CHUNK = /^[A-Za-z0-9_]{1,48}(?:-[A-Za-z0-9_]{1,48}){0,4}$/;
const ASSET_NAME = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,127}(?:\.[A-Za-z0-9_-]{1,32}){0,3}\.js$/;

const sha256 = (b: Uint8Array) => createHash('sha256').update(b).digest('hex');
const utf8 = (b: Uint8Array, what: string) => { try { return new TextDecoder('utf-8', { fatal: true }).decode(b); } catch { return reject(`${what} is not valid UTF-8`); } };

type Snap = { bytes: Uint8Array; sha256: string; size: number };

// Read one snapshot file: every component under DIR must be a real directory/regular file, never a symlink.
// Opened with O_NOFOLLOW, checked by fstat against the lstat identity, bounded, and re-checked after reading.
function readSnap(root: string, rel: string, limit: number, needReason: string): Snap {
  const parts = rel.split('/');
  let p = root;
  for (let i = 0; i < parts.length; i++) {
    p = join(p, parts[i]);
    let st;
    try { st = lstatSync(p); } catch (e: any) {
      if (e?.code === 'ENOENT') return stage(rel, needReason);
      return reject(`cannot stat ${parts.slice(0, i + 1).join('/')}`);
    }
    const shown = parts.slice(0, i + 1).join('/');
    if (st.isSymbolicLink()) return reject(`${shown} is a symlink`);
    if (i < parts.length - 1 ? !st.isDirectory() : !st.isFile()) return reject(`${shown} is not a ${i < parts.length - 1 ? 'directory' : 'regular file'}`);
  }
  const before = lstatSync(p);
  let fd: number;
  try { fd = openSync(p, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK); } catch { return reject(`cannot open ${rel} without following links`); }
  try {
    const st = fstatSync(fd);
    if (!st.isFile() || st.ino !== before.ino || st.dev !== before.dev) return reject(`${rel} changed identity while opening`);
    if (st.size > limit) return reject(`${rel} exceeds ${limit} bytes`);
    if (st.size === 0) return reject(`${rel} is empty`);
    const buf = new Uint8Array(st.size + 1);
    let n = 0;
    for (;;) { const r = readSync(fd, buf, n, buf.length - n, null); if (r === 0) break; n += r; if (n > st.size) return reject(`${rel} grew while reading`); }
    const after = fstatSync(fd);
    if (n !== st.size || after.size !== st.size || after.mtimeMs !== st.mtimeMs) return reject(`${rel} changed while reading`);
    const bytes = buf.subarray(0, n);
    return { bytes, sha256: sha256(bytes), size: n };
  } finally { closeSync(fd); }
}

const looksHtml = (text: string) => /^﻿?\s*</.test(text) || /<!doctype\s+html|<html[\s>]|<head[\s>]|<body[\s>]/i.test(text.slice(0, 4096));

function parseBuild(s: Snap, rel: string) {
  const text = utf8(s.bytes, rel);
  if (looksHtml(text)) reject(`${rel} is HTML (fallback page), not build metadata`);
  if (text.includes('\\')) reject('escaped keys or values not supported in build metadata');
  let j: any;
  try { j = JSON.parse(text); } catch { return reject(`${rel} is not JSON`); }
  if (!j || typeof j !== 'object' || Array.isArray(j)) reject(`${rel} is not a JSON object`);
  const keys = Object.keys(j).sort().join(',');
  if (keys !== 'build,version') reject(`${rel} must have exactly the keys build and version`);
  if ((text.match(/"build"\s*:/g) || []).length !== 1 || (text.match(/"version"\s*:/g) || []).length !== 1) reject(`${rel} has duplicate keys`);
  if (typeof j.build !== 'string' || !BUILD.test(j.build)) reject(`${rel} build is not 16 lowercase hex`);
  if (typeof j.version !== 'string' || !VERSION.test(j.version)) reject(`${rel} version is not x.y.z`);
  return { build: j.build as string, version: j.version as string };
}

function attrs(s: string) {
  const out: [string, string | null][] = [];
  const re = /([^\s"'<>\/=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+)))?/g;
  for (const m of s.matchAll(re)) out.push([m[1].toLowerCase(), m[2] ?? m[3] ?? m[4] ?? null]);
  return out;
}

// The unique <script type="module" src="/assets/NAME.js"> in the HTML (comments stripped).
export function findEntry(html: string) {
  const body = html.replace(/<!--[\s\S]*?(?:-->|$)/g, '');
  if (/<base[\s>\/]/i.test(body)) reject('index.html has a <base> element; asset resolution is ambiguous');
  const srcs: string[] = [];
  let inline = 0;
  for (const m of body.matchAll(/<script\b([^>]*)>/gi)) {
    const a = attrs(m[1]);
    const type = a.filter(([k]) => k === 'type');
    const src = a.filter(([k]) => k === 'src');
    if (type.length > 1 || src.length > 1) reject('index.html has a script with repeated type or src attributes');
    const isModule = type.length === 1 && (type[0][1] ?? '').trim().toLowerCase() === 'module';
    if (!isModule) continue;
    if (src.length === 0) { inline++; continue; }
    srcs.push(src[0][1] ?? '');
  }
  if (srcs.length === 0) reject('index.html has no module script with src');
  if (srcs.length > 1) reject(`index.html has ${srcs.length} module scripts with src; entry is ambiguous`);
  const src = srcs[0];
  const m = /^\/assets\/([^/]+)$/.exec(src);
  if (!m || !ASSET_NAME.test(m[1]) || m[1].includes('..')) reject('module entry src is not a safe local /assets/NAME.js path');
  return { src, file: m![1], inlineModuleScripts: inline };
}

// The unique literal dynamic import("./CHUNK-HASH.js") in the entry source. Every mention of CHUNK-HASH.js must agree.
export function findChunk(js: string, chunk: string) {
  const named = new RegExp(`^${chunk}-[A-Za-z0-9_-]{8}\\.js$`);
  const specs = new Map<string, number>();
  for (const {kind,path:spec} of new Bun.Transpiler({loader:'js'}).scanImports(js)) {
    if (kind !== 'dynamic-import') continue;
    const base = spec.startsWith('./') ? spec.slice(2) : null;
    if (base !== null && named.test(base)) specs.set(base, (specs.get(base) ?? 0) + 1);
    else if (new RegExp(`(^|[/.])${chunk}-[A-Za-z0-9_-]{8}\\.js$`).test(spec)) reject(`entry imports ${chunk} through a non ./NAME.js specifier; unsafe or ambiguous`);
  }
  for (const m of js.matchAll(/\bimport\s*\(\s*`([^`]*)`/g)) {
    if (m[1].includes('${') && m[1].includes(chunk)) reject(`entry has a computed template import mentioning ${chunk}; ambiguous`);
  }
  if (specs.size === 0) reject(`entry has no literal dynamic import of ./${chunk}-HASH.js`);
  if (specs.size > 1) reject(`entry has ${specs.size} different literal dynamic imports for ${chunk}; ambiguous`);
  const [file, occurrences] = [...specs][0];
  const mentions = new Set([...js.matchAll(new RegExp(`(?<![A-Za-z0-9_-])${chunk}-[A-Za-z0-9_-]{8}\\.js`, 'g'))].map(x => x[0]));
  if (mentions.size !== 1) reject(`entry mentions ${mentions.size} different ${chunk}-HASH.js files; ambiguous`);
  if (!ASSET_NAME.test(file)) reject('chunk path is not a safe asset name');
  return { file, occurrences };
}

function jsAsset(s: Snap, rel: string, html: Snap) {
  if (s.sha256 === html.sha256) reject(`${rel} is byte-identical to index.html (HTML fallback)`);
  const text = utf8(s.bytes, rel);
  if (looksHtml(text)) reject(`${rel} is HTML (fallback page), not JavaScript`);
  try { new Bun.Transpiler({loader:"js"}).scan(text); }
  catch { return reject(`${rel} failed JavaScript syntax scan`); }
  return text;
}

export function inspect(dirArg: string, version: string, chunk: string): Result {
  try {
    if (!VERSION.test(version ?? '')) reject('requested version must be x.y.z');
    if (!CHUNK.test(chunk ?? '')) reject('chunk must be a logical name like rooms');
    let root: string;
    try { root = realpathSync(dirArg); } catch { return reject('snapshot directory not found'); }
    if (!lstatSync(root).isDirectory()) reject('snapshot path is not a directory');

    const b1 = readSnap(root, 'build.json', LIMITS.json, 'capture build.json first');
    const meta = parseBuild(b1, 'build.json');
    const base = { requested: { version, chunk }, build: meta.build, version: meta.version };
    if (meta.version !== version) reject('build.json version differs from the requested version', { build: meta.build, version: meta.version, requested: { version, chunk } });

    const html = readSnap(root, 'index.html', LIMITS.html, 'capture the served index.html');
    const htmlText = utf8(html.bytes, 'index.html');
    const e = findEntry(htmlText);
    const marker = '  <meta name="kinetic-build" content="' + meta.build + '" />\n  ';
    if (htmlText.split('name="kinetic-build"').length !== 2 || !htmlText.includes(marker + '</head>') ||
        sha256(new TextEncoder().encode(htmlText.replace(marker,''))).slice(0,16) !== meta.build)
      reject('index.html does not match the Kinetic build fingerprint');
    const entryRel = `assets/${e.file}`;
    const htmlInfo = { path: 'index.html', bytes: html.size, sha256: html.sha256, inlineModuleScripts: e.inlineModuleScripts };
    const entryRef = { src: e.src, path: entryRel };
    const entry = readSnap(root, entryRel, LIMITS.js, `capture the module entry ${e.src} named by index.html`);
    const c = findChunk(jsAsset(entry, entryRel, html), chunk);
    const chunkRel = `assets/${c.file}`;
    if (chunkRel === entryRel) reject('chunk resolves to the entry file itself');
    const entryInfo = { ...entryRef, bytes: entry.size, sha256: entry.sha256 };
    const chunkRef = { name: chunk, specifier: `./${c.file}`, src: `/assets/${c.file}`, path: chunkRel, literalImports: c.occurrences };
    const sofar = { ...base, html: htmlInfo, entry: entryInfo, chunk: chunkRef };
    let lazy: Snap;
    try { lazy = readSnap(root, chunkRel, LIMITS.js, `capture the lazy chunk /assets/${c.file} imported by the entry`); }
    catch (x) { if (x instanceof Stop && x.result.status === 'staged') stage(chunkRel, x.result.reason, sofar); throw x; }
    jsAsset(lazy, chunkRel, html);
    if (lazy.sha256 === entry.sha256) reject('chunk is byte-identical to the entry');

    let b2: Snap;
    try { b2 = readSnap(root, 'build.after.json', LIMITS.json, 'capture build.json again after the HTML and assets, saved as build.after.json'); }
    catch (x) { if (x instanceof Stop && x.result.status === 'staged') stage('build.after.json', x.result.reason, sofar); throw x; }
    const meta2 = parseBuild(b2, 'build.after.json');
    if (meta2.build !== meta.build || meta2.version !== meta.version) reject('build.after.json differs from build.json; the deployment changed during sampling', base);
    const recheck = readSnap(root, 'build.json', LIMITS.json, 'build.json disappeared during inspection');
    if (recheck.sha256 !== b1.sha256) reject('build.json changed during inspection', base);

    return {
      status: 'identified', ...base,
      metadata: { before: { path: 'build.json', sha256: b1.sha256 }, after: { path: 'build.after.json', sha256: b2.sha256 }, match: true },
      html: htmlInfo, entry: entryInfo,
      chunk: { ...chunkRef, bytes: lazy.size, sha256: lazy.sha256 },
      note: NOTE,
    };
  } catch (x) {
    if (x instanceof Stop) return x.result;
    return { status: 'rejected', reason: 'unexpected error while reading the snapshot', note: NOTE };
  }
}

export const exitCode = (r: Result) => (r.status === 'identified' ? 0 : r.status === 'staged' ? 3 : 1);

if (import.meta.main) {
  const args = process.argv.slice(2);
  if (args.length !== 3 || args.some(a => a.startsWith('-'))) {
    console.error('usage: kinetic-board-delivery SNAPSHOT_DIR VERSION CHUNK   e.g. kinetic-board-delivery ./snap 1.4.2 rooms');
    process.exit(2);
  }
  const r = inspect(args[0], args[1], args[2]);
  console.log(JSON.stringify(r));
  process.exit(exitCode(r));
}
