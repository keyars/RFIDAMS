/** A signature drawn with a finger, turned into a small PNG (black on white) with no native module. */
export type Point = { x: number; y: number };
export type Stroke = Point[];

const crcTable = (() => { const t: number[] = []; for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
const crc32 = (b: Uint8Array) => { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = crcTable[(c ^ b[i]!) & 0xff]! ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; };
const adler32 = (b: Uint8Array) => { let a = 1, s = 0; for (let i = 0; i < b.length; i++) { a = (a + b[i]!) % 65521; s = (s + a) % 65521; } return ((s << 16) | a) >>> 0; };
const be32 = (n: number) => [(n >>> 24) & 255, (n >>> 16) & 255, (n >>> 8) & 255, n & 255];

function chunk(type: string, data: Uint8Array): Uint8Array {
  const t = [...type].map((c) => c.charCodeAt(0));
  const body = new Uint8Array(4 + data.length); body.set(t, 0); body.set(data, 4);
  const out = new Uint8Array(12 + data.length);
  out.set(be32(data.length), 0); out.set(body, 4); out.set(be32(crc32(body)), 8 + data.length);
  return out;
}

/** Stroke width is in output pixels. Strokes are in the pad's own coordinates and scaled to (width x height). */
export function drawStrokes(strokes: Stroke[], padW: number, padH: number, width: number, height: number, brush = 2): Uint8Array {
  const px = new Uint8Array(width * height).fill(255);
  const sx = width / Math.max(1, padW), sy = height / Math.max(1, padH);
  const dot = (x: number, y: number) => {
    for (let dy = -brush; dy <= brush; dy++) for (let dx = -brush; dx <= brush; dx++) {
      if (dx * dx + dy * dy > brush * brush) continue;
      const X = Math.round(x + dx), Y = Math.round(y + dy);
      if (X >= 0 && X < width && Y >= 0 && Y < height) px[Y * width + X] = 0;
    }
  };
  for (const s of strokes) {
    if (s.length === 1) dot(s[0]!.x * sx, s[0]!.y * sy);
    for (let i = 1; i < s.length; i++) {
      const a = s[i - 1]!, b = s[i]!;
      const steps = Math.max(1, Math.ceil(Math.hypot((b.x - a.x) * sx, (b.y - a.y) * sy)));
      for (let k = 0; k <= steps; k++) dot((a.x + ((b.x - a.x) * k) / steps) * sx, (a.y + ((b.y - a.y) * k) / steps) * sy);
    }
  }
  return px;
}

/** 8-bit grey PNG, stored (not compressed) so it needs no library. About 36 KB for 300 x 120. */
export function encodePng(gray: Uint8Array, width: number, height: number): Uint8Array {
  const raw = new Uint8Array((width + 1) * height);
  for (let y = 0; y < height; y++) { raw[y * (width + 1)] = 0; raw.set(gray.subarray(y * width, (y + 1) * width), y * (width + 1) + 1); }
  const blocks: number[] = [0x78, 0x01];
  for (let i = 0; i < raw.length; i += 65535) {
    const len = Math.min(65535, raw.length - i);
    blocks.push(i + len >= raw.length ? 1 : 0, len & 255, len >>> 8, ~len & 255, (~len >>> 8) & 255);
    for (let k = 0; k < len; k++) blocks.push(raw[i + k]!);
  }
  blocks.push(...be32(adler32(raw)));
  const sig = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const ihdr = chunk('IHDR', new Uint8Array([...be32(width), ...be32(height), 8, 0, 0, 0, 0]));
  const idat = chunk('IDAT', new Uint8Array(blocks));
  const iend = chunk('IEND', new Uint8Array(0));
  const out = new Uint8Array(sig.length + ihdr.length + idat.length + iend.length);
  let o = 0; for (const part of [sig, ihdr, idat, iend]) { out.set(part, o); o += part.length; }
  return out;
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
export function toBase64(b: Uint8Array): string {
  let s = '';
  for (let i = 0; i < b.length; i += 3) {
    const n = (b[i]! << 16) | ((b[i + 1] ?? 0) << 8) | (b[i + 2] ?? 0);
    s += B64[(n >>> 18) & 63]! + B64[(n >>> 12) & 63]! + (i + 1 < b.length ? B64[(n >>> 6) & 63]! : '=') + (i + 2 < b.length ? B64[n & 63]! : '=');
  }
  return s;
}

export const SIGNATURE_W = 300;
export const SIGNATURE_H = 120;
/** True when there is enough ink to count as a signature (a stray tap is not one). */
export const hasInk = (strokes: Stroke[]) => strokes.reduce((n, s) => n + s.length, 0) >= 6;
export function signatureBase64(strokes: Stroke[], padW: number, padH: number): string {
  return toBase64(encodePng(drawStrokes(strokes, padW, padH, SIGNATURE_W, SIGNATURE_H), SIGNATURE_W, SIGNATURE_H));
}
