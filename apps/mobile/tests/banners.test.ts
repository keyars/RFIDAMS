import { describe, expect, it } from 'vitest';
import { barState, pickBanner } from '../src/shell/banners';
import type { ReaderStatus } from '../src/reader/types';

const ok: ReaderStatus = { connected: true, rfidReady: true, batteryPct: 76, charging: false };
const none = { online: true, syncFailed: null, offlineLimit: null, update: null };

describe('banner priority (G-03)', () => {
  it('shows nothing when everything is fine', () => expect(pickBanner(none, ok, true)).toBeNull());
  it('orders update > scanner > sync > offline limit > offline > battery', () => {
    const all = { online: false, syncFailed: { lastTry: '10:31' }, offlineLimit: { hoursLeft: 6, syncBefore: '16:40' }, update: { versionName: '2.5.0' } };
    const low = { ...ok, batteryPct: 10 };
    const order: string[] = [];
    let s: any = { ...all }; let r: ReaderStatus = { ...low, connected: false };
    for (let i = 0; i < 6; i++) {
      const b = pickBanner(s, r, true);
      if (!b) break;
      order.push(b.key);
      if (b.key === 'update') s = { ...s, update: null };
      else if (b.key === 'scanner') r = low;
      else if (b.key === 'sync') s = { ...s, syncFailed: null };
      else if (b.key === 'offlineLimit') s = { ...s, offlineLimit: null };
      else if (b.key === 'offline') s = { ...s, online: true };
    }
    expect(order).toEqual(['update', 'scanner', 'sync', 'offlineLimit', 'offline', 'battery']);
  });
  it('words the offline limit from real values', () => {
    const b = pickBanner({ ...none, offlineLimit: { hoursLeft: 1, syncBefore: '09:15' } }, ok, true);
    expect(b?.title).toBe('Offline limit in 1 hour');
    expect(b?.sub).toBe('Sync before 09:15 to keep scanning');
  });
  it('does not warn about a scanner when none is expected', () => {
    expect(pickBanner(none, { connected: false, rfidReady: false, batteryPct: null, charging: false }, false)).toBeNull();
  });
});

describe('scanner bar states (SD-01)', () => {
  it('maps reader status to A–F', () => {
    expect(barState(ok)).toBe('connected');
    expect(barState({ ...ok, readingTags: 142 })).toBe('reading');
    expect(barState({ ...ok, batteryPct: 24 })).toBe('batteryLow');
    expect(barState({ ...ok, batteryPct: 9 })).toBe('batteryCritical');
    expect(barState({ ...ok, connected: false })).toBe('notConnected');
    expect(barState({ ...ok, overheated: true })).toBe('tooHot');
  });
  it('does not guess a battery level that is unknown', () => expect(barState({ ...ok, batteryPct: null })).toBe('connected'));
});
