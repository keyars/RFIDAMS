import { describe, expect, it } from 'vitest';
import { inflateSync } from 'node:zlib';
import { drawStrokes, encodePng, hasInk, signatureBase64, toBase64, SIGNATURE_H, SIGNATURE_W } from '../src/ops/signature';

describe('signature png', () => {
  it('makes a real PNG that standard tools can read back', () => {
    const b64 = signatureBase64([[{ x: 10, y: 10 }, { x: 150, y: 60 }, { x: 290, y: 20 }]], 300, 120);
    const png = Buffer.from(b64, 'base64');
    expect([...png.subarray(0, 8)]).toEqual([137, 80, 78, 71, 13, 10, 26, 10]);
    expect(png.readUInt32BE(16)).toBe(SIGNATURE_W); expect(png.readUInt32BE(20)).toBe(SIGNATURE_H);
    // find IDAT and inflate it
    let o = 8, idat: Buffer | null = null;
    while (o < png.length) { const len = png.readUInt32BE(o); const type = png.toString('ascii', o + 4, o + 8); if (type === 'IDAT') idat = png.subarray(o + 8, o + 8 + len); o += 12 + len; }
    const raw = inflateSync(idat!);
    expect(raw.length).toBe((SIGNATURE_W + 1) * SIGNATURE_H);
    expect(raw.some((v, i) => i % (SIGNATURE_W + 1) !== 0 && v === 0)).toBe(true);
    expect(png.length).toBeLessThan(100_000);
  });
  it('encodes base64 like node does, for every padding length', () => {
    for (const n of [0, 1, 2, 3, 4, 5, 100]) { const b = new Uint8Array(n).map((_, i) => (i * 37) % 256); expect(toBase64(b)).toBe(Buffer.from(b).toString('base64')); }
  });
  it('scales the pad to the picture and keeps strokes inside it', () => {
    const px = drawStrokes([[{ x: 0, y: 0 }, { x: 600, y: 240 }]], 600, 240, 300, 120);
    expect(px[0]).toBe(0); expect(px[px.length - 1]).toBe(0);
    expect(drawStrokes([[{ x: -50, y: 500 }]], 300, 120, 300, 120).every((v) => v === 255 || v === 0)).toBe(true);
    expect(encodePng(new Uint8Array(4).fill(255), 2, 2).length).toBeGreaterThan(50);
  });
  it('counts a stray tap as no signature', () => {
    expect(hasInk([])).toBe(false);
    expect(hasInk([[{ x: 1, y: 1 }]])).toBe(false);
    expect(hasInk([[{ x: 1, y: 1 }, { x: 2, y: 2 }, { x: 3, y: 3 }], [{ x: 5, y: 5 }, { x: 6, y: 6 }, { x: 7, y: 7 }]])).toBe(true);
  });
});
