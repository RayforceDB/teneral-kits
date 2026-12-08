import { crc32 } from 'node:zlib';

export const MAX_PNG = 1_000_000;
const signature = [137, 80, 78, 71, 13, 10, 26, 10];
const depths: Record<number, readonly number[]> = {
  0: [1, 2, 4, 8, 16], 2: [8, 16], 3: [1, 2, 4, 8], 4: [8, 16], 6: [8, 16],
};
function invalid(): never { throw Error('Invalid PNG input'); }

/** Validate the PNG container without inflating or allocating pixel data. */
export function assertPng(bytes: Uint8Array): void {
  if (!(bytes instanceof Uint8Array) || bytes.length > MAX_PNG || !signature.every((v, i) => bytes[i] === v)) invalid();
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let depth = 0, color = 0, palette = false, inData = false, afterData = false, dataSize = 0;
  // Each iteration consumes at least 12 bytes; lengths are checked before reading payloads.
  for (let offset = 8; offset + 12 <= bytes.length;) {
    const size = view.getUint32(offset), start = offset + 8, end = start + size;
    if (end + 4 > bytes.length) invalid();
    const type = String.fromCharCode(...bytes.subarray(offset + 4, start));
    if (!/^[A-Za-z]{2}[A-Z][A-Za-z]$/.test(type) || crc32(bytes.subarray(offset + 4, end)) !== view.getUint32(end)) invalid();
    if (offset === 8 && type !== 'IHDR') invalid();
    if (type !== 'IDAT' && inData) afterData = true;
    switch (type) {
      case 'IHDR': {
        if (offset !== 8 || size !== 13) invalid();
        const width = view.getInt32(start), height = view.getInt32(start + 4);
        depth = bytes[start + 8]; color = bytes[start + 9];
        if (width <= 0 || height <= 0 || !depths[color]?.includes(depth) ||
            bytes[start + 10] !== 0 || bytes[start + 11] !== 0 || bytes[start + 12] > 1) invalid();
        break;
      }
      case 'PLTE':
        if (palette || inData || color === 0 || color === 4 || !size || size % 3 || size > 768 ||
            (color === 3 && size / 3 > 2 ** depth)) invalid();
        palette = true;
        break;
      case 'IDAT':
        if (afterData || (color === 3 && !palette)) invalid();
        inData = true; dataSize += size;
        break;
      case 'IEND':
        if (!dataSize || size !== 0 || end + 4 !== bytes.length) invalid();
        return;
      default:
        if (type[0] === type[0].toUpperCase()) invalid(); // Unknown critical chunk.
    }
    offset = end + 4;
  }
  invalid();
}
