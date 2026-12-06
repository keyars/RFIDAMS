import type { CSSProperties } from 'react';
import type { DeviceState } from './devicesApi';

export const INDIGO = '#4338CA';
export const INDIGO_TEXT = '#37309E';
export const INDIGO_TINT = '#EEEDFC';

const TONES = {
  green: ['#E7F6EC', '#126B34', '#16A34A'],
  indigo: [INDIGO_TINT, INDIGO_TEXT, INDIGO],
  grey: ['#EEF1F6', '#3B4A63', '#94A3B8'],
  red: ['#FDECEC', '#A61B1B', '#DC2626'],
  amber: ['#FFF4E0', '#8A4B00', '#CA8A04'],
} as const;
export type Tone = keyof typeof TONES;

export const STATE: Record<DeviceState, { label: string; tone: Tone }> = {
  online: { label: 'Online', tone: 'green' },
  syncing: { label: 'Syncing', tone: 'indigo' },
  offline: { label: 'Offline', tone: 'grey' },
  disabled: { label: 'Disabled', tone: 'red' },
  pending: { label: 'Waiting for approval', tone: 'amber' },
  wiped: { label: 'Removed', tone: 'grey' },
};

export function Pill({ tone, dot, children }: { tone: Tone; dot?: boolean; children: React.ReactNode }) {
  const [bg, fg] = TONES[tone];
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '3px 9px', borderRadius: 999, background: bg, color: fg, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
      {dot && <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 999, background: fg }} />}
      {children}
    </span>
  );
}

export const dotColor = (tone: Tone) => TONES[tone][2];

export function Battery({ pct, charging }: { pct: number | null; charging: boolean | null }) {
  if (pct === null) return <span style={{ color: '#6B7A95' }}>—</span>;
  const color = pct <= 20 ? '#DC2626' : pct <= 40 ? '#CA8A04' : '#16A34A';
  return (
    <span style={{ display: 'inline-flex', alignItems: 'center', gap: 8, whiteSpace: 'nowrap' }}>
      <span aria-hidden="true" style={{ width: 54, height: 6, borderRadius: 999, background: '#EEF1F6', overflow: 'hidden', display: 'inline-block' }}>
        <span style={{ display: 'block', width: `${pct}%`, height: '100%', background: color }} />
      </span>
      <span className="tabular-nums">{pct}%{charging ? ' · charging' : ''}</span>
    </span>
  );
}

export const noteStyle: CSSProperties = { padding: 12, borderRadius: 10, background: '#F7F9FC', fontSize: 12, color: '#4A5A78', margin: 0 };
export const cardGrid: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))', gap: 12 };
export const dangerBtn: CSSProperties = { height: 40, padding: '0 16px', border: 0, borderRadius: 10, background: '#B42318', font: '600 14px Inter, sans-serif', color: '#FFFFFF', cursor: 'pointer' };
