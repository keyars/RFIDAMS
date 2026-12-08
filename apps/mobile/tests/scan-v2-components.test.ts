import { describe, expect, it } from 'vitest';
import { formatElapsed, formatEpcGrouped, formatEpcShort, signalBars } from '../src/components/scan-v2/tokens';

describe('Scan v2 shared component helpers (S3)', () => {
  it('formats short and grouped EPCs cleanly', () => {
    expect(formatEpcShort('e2806894000040123f21')).toBe('...123F21');
    expect(formatEpcShort('123456')).toBe('123456');
    expect(formatEpcGrouped('e2806894000040123f21')).toBe('E280 6894 0000 4012 3F21');
  });

  it('maps RSSI dBm to 0..4 signal bars', () => {
    expect(signalBars(null)).toBe(0);
    expect(signalBars(-42)).toBe(4);
    expect(signalBars(-55)).toBe(3);
    expect(signalBars(-64)).toBe(2);
    expect(signalBars(-75)).toBe(1);
  });

  it('formats elapsed seconds as M:SS', () => {
    expect(formatElapsed(0)).toBe('0:00');
    expect(formatElapsed(65)).toBe('1:05');
    expect(formatElapsed(128)).toBe('2:08');
  });
});
