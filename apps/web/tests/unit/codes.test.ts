import { test, expect } from 'vitest';
import jsQR from 'jsqr';
import { qrSvg, code128 } from '../../src/lib/codes';
test('qr round trip', () => {
  for (const v of ['LOC:HQ-F1-R2', 'AST-000123', 'PB-0001|x y']) {
    const { path, size } = qrSvg(v); const S = 6, M = 4, N = (size + 2 * M) * S;
    const px = new Uint8ClampedArray(N * N * 4).fill(255);
    for (const m of path.matchAll(/M(\d+) (\d+)h(\d+)v1/g)) {
      const [x, y, w] = [+m[1], +m[2], +m[3]];
      for (let yy = 0; yy < S; yy++) for (let xx = 0; xx < w * S; xx++) { const i = (((y + M) * S + yy) * N + (x + M) * S + xx) * 4; px[i] = px[i + 1] = px[i + 2] = 0; }
    }
    expect(jsQR(px, N, N)?.data).toBe(v);
  }
  const c = code128('AST-000123'); expect(c.bars.length).toBeGreaterThan(20); expect(c.width % 11).toBe(2);
});
