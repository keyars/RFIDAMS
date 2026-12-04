import type { CSSProperties, ReactNode } from 'react';
import { BATCH_STATUS_COLORS, BATCH_STATUS_LABEL, ITEM_STATE_COLORS } from './tagsApi';

export const HEADING_FONT = "'Plus Jakarta Sans', sans-serif";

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

export const h2Style: CSSProperties = {
  margin: 0,
  fontFamily: HEADING_FONT,
  fontSize: 16,
  fontWeight: 700,
};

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

export const linkBtn: CSSProperties = {
  border: 0,
  background: 'transparent',
  padding: 0,
  font: '600 13px Inter, sans-serif',
  color: '#1F5EFF',
  cursor: 'pointer',
};

export const thStyle: CSSProperties = {
  padding: '8px 10px',
  fontSize: 12,
  fontWeight: 600,
  color: '#4A5A78',
  textAlign: 'left',
  whiteSpace: 'nowrap',
  background: '#F7F9FC',
};

export const tdStyle: CSSProperties = {
  padding: '9px 10px',
  fontSize: 13,
  borderTop: '1px solid #EEF1F6',
  verticalAlign: 'middle',
};

export const monoStyle: CSSProperties = { fontFamily: 'ui-monospace, SFMono-Regular, Menlo, monospace', fontSize: 12 };

export function disabledStyle(base: CSSProperties, disabled: boolean): CSSProperties {
  return disabled ? { ...base, opacity: 0.5, cursor: 'not-allowed' } : base;
}

export function StepHeader({ n, title, right }: { n: number; title: string; right?: ReactNode }) {
  return (
    <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
      <span
        aria-hidden="true"
        style={{
          width: 26,
          height: 26,
          borderRadius: '50%',
          background: '#7C3AED',
          color: '#FFFFFF',
          fontSize: 13,
          fontWeight: 700,
          display: 'flex',
          alignItems: 'center',
          justifyContent: 'center',
          flex: 'none',
        }}
      >
        {n}
      </span>
      <h2 style={{ ...h2Style, flex: 1 }}>{title}</h2>
      {right}
    </div>
  );
}

export function StatusBadge({ status }: { status: string }) {
  const [bg, fg] = BATCH_STATUS_COLORS[status] ?? ['#EEF1F6', '#3B4A63'];
  return (
    <span
      style={{
        padding: '3px 8px',
        borderRadius: 999,
        background: bg,
        color: fg,
        fontSize: 12,
        fontWeight: 600,
        whiteSpace: 'nowrap',
      }}
    >
      {BATCH_STATUS_LABEL[status] ?? status}
    </span>
  );
}

export function ItemStateBadge({ state }: { state: string }) {
  const [bg, fg] = ITEM_STATE_COLORS[state] ?? ['#EEF1F6', '#3B4A63'];
  const label = state === 'applied' ? 'Applied' : state === 'printed' ? 'Printed' : 'Voided';
  return (
    <span style={{ padding: '2px 8px', borderRadius: 999, background: bg, color: fg, fontSize: 12, fontWeight: 600 }}>
      {label}
    </span>
  );
}

export function ProgressBar({ pct, color = '#7C3AED', label }: { pct: number; color?: string; label: string }) {
  const p = Math.max(0, Math.min(100, Math.round(pct)));
  return (
    <div
      role="progressbar"
      aria-label={label}
      aria-valuenow={p}
      aria-valuemin={0}
      aria-valuemax={100}
      style={{ height: 6, borderRadius: 999, background: '#EEF1F6', overflow: 'hidden', minWidth: 60 }}
    >
      <div style={{ width: `${p}%`, height: '100%', background: color }} />
    </div>
  );
}

export function Notice({
  tone = 'info',
  children,
  onDismiss,
}: {
  tone?: 'info' | 'success' | 'error';
  children: ReactNode;
  onDismiss?: () => void;
}) {
  const colors = {
    info: ['#F3EEFE', '#5B21B6'],
    success: ['#E7F6EC', '#126B34'],
    error: ['#FDECEC', '#9B1C1C'],
  }[tone];
  return (
    <div
      role={tone === 'error' ? 'alert' : 'status'}
      style={{
        padding: '10px 14px',
        borderRadius: 10,
        background: colors[0],
        color: colors[1],
        fontSize: 13,
        display: 'flex',
        justifyContent: 'space-between',
        alignItems: 'center',
        gap: 12,
        flexWrap: 'wrap',
      }}
    >
      <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap', minWidth: 0 }}>{children}</div>
      {onDismiss && (
        <button
          type="button"
          aria-label="Dismiss notice"
          onClick={onDismiss}
          style={{ border: 0, background: 'transparent', color: colors[1], fontWeight: 700, cursor: 'pointer', fontSize: 16 }}
        >
          ×
        </button>
      )}
    </div>
  );
}

/** Deterministic Code-128-like bar pattern for previews (visual only). */
export function barcodeBars(value: string, width = 200): Array<{ x: number; w: number }> {
  const bars: Array<{ x: number; w: number }> = [];
  let x = 0;
  let seed = 0;
  for (const ch of value) seed = (seed * 31 + ch.charCodeAt(0)) >>> 0;
  let i = 0;
  while (x < width - 4) {
    seed = (seed * 1103515245 + 12345) >>> 0;
    const w = 1 + (seed % 3);
    if (i % 2 === 0) bars.push({ x, w });
    x += w + 1 + ((seed >> 4) % 2);
    i += 1;
  }
  return bars;
}

export function LabelPreview({
  name,
  code,
  location,
  encodesEpc,
  widthMm,
  heightMm,
}: {
  name: string;
  code: string;
  location?: string;
  encodesEpc: boolean;
  widthMm: number;
  heightMm: number;
}) {
  const ratio = Math.max(0.2, Math.min(0.7, heightMm / Math.max(widthMm, 1)));
  const w = 340;
  const h = Math.max(110, Math.round(w * ratio));
  const bars = barcodeBars(code);
  return (
    <div style={{ flex: '0 0 auto', padding: 16, borderRadius: 12, background: '#EEF1F6', maxWidth: '100%' }}>
      <div
        data-testid="label-preview"
        style={{
          width: w,
          maxWidth: '100%',
          height: h,
          background: '#FFFFFF',
          borderRadius: 6,
          boxShadow: '0 1px 3px rgba(11,27,63,0.15)',
          padding: 12,
          boxSizing: 'border-box',
          display: 'flex',
          gap: 10,
          fontFamily: 'Inter, sans-serif',
          color: '#000000',
        }}
      >
        <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', justifyContent: 'space-between', gap: 4 }}>
          <span style={{ fontSize: 14, fontWeight: 700, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{name}</span>
          {location && (
            <span style={{ fontSize: 10, color: '#33415C', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{location}</span>
          )}
          <svg width="200" height="40" viewBox="0 0 200 40" role="img" aria-label={`Barcode ${code}`} style={{ maxWidth: '100%' }}>
            {bars.map((b, i) => (
              <rect key={i} x={b.x} y={0} width={b.w} height={40} fill="#000000" />
            ))}
          </svg>
          <span style={{ fontSize: 12, fontWeight: 600, letterSpacing: '0.1em' }}>{code}</span>
        </div>
        <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', justifyContent: 'space-between' }}>
          <svg width="64" height="64" viewBox="0 0 21 21" role="img" aria-label="QR code" shapeRendering="crispEdges">
            <path
              d="M0 0h7v7H0zM1 1v5h5V1zM2 2h3v3H2zM14 0h7v7h-7zM15 1v5h5V1zM16 2h3v3h-3zM0 14h7v7H0zM1 15v5h5v-5zM2 16h3v3H2zM8 1h2v2H8zM11 0h1v3h-1zM9 4h3v2H9zM8 8h1v3H8zM10 9h3v1h-3zM14 8h2v2h-2zM18 8h3v1h-3zM1 9h3v2H1zM5 8h1v2H5zM11 11h2v2h-2zM15 11h3v1h-3zM8 14h2v1H8zM12 14h1v3h-1zM14 15h3v2h-3zM19 14h2v2h-2zM8 17h3v1H8zM16 18h1v3h-1zM18 19h3v1h-3zM9 19h2v2H9z"
              fill="#000000"
            />
          </svg>
          {encodesEpc && (
            <span style={{ display: 'flex', alignItems: 'center', gap: 4, fontSize: 10, fontWeight: 700 }}>
              <svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="#000000" strokeWidth="2.5" strokeLinecap="round" aria-hidden="true">
                <path d="M5 12a7 7 0 0 1 14 0M8.5 12a3.5 3.5 0 0 1 7 0" />
              </svg>
              RFID
            </span>
          )}
        </div>
      </div>
    </div>
  );
}

export function Pager({
  page,
  pageSize,
  total,
  onPage,
  label,
}: {
  page: number;
  pageSize: number;
  total: number;
  onPage: (p: number) => void;
  label: string;
}) {
  const pages = Math.max(1, Math.ceil(total / pageSize));
  if (total <= pageSize) return null;
  return (
    <nav aria-label={label} style={{ display: 'flex', alignItems: 'center', justifyContent: 'flex-end', gap: 8, fontSize: 13, color: '#4A5A78' }}>
      <span>
        {((page - 1) * pageSize + 1).toLocaleString('en-US')}–{Math.min(total, page * pageSize).toLocaleString('en-US')} of{' '}
        {total.toLocaleString('en-US')}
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
