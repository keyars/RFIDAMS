import type { CSSProperties, ReactNode } from 'react';
import { Pill, type Tone } from '../devices/devicesUi';
import { initials, type UserState } from './usersApi';

export const STATE: Record<UserState, { label: string; tone: Tone }> = {
  active: { label: 'Active', tone: 'green' },
  locked: { label: 'Locked', tone: 'amber' },
  disabled: { label: 'Deactivated', tone: 'grey' },
  invited: { label: 'Invited', tone: 'indigo' },
};
export const StatePill = ({ state }: { state: UserState }) => <Pill tone={STATE[state].tone} dot>{STATE[state].label}</Pill>;

export function Avatar({ name, colour, size = 34 }: { name: string; colour?: string | null; size?: number }) {
  return (
    <span aria-hidden="true" style={{ width: size, height: size, borderRadius: 999, background: colour ?? '#475569', color: '#FFFFFF', display: 'inline-grid', placeItems: 'center', fontSize: size * 0.38, fontWeight: 700, flex: 'none' }}>
      {initials(name)}
    </span>
  );
}

export function RoleChip({ name, colour }: { name: string; colour: string | null }) {
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, fontSize: 13 }}>
      <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 999, background: colour ?? '#475569' }} />
      {name}
    </span>
  );
}

export const secretBox: CSSProperties = { display: 'flex', alignItems: 'center', gap: 10, padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', border: '1px solid #E3E8F0', fontFamily: 'ui-monospace, Menlo, monospace', fontSize: 14, wordBreak: 'break-all' };

export function Row({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div style={{ display: 'grid', gridTemplateColumns: 'minmax(120px, 190px) 1fr', gap: 12, padding: '8px 0', borderTop: '1px solid #EEF1F6', fontSize: 13 }}>
      <span style={{ color: '#5B6B88' }}>{label}</span>
      <span>{children}</span>
    </div>
  );
}
