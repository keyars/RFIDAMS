import type { CSSProperties, ReactNode } from 'react';
import { STATUS_COLORS, STATUS_LABEL } from './auditsApi';

export const HEADING_FONT = "'Plus Jakarta Sans', sans-serif";
export const GREEN = '#16A34A';

export const cardStyle: CSSProperties = {
  background: '#FFFFFF',
  border: '1px solid #E3E8F0',
  borderRadius: 14,
  padding: 18,
  display: 'flex',
  flexDirection: 'column',
  gap: 12,
  minWidth: 0,
};
export const h2Style: CSSProperties = { margin: 0, fontFamily: HEADING_FONT, fontSize: 16, fontWeight: 700 };
export const inputStyle: CSSProperties = {
  height: 38,
  padding: '0 10px',
  border: '1px solid #D5DCE8',
  borderRadius: 10,
  font: '400 13px Inter, sans-serif',
  color: '#0B1B3F',
  background: '#FFFFFF',
  minWidth: 0,
};
export const primaryBtn: CSSProperties = {
  height: 40,
  padding: '0 16px',
  border: 0,
  borderRadius: 10,
  background: '#1F5EFF',
  font: '600 14px Inter, sans-serif',
  color: '#FFFFFF',
  cursor: 'pointer',
};
export const greenBtn: CSSProperties = { ...primaryBtn, background: GREEN };
export const secondaryBtn: CSSProperties = {
  height: 40,
  padding: '0 14px',
  border: '1px solid #D5DCE8',
  borderRadius: 10,
  background: '#FFFFFF',
  font: '600 14px Inter, sans-serif',
  color: '#0B1B3F',
  cursor: 'pointer',
};
export const dangerOutlineBtn: CSSProperties = { ...secondaryBtn, border: '1.5px solid #DC2626', color: '#B91C1C' };
export const smallBtn: CSSProperties = {
  height: 30,
  padding: '0 10px',
  border: '1px solid #D5DCE8',
  borderRadius: 8,
  background: '#FFFFFF',
  font: '600 12px Inter, sans-serif',
  color: '#0B1B3F',
  cursor: 'pointer',
  whiteSpace: 'nowrap',
};
export const linkBtn: CSSProperties = { border: 0, background: 'transparent', padding: 0, font: '600 13px Inter, sans-serif', color: '#1F5EFF', cursor: 'pointer' };
export const thStyle: CSSProperties = { padding: '8px 10px', fontSize: 12, fontWeight: 600, color: '#4A5A78', textAlign: 'left', whiteSpace: 'nowrap', background: '#F7F9FC' };
export const tdStyle: CSSProperties = { padding: '9px 10px', fontSize: 13, borderTop: '1px solid #EEF1F6', verticalAlign: 'middle' };
export const labelStyle: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600, color: '#0B1B3F' };

export function disabledStyle(base: CSSProperties, disabled: boolean): CSSProperties {
  return disabled ? { ...base, opacity: 0.5, cursor: 'not-allowed' } : base;
}

export function StatusBadge({ status, overdue }: { status: string; overdue?: boolean }) {
  const key = overdue ? 'overdue' : status;
  const [bg, fg] = STATUS_COLORS[key] ?? ['#EEF1F6', '#3B4A63'];
  return (
    <span style={{ padding: '3px 8px', borderRadius: 999, background: bg, color: fg, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
      {overdue ? `Overdue · ${STATUS_LABEL[status] ?? status}` : STATUS_LABEL[status] ?? status}
    </span>
  );
}

export function ProgressBar({ pct, label, color = GREEN }: { pct: number; label: string; color?: string }) {
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  return (
    <div role="progressbar" aria-label={label} aria-valuenow={p} aria-valuemin={0} aria-valuemax={100} style={{ height: 6, borderRadius: 999, background: '#EEF1F6', overflow: 'hidden', minWidth: 60 }}>
      <div style={{ width: `${p}%`, height: '100%', background: color }} />
    </div>
  );
}

export function Notice({ tone = 'info', children, onDismiss }: { tone?: 'info' | 'success' | 'error' | 'warning'; children: ReactNode; onDismiss?: () => void }) {
  const c = { info: ['#E7F6EC', '#126B34'], success: ['#E7F6EC', '#126B34'], error: ['#FDECEC', '#9B1C1C'], warning: ['#FFF4E0', '#8A4B00'] }[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      style={{ padding: '10px 14px', borderRadius: 10, background: c[0], color: c[1], fontSize: 13, display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, flexWrap: 'wrap' }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', minWidth: 0 }}>{children}</div>
      {onDismiss && (
        <button type="button" aria-label="Dismiss notice" onClick={onDismiss} style={{ border: 0, background: 'transparent', color: c[1], fontWeight: 700, cursor: 'pointer', fontSize: 16 }}>
          ×
        </button>
      )}
    </div>
  );
}

export function Pager({ page, pageSize, total, onPage, label }: { page: number; pageSize: number; total: number; onPage: (p: number) => void; label: string }) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  return (
    <nav aria-label={label} style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, fontSize: 13, color: '#4A5A78' }}>
      <span>
        {((page - 1) * pageSize + 1).toLocaleString('en-US')}–{Math.min(total, page * pageSize).toLocaleString('en-US')} of {total.toLocaleString('en-US')}
      </span>
      <button type="button" style={disabledStyle(smallBtn, page <= 1)} disabled={page <= 1} onClick={() => onPage(page - 1)}>
        Previous
      </button>
      <button type="button" style={disabledStyle(smallBtn, page >= pages)} disabled={page >= pages} onClick={() => onPage(page + 1)}>
        Next
      </button>
    </nav>
  );
}

export function KpiTile({ label, value, sub, color = '#0B1B3F', onClick }: { label: string; value: string; sub: string; color?: string; onClick?: () => void }) {
  const inner = (
    <>
      <span style={{ fontSize: 12, fontWeight: 600, color: '#4A5A78' }}>{label}</span>
      <span className="tabular-nums" style={{ fontFamily: HEADING_FONT, fontSize: 26, fontWeight: 800, color }}>
        {value}
      </span>
      <span style={{ fontSize: 12, color: '#6B7A95' }}>{sub}</span>
    </>
  );
  const style: CSSProperties = { ...cardStyle, gap: 4, padding: 14, textAlign: 'left', font: 'inherit', color: 'inherit' };
  return onClick ? (
    <button type="button" onClick={onClick} style={{ ...style, cursor: 'pointer' }}>
      {inner}
    </button>
  ) : (
    <div style={style}>{inner}</div>
  );
}
