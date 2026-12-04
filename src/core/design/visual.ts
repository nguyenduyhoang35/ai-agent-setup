import { inflateSync } from 'node:zlib';

/** RGBA pixels of a decoded PNG. */
export interface Image {
  width: number;
  height: number;
  data: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
/** Channels per colour type: greyscale, RGB, greyscale + alpha, RGBA (palette PNGs are not supported). */
const CHANNELS: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

function paeth(left: number, up: number, upLeft: number): number {
  const p = left + up - upLeft;
  const [pa, pb, pc] = [Math.abs(p - left), Math.abs(p - up), Math.abs(p - upLeft)];
  return pa <= pb && pa <= pc ? left : pb <= pc ? up : upLeft;
}

/**
 * Decodes an 8-bit, non-interlaced PNG (what Chrome writes for screenshots) to RGBA. Returns null for
 * anything else, so a caller reports "cannot compare" instead of guessing.
 */
export function decodePng(bytes: Buffer): Image | null {
  if (bytes.length < 33 || !bytes.subarray(0, 8).equals(SIGNATURE)) return null;
  let offset = 8;
  let width = 0;
  let height = 0;
  let channels = 0;
  const idat: Buffer[] = [];
  while (offset + 8 <= bytes.length) {
    const length = bytes.readUInt32BE(offset);
    const type = bytes.toString('latin1', offset + 4, offset + 8);
    const body = bytes.subarray(offset + 8, offset + 8 + length);
    if (type === 'IHDR') {
      width = body.readUInt32BE(0);
      height = body.readUInt32BE(4);
      const [depth, colorType, , , interlace] = [body[8]!, body[9]!, body[10]!, body[11]!, body[12]!];
      channels = CHANNELS[colorType] ?? 0;
      if (depth !== 8 || interlace !== 0 || !channels) return null;
    } else if (type === 'IDAT') idat.push(body);
    else if (type === 'IEND') break;
    offset += 12 + length;
  }
  if (!width || !height || !idat.length) return null;
  let raw: Buffer;
  try {
    raw = inflateSync(Buffer.concat(idat));
  } catch {
    return null;
  }
  const stride = width * channels;
  if (raw.length < height * (stride + 1)) return null;
  const pixels = new Uint8Array(height * stride);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)]!;
    const source = y * (stride + 1) + 1;
    for (let x = 0; x < stride; x++) {
      const value = raw[source + x]!;
      const left = x >= channels ? pixels[y * stride + x - channels]! : 0;
      const up = y > 0 ? pixels[(y - 1) * stride + x]! : 0;
      const upLeft = y > 0 && x >= channels ? pixels[(y - 1) * stride + x - channels]! : 0;
      const predicted = filter === 0 ? 0 : filter === 1 ? left : filter === 2 ? up : filter === 3 ? (left + up) >> 1 : filter === 4 ? paeth(left, up, upLeft) : -1;
      if (predicted < 0) return null;
      pixels[y * stride + x] = (value + predicted) & 0xff;
    }
  }
  const data = new Uint8Array(width * height * 4);
  for (let index = 0; index < width * height; index++) {
    const at = index * channels;
    const grey = channels <= 2;
    data[index * 4] = pixels[at]!;
    data[index * 4 + 1] = grey ? pixels[at]! : pixels[at + 1]!;
    data[index * 4 + 2] = grey ? pixels[at]! : pixels[at + 2]!;
    data[index * 4 + 3] = channels === 4 ? pixels[at + 3]! : channels === 2 ? pixels[at + 1]! : 255;
  }
  return { width, height, data };
}

export interface ImageDiff {
  sameSize: boolean;
  /** Pixels whose largest channel difference exceeds the tolerance. */
  changed: number;
  total: number;
  /** changed / total, rounded up to 4 decimals so a single pixel never reads as 0. */
  ratio: number;
  /** Bounding box of the changed pixels, or null. */
  box: { x: number; y: number; width: number; height: number } | null;
}

/** Pixel comparison with a per-channel tolerance (anti-aliasing noise is a few levels). */
export function diffImages(before: Image, after: Image, tolerance = 16): ImageDiff {
  if (before.width !== after.width || before.height !== after.height) return { sameSize: false, changed: 0, total: 0, ratio: 1, box: null };
  let changed = 0;
  let [minX, minY, maxX, maxY] = [Infinity, Infinity, -1, -1];
  for (let y = 0; y < before.height; y++) {
    for (let x = 0; x < before.width; x++) {
      const at = (y * before.width + x) * 4;
      let largest = 0;
      for (let channel = 0; channel < 4; channel++) largest = Math.max(largest, Math.abs(before.data[at + channel]! - after.data[at + channel]!));
      if (largest <= tolerance) continue;
      changed++;
      [minX, minY, maxX, maxY] = [Math.min(minX, x), Math.min(minY, y), Math.max(maxX, x), Math.max(maxY, y)];
    }
  }
  const total = before.width * before.height;
  return { sameSize: true, changed, total, ratio: Math.ceil((changed / total) * 10000) / 10000, box: changed ? { x: minX, y: minY, width: maxX - minX + 1, height: maxY - minY + 1 } : null };
}
