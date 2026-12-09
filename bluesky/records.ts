import { createHash } from 'node:crypto';
import { assertPng, MAX_PNG } from './png';
/** Repo operations for a session already verified by the caller. No discovery or refresh. */
export type RecordsFetch = (url: string, init: RequestInit) => Promise<Response>;
export interface Receipt { uri: string; cid: string }
export interface Profile extends Receipt { value: Record<string, unknown> }
export interface PngBlob { $type: 'blob'; ref: { $link: string }; mimeType: 'image/png'; size: number }
export interface ProfilePatch { displayName?: string; description?: string; avatar?: PngBlob; banner?: PngBlob }
/** Persist the TID and timestamp with the draft before sending it. */
export interface PostImage { blob: PngBlob; alt: string; aspectRatio?: { width: number; height: number } }
export interface PostDraft { rkey: string; createdAt: string; text: string; image?: PostImage; images?: PostImage[] }
export const MAX_IMAGES = 4;
const PROFILE = 'app.bsky.actor.profile', POST = 'app.bsky.feed.post';
const BASE = 'https://bsky.social/xrpc/com.atproto.repo.';
function fail(message: string): never { throw new Error(message); }
function object(v: unknown): v is Record<string, unknown> { return typeof v === 'object' && v !== null && !Array.isArray(v); }
// AT repository records and raw blobs use CIDv1, sha2-256 and unpadded base32.
function cid(v: unknown, raw = false): v is string {
  return typeof v === 'string' && (raw ? /^bafkrei[a-h][a-z2-7]{50}[aeimquy4]$/ : /^bafyrei[a-h][a-z2-7]{50}[aeimquy4]$/).test(v);
}
function png(v: unknown): PngBlob {
  if (!object(v) || v.$type !== 'blob' || v.mimeType !== 'image/png' || !object(v.ref) || !cid(v.ref.$link, true) || typeof v.size !== 'number' || !Number.isInteger(v.size) || v.size <= 0 || v.size > MAX_PNG) fail('Invalid PNG blob');
  return { $type: 'blob', mimeType: 'image/png', ref: { $link: v.ref.$link }, size: v.size };
}
function text(v: string, max: number, bytes: number): string {
  if (typeof v !== 'string' || !v.isWellFormed() || new TextEncoder().encode(v).length > bytes || [...new Intl.Segmenter(undefined, { granularity: 'grapheme' }).segment(v)].length > max) fail('Invalid text length');
  return v;
}
/** Clickable links: Bluesky shows a URL as plain text unless the record carries a link facet with UTF-8 byte offsets. */
export function linkFacets(value: string): Record<string, unknown>[] {
  const enc = new TextEncoder(), out: Record<string, unknown>[] = [];
  for (const m of value.matchAll(/https?:\/\/[^\s<>"]+/g)) {
    const url = m[0].replace(/[.,;:!?)\]}'’”]+$/, '');
    if (!url) continue;
    const byteStart = enc.encode(value.slice(0, m.index)).length;
    out.push({ index: { byteStart, byteEnd: byteStart + enc.encode(url).length }, features: [{ $type: 'app.bsky.richtext.facet#link', uri: url }] });
  }
  return out;
}
function same(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) && Array.isArray(b)) return a.length === b.length && a.every((v, i) => same(v, b[i]));
  return object(a) && object(b) && Object.keys(a).length === Object.keys(b).length && Object.keys(a).every(k => Object.hasOwn(b, k) && same(a[k], b[k]));
}
export function createRecords(session: { did: string; accessToken: string }, pinnedDid: string, fetcher: RecordsFetch) {
  const { did, accessToken } = session;
  if (did !== pinnedDid || !/^did:plc:[a-z2-7]{24}$/.test(did) || typeof accessToken !== 'string' || !/^[\x21-\x7e]+$/.test(accessToken)) fail('Invalid hosted session');
  async function rpc(route: string, init: RequestInit, query = '') {
    try {
      const response = await fetcher(BASE + route + query, { ...init, headers: { ...init.headers, Authorization: `Bearer ${accessToken}` }, redirect: 'error', signal: AbortSignal.timeout(15_000) });
      const data: unknown = await response.json().catch(() => null);
      return { status: response.status, ok: response.ok, data };
    } catch { return fail('Bluesky request did not complete'); }
  }
  function receipt(data: unknown, collection: string, key: string): Receipt {
    if (!object(data) || data.uri !== `at://${did}/${collection}/${key}` || !cid(data.cid)) fail('Invalid record receipt');
    return { uri: data.uri, cid: data.cid };
  }
  async function get(collection: string, key: string): Promise<Profile | null> {
    const { status, ok, data } = await rpc('getRecord', { method: 'GET' }, '?' + new URLSearchParams({ repo: did, collection, rkey: key }));
    if ((status === 400 || status === 404) && object(data) && data.error === 'RecordNotFound') return null;
    if (!ok || !object(data) || !object(data.value) || data.value.$type !== collection) fail('Unable to read record');
    return { ...receipt(data, collection, key), value: data.value };
  }
  function write(route: 'createRecord' | 'putRecord' | 'deleteRecord', fields: Record<string, unknown>) {
    return rpc(route, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ repo: did, ...fields }) });
  }
  const readProfile = () => get(PROFILE, 'self');
  async function updateProfile(patch: ProfilePatch): Promise<Receipt> {
    const fields: Record<string, unknown> = {};
    if (patch.displayName !== undefined) fields.displayName = text(patch.displayName, 64, 640);
    if (patch.description !== undefined) fields.description = text(patch.description, 256, 2560);
    for (const k of ['avatar', 'banner'] as const) if (patch[k] !== undefined) fields[k] = png(patch[k]);
    if (!Object.keys(fields).length) fail('Empty profile patch');
    const old = await readProfile();
    const body = { collection: PROFILE, rkey: 'self', record: { ...old?.value, $type: PROFILE, ...fields } };
    // createRecord cannot overwrite a concurrent first profile. Never retry a failed CAS.
    const r = old ? await write('putRecord', { ...body, swapRecord: old.cid }) : await write('createRecord', body);
    if (!r.ok) fail('Profile update not confirmed');
    return receipt(r.data, PROFILE, 'self');
  }
  function rawCid(data: Uint8Array) {
    const digest = createHash('sha256').update(data).digest();
    const alphabet = 'abcdefghijklmnopqrstuvwxyz234567';
    let out = 'b', bits = 0, acc = 0;
    for (const byte of [1, 0x55, 0x12, 32, ...digest]) {
      acc = (acc << 8) | byte; bits += 8;
      while (bits >= 5) { bits -= 5; out += alphabet[(acc >>> bits) & 31]; }
    }
    return out + (bits ? alphabet[(acc << (5 - bits)) & 31] : '');
  }
  async function uploadPng(bytes: Uint8Array): Promise<PngBlob> {
    assertPng(bytes);
    const size = bytes.length, expected = rawCid(bytes);
    const r = await rpc('uploadBlob', { method: 'POST', headers: { 'Content-Type': 'image/png' }, body: new Uint8Array(bytes) });
    if (!r.ok || !object(r.data)) fail('Upload not confirmed');
    const blob = png(r.data.blob);
    if (blob.size !== size) fail('Incorrect blob size');
    if (blob.ref.$link !== expected) fail('Incorrect blob CID');
    return blob;
  }
  async function createPost(draft: PostDraft): Promise<Receipt> {
    const { rkey, createdAt } = draft;
    const images = draft.images ?? (draft.image ? [draft.image] : []);
    if (images.length > MAX_IMAGES) fail('At most ' + MAX_IMAGES + ' images');
    if (!/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(rkey) || typeof createdAt !== 'string' || !Number.isFinite(Date.parse(createdAt)) || new Date(createdAt).toISOString() !== createdAt) fail('Invalid post draft');
    const record = { $type: POST, createdAt, text: text(draft.text, 300, 3000), ...(linkFacets(draft.text).length ? { facets: linkFacets(draft.text) } : {}), ...(images.length ? { embed: { $type: 'app.bsky.embed.images', images: images.map(i => ({ image: png(i.blob), alt: text(i.alt, 2000, 20000), ...(i.aspectRatio ? { aspectRatio: i.aspectRatio } : {}) })) } } : {}) };
    if (images.length ? images.some(i => !i.alt.trim()) : !record.text.trim()) fail('Missing post text or image description');
    try {
      const r = await write('createRecord', { collection: POST, rkey, record });
      if (r.ok) return receipt(r.data, POST, rkey);
    } catch { /* Lost or malformed receipt: verify instead of writing again. */ }
    const found = await get(POST, rkey);
    if (!found || !same(record, found.value)) fail('Post not confirmed at draft key');
    return { uri: found.uri, cid: found.cid };
  }
  /** Delete one of this account's posts. The CID read just now is the swap guard; success is confirmed by the record being gone. */
  async function deletePost(rkey: string): Promise<{ uri: string; deleted: true }> {
    if (!/^[234567abcdefghij][234567abcdefghijklmnopqrstuvwxyz]{12}$/.test(rkey)) fail('Invalid post key');
    const found = await get(POST, rkey);
    if (!found) fail('Post not found');
    const r = await write('deleteRecord', { collection: POST, rkey, swapRecord: found.cid });
    if (!r.ok) fail('Delete not confirmed');
    if (await get(POST, rkey)) fail('Post still present after delete');
    return { uri: found.uri, deleted: true };
  }
  return { readProfile, updateProfile, uploadPng, createPost, deletePost };
}
