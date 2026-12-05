import type { CSSProperties, ReactNode } from 'react';

export const RED = '#DC2626';

export const panel: CSSProperties = { background: '#FFFFFF', border: '1px solid #E3E8F0', borderRadius: 14, overflow: 'hidden', minWidth: 0 };
export const bulkBtn: CSSProperties = {
  height: 32,
  padding: '0 12px',
  border: '1px solid rgba(255,255,255,0.3)',
  borderRadius: 8,
  background: 'transparent',
  font: '600 12px Inter, sans-serif',
  color: '#FFFFFF',
  cursor: 'pointer',
};
export const dangerBtn: CSSProperties = { height: 42, padding: '0 18px', border: 0, borderRadius: 10, background: RED, font: '600 14px Inter, sans-serif', color: '#FFFFFF', cursor: 'pointer' };

const TONES: Record<string, [string, string]> = {
  blue: ['#E6F3FB', '#035C8F'],
  green: ['#E7F6EC', '#126B34'],
  amber: ['#FFF4E0', '#8A4B00'],
  red: ['#FDECEC', '#A61B1B'],
  grey: ['#EEF1F6', '#3B4A63'],
};

export function Pill({ tone, children }: { tone: keyof typeof TONES | string; children: ReactNode }) {
  const [bg, fg] = TONES[tone] ?? TONES.grey;
  return <span style={{ padding: '3px 8px', borderRadius: 999, background: bg, color: fg, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>{children}</span>;
}
