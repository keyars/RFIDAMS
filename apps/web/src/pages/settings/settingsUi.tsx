import { useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { cardStyle, h2Style, inputStyle, labelStyle, primaryBtn, secondaryBtn, disabledStyle } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { useLoad } from '../operations/opsUi';
import { api, ago, type HistoryRow } from './settingsApi';

export const SECTION_LABEL: Record<string, string> = { company: 'Company', numbering: 'Numbering', audit_rules: 'Audit rules', security: 'Security', notifications: 'Notifications', integrations: 'Integrations', data: 'Data and backups' };

/** A draft copy of server values with a dirty flag. It restarts whenever the server version changes. */
export function useDraft<T>(server: T, version: number | string) {
  const [draft, setDraft] = useState<T>(server);
  const first = useRef(true);
  useEffect(() => {
    if (first.current) { first.current = false; return; }
    setDraft(server);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [version]);
  const dirty = JSON.stringify(draft) !== JSON.stringify(server);
  return { draft, set: (patch: Partial<T>) => setDraft((d) => ({ ...d, ...patch })), replace: setDraft, reset: () => setDraft(server), dirty };
}

/** Tells the page when a section has unsaved edits, so leaving can ask first. */
export function useReportDirty(dirty: boolean, onDirty: (d: boolean) => void) {
  useEffect(() => {
    onDirty(dirty);
    return () => onDirty(false);
  }, [dirty, onDirty]);
}

export function Card({ title, help, children, actions }: { title: string; help?: string; children: ReactNode; actions?: ReactNode }) {
  return (
    <section aria-label={title} style={cardStyle}>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 12, alignItems: 'flex-start', flexWrap: 'wrap' }}>
        <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
          <h2 style={h2Style}>{title}</h2>
          {help && <span style={{ fontSize: 12, color: '#6B7A95' }}>{help}</span>}
        </div>
        {actions}
      </div>
      {children}
    </section>
  );
}

export const grid: CSSProperties = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 12 };

export function Field({ label, hint, error, children }: { label: string; hint?: string; error?: string | null; children: ReactNode }) {
  return (
    <label style={labelStyle}>
      {label}
      {children}
      {hint && <span style={{ fontWeight: 400, color: '#6B7A95' }}>{hint}</span>}
      {error && <span role="alert" style={{ fontWeight: 500, color: '#B42318' }}>{error}</span>}
    </label>
  );
}

export function NumberInput({ value, onChange, min, max, label, disabled }: { value: number; onChange: (n: number) => void; min?: number; max?: number; label?: string; disabled?: boolean }) {
  return <input type="number" aria-label={label} style={inputStyle} value={Number.isFinite(value) ? value : ''} min={min} max={max} disabled={disabled} onChange={(e) => onChange(e.target.value === '' ? NaN : Number(e.target.value))} />;
}

export function Check({ checked, onChange, label, disabled, note }: { checked: boolean; onChange: (v: boolean) => void; label: string; disabled?: boolean; note?: string }) {
  return (
    <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: disabled ? '#8A96AC' : '#0B1B3F' }}>
      <input type="checkbox" checked={checked} disabled={disabled} onChange={(e) => onChange(e.target.checked)} />
      {label}
      {note && <span style={{ fontSize: 12, color: '#6B7A95' }}>{note}</span>}
    </label>
  );
}

/** Save and Discard. Shown only when there is something to save. */
export function SaveBar({ dirty, busy, error, canManage, onSave, onDiscard, saveLabel = 'Save changes' }: { dirty: boolean; busy: boolean; error: string | null; canManage: boolean; onSave: () => void; onDiscard: () => void; saveLabel?: string }) {
  if (!canManage) return <p style={noteStyle}>Only Company Admins can change this. You can read it.</p>;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      {error && <div role="alert" style={{ padding: '8px 12px', borderRadius: 10, background: '#FDECEC', color: '#9B1C1C', fontSize: 13 }}>{error}</div>}
      <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
        <button type="button" style={disabledStyle(primaryBtn, !dirty || busy)} disabled={!dirty || busy} onClick={onSave}>{busy ? 'Saving…' : saveLabel}</button>
        <button type="button" style={disabledStyle(secondaryBtn, !dirty || busy)} disabled={!dirty || busy} onClick={onDiscard}>Discard</button>
        {dirty && <span style={{ fontSize: 12, color: '#8A4B00' }}>You have unsaved changes.</span>}
      </div>
    </div>
  );
}

/** Saves one section and reports success or the server message. */
export function useSave() {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>, done?: () => void) => {
    setBusy(true);
    setError(null);
    try {
      await fn();
      done?.();
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  return { busy, error, run, clear: () => setError(null) };
}

/** The last changes made in the given sections, who made them and when. */
export function HistoryCard({ sections, tick }: { sections: string[]; tick: number }) {
  const { data } = useLoad(() => api<{ rows: HistoryRow[] }>('/api/settings/history'), 'history', tick);
  const rows = (data?.rows ?? []).filter((r) => sections.includes(r.section)).slice(0, 6);
  return (
    <Card title="Recent changes" help="Every change is also in the activity log.">
      {!data ? <span style={{ fontSize: 13, color: '#6B7A95' }}>Loading…</span> : rows.length === 0 ? <span style={{ fontSize: 13, color: '#6B7A95' }}>No changes yet.</span> : (
        <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 8 }}>
          {rows.map((r) => (
            <li key={r.id} style={{ fontSize: 13, display: 'flex', flexDirection: 'column', gap: 1 }}>
              <span>{r.summary || `${SECTION_LABEL[r.section] ?? r.section} changed`}</span>
              <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.by ?? 'System'} · {ago(r.at)}</span>
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

export function Loading({ error, retry }: { error: string | null; retry: () => void }) {
  if (error) return <div role="alert" style={{ ...cardStyle, color: '#9B1C1C' }}>Could not load this section: {error} <button type="button" style={secondaryBtn} onClick={retry}>Try again</button></div>;
  return <div style={{ ...cardStyle, color: '#6B7A95', fontSize: 13 }} aria-busy="true">Loading…</div>;
}
