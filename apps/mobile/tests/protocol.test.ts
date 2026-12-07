import { describe, expect, it } from 'vitest';
import { signingString } from '../src/api/signing';

describe('signing string (HANDHELD-API.md section 1)', () => {
  it('is five lines in order', () => {
    expect(signingString('post', '/api/handheld/sign-in', '1700000000000', 'abc_DEF-123456789012', 'e3b0')).toBe(
      'POST\n/api/handheld/sign-in\n1700000000000\nabc_DEF-123456789012\ne3b0',
    );
  });
});

import { versionCodeOf } from '../src/device/version';
describe('version code', () => {
  it('follows the server scheme', () => { expect(versionCodeOf('2.4.1')).toBe(20401); expect(versionCodeOf('2.3.0')).toBe(20300); expect(versionCodeOf('0.1.0')).toBe(100); });
});
