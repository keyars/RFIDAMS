import { existsSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { routes, tabs, byId } from '../src/navigation/routes';

const shots = join(__dirname, '../../../docs/mobile/screenshots');

describe('route table (MOBILE_APP.md 5.5)', () => {
  it('has unique ids', () => expect(new Set(routes.map((r) => r.id)).size).toBe(routes.length));
  it('has the five tabs, in order', () => expect(tabs.map((t) => t.id)).toEqual(['D-01', 'I-01', 'SC-01', 'T-01', 'MO-01']));
  it('every tab is a tab route', () => tabs.forEach((t) => expect(byId.get(t.id)?.frame).toBe('tab')));
  it('every design file exists as a screenshot', () => {
    const files = new Set(readdirSync(shots).map((f) => f.replace(/\.png$/, '')));
    const missing = routes.filter((r) => !files.has(r.design)).map((r) => `${r.id}:${r.design}`);
    expect(missing).toEqual([]);
    expect(existsSync(shots)).toBe(true);
  });
  it('start screens are S-01..S-08 only', () => {
    expect(routes.filter((r) => r.frame === 'start').map((r) => r.id)).toEqual(['S-01', 'S-02', 'S-03', 'S-04', 'S-05', 'S-06', 'S-07', 'S-08']);
  });
});
