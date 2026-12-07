import { describe, expect, it } from 'vitest';
import { launchRoute, pinRules } from '../src/launch/route';
import { clock, hoursLabel, offlineExpired } from '../src/launch/offline';

const base = { unsafe: false, hasKey: true, deviceId: 'd1', status: 'active', signedIn: true, pinMustChange: false, branchChosen: true };

describe('launch route', () => {
  it('goes to enrolment when the handheld has no identity', () => {
    expect(launchRoute({ ...base, deviceId: null })).toBe('S-02');
    expect(launchRoute({ ...base, hasKey: false })).toBe('S-02');
  });
  it('waits for approval, then sign-in, then PIN change, then the app', () => {
    expect(launchRoute({ ...base, status: 'pending_approval' })).toBe('S-03');
    expect(launchRoute({ ...base, signedIn: false })).toBe('S-04');
    expect(launchRoute({ ...base, pinMustChange: true })).toBe('S-05');
    expect(launchRoute({ ...base, branchChosen: false })).toBe('S-06');
    expect(launchRoute(base)).toBe('MAIN');
  });
  it('blocks a disabled, wiped or unsafe handheld', () => {
    expect(launchRoute({ ...base, status: 'disabled' })).toBe('S-07');
    expect(launchRoute({ ...base, status: 'wiped' })).toBe('S-07');
    expect(launchRoute({ ...base, unsafe: true })).toBe('S-07');
  });
});

describe('offline limit (S-07 C)', () => {
  it('blocks only after the company limit', () => {
    const hour = 3_600_000;
    expect(offlineExpired(0, 72, 71 * hour)).toBe(false);
    expect(offlineExpired(0, 72, 73 * hour)).toBe(true);
    expect(offlineExpired(null, 72, 999 * hour)).toBe(false);
    expect(offlineExpired(0, undefined, 999 * hour)).toBe(false);
  });
  it('sends an active, signed-in handheld to S-07 when expired', () => expect(launchRoute({ ...base, offlineExpired: true })).toBe('S-07'));
  it('formats the wait', () => { expect(clock(872)).toBe('14:32'); expect(hoursLabel(72)).toBe('3 days'); expect(hoursLabel(36)).toBe('36 hours'); });
});

describe('PIN rules (S-05)', () => {
  it('needs exactly six digits', () => { expect(pinRules('12345').ok).toBe(false); expect(pinRules('135790').ok).toBe(true); });
  it('rejects the same digit repeated', () => expect(pinRules('111111').notSame).toBe(false));
  it('rejects runs up and down', () => { expect(pinRules('123456').notRun).toBe(false); expect(pinRules('654321').notRun).toBe(false); });
});

import { effectiveAutoLockMinutes } from '../src/launch/autoLock';
describe('auto-lock time', () => {
  it('uses the company time, and a shorter personal choice', () => {
    expect(effectiveAutoLockMinutes(5, null)).toBe(5);
    expect(effectiveAutoLockMinutes(5, 2)).toBe(2);
    expect(effectiveAutoLockMinutes(5, 10)).toBe(5);
    expect(effectiveAutoLockMinutes(undefined, 2)).toBe(2);
    expect(effectiveAutoLockMinutes(undefined, null)).toBeNull();
  });
});
