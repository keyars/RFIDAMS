import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { Tabs } from '../../components/navigation/Tabs';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { useAuth } from '../../context/AuthContext';
import { useBranchFilter } from '../../context/BranchContext';
import { Notice, cardStyle, disabledStyle, h2Style, inputStyle, labelStyle, primaryBtn, secondaryBtn, smallBtn, tdStyle, thStyle } from '../audits/auditsUi';
import { Pill, noteStyle } from '../devices/devicesUi';
import { ago } from '../devices/devicesApi';
import { Split, TableCard, useLoad } from '../operations/opsUi';
import { Check, Loading } from '../settings/settingsUi';
import {
  api, download, eventId, fullTime, PERIODS,
  type ActivityDetail, type ActivityFilterOptions, type ActivityList, type ActivityRow, type ExportItem, type Integrity,
} from './activityApi';

const FILTER_KEYS = ['q', 'period', 'user', 'module', 'branch', 'failed', 'entity', 'from', 'to'] as const;
const DEFAULT_PERIOD = '30d';
type TabId = 'all' | 'sec' | 'data';

const BADGE = {
  green: { bg: '#E7F6EC', fg: '#126B34', text: 'Log checked · no gaps or edits' },
  amber: { bg: '#FFF4E0', fg: '#8A4B00', text: 'Log not checked recently' },
  red: { bg: '#FDECEC', fg: '#9B1C1C', text: 'Log problem found' },
  never: { bg: '#EEF1F6', fg: '#4A5A78', text: 'Log not checked yet' },
} as const;

function IntegrityBadge({ tick, onChecked }: { tick: number; onChecked: () => void }) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const { data, error, reload } = useLoad(() => api<Integrity>('/api/activity/integrity'), 'integrity', tick);
  if (!data) return error ? <span role="alert" style={{ fontSize: 12, color: '#9B1C1C' }}>Could not check the log status</span> : null;
  const b = BADGE[data.state];
  const text = data.state === 'red' && data.problem?.event ? `${b.text} · ${data.problem.event}` : b.text;
  const check = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const r = await api<{ ok: boolean; event: string | null }>('/api/activity/integrity/check', 'POST', {});
      setMsg(r.ok ? { tone: 'success', text: 'Checked now: no gaps or edits found.' } : { tone: 'error', text: `A problem was found around ${r.event}.` });
      await reload();
      onChecked();
    } catch (e) {
      setMsg({ tone: 'error', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  return (
    <>
      <button
        type="button" onClick={() => setOpen(true)} title={data.lastCheckedAt ? `Last checked ${ago(data.lastCheckedAt)}` : 'Never checked'}
        style={{ display: 'inline-flex', alignItems: 'center', gap: 6, padding: '6px 10px', borderRadius: 999, background: b.bg, color: b.fg, fontSize: 12, fontWeight: 600, border: 0, cursor: 'pointer' }}
      >
        <span aria-hidden="true" style={{ width: 6, height: 6, borderRadius: 999, background: b.fg }} />
        {text}
      </button>
      <ModalWindow open={open} onClose={() => setOpen(false)} title="Log integrity" subtitle="Every entry is chained to the one before it, so a change or a missing entry shows up." module="activity" width={620}
        footer={<>
          <button type="button" style={secondaryBtn} onClick={() => setOpen(false)}>Close</button>
          {data.canCheck && <button type="button" style={disabledStyle(primaryBtn, busy)} disabled={busy} onClick={() => void check()}>{busy ? 'Checking…' : 'Check now'}</button>}
        </>}>
        {msg && <Notice tone={msg.tone} onDismiss={() => setMsg(null)}>{msg.text}</Notice>}
        <p style={noteStyle}>
          {data.state === 'green' && `The whole company log was last checked ${ago(data.lastCheckedAt)}. No gaps or edits were found.`}
          {data.state === 'amber' && `The last good check was ${ago(data.lastCheckedAt)}. The nightly check may have stopped; ask whoever runs the server.`}
          {data.state === 'red' && `A problem was found (${data.problem?.kind === 'gap' ? 'an entry is missing' : 'an entry was changed'}) around ${data.problem?.event}. Ask whoever runs the database to look at it now.`}
          {data.state === 'never' && 'The log has not been checked yet. The first check runs a few minutes after the server starts.'}
          {data.scope === 'branches' && ' This is the check of the whole company log, not only your branches.'}
        </p>
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <caption style={{ textAlign: 'left', fontWeight: 700, color: '#4A5A78', padding: '6px 0' }}>Recent checks</caption>
          <thead><tr><th scope="col" style={thStyle}>When</th><th scope="col" style={thStyle}>Kind</th><th scope="col" style={thStyle}>Entries</th><th scope="col" style={thStyle}>Result</th></tr></thead>
          <tbody>
            {data.checks.map((c) => (
              <tr key={c.id}>
                <td style={tdStyle}>{fullTime(c.at)}</td>
                <td style={tdStyle}>{{ nightly: 'Nightly', weekly_full: 'Weekly, everything', manual: 'On request' }[c.kind] ?? c.kind}</td>
                <td style={tdStyle}>{Number(c.toSeq) > 0 ? `EV-${c.fromSeq} to EV-${c.toSeq}` : 'Nothing new'}</td>
                <td style={tdStyle}><Pill tone={c.ok ? 'green' : 'red'}>{c.ok ? 'No problem' : c.problem === 'gap' ? 'Entry missing' : 'Entry changed'}</Pill></td>
              </tr>
            ))}
          </tbody>
        </table>
      </ModalWindow>
    </>
  );
}

function ExportWindow({ open, onClose, filters, defaultPeriod }: { open: boolean; onClose: () => void; filters: Record<string, string>; defaultPeriod: string }) {
  const [period, setPeriod] = useState(defaultPeriod);
  const [format, setFormat] = useState<'csv' | 'xlsx' | 'json'>('csv');
  const [changes, setChanges] = useState(true);
  const [ips, setIps] = useState(true);
  const [useFilters, setUseFilters] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [tick, setTick] = useState(0);
  const list = useLoad(() => api<{ items: ExportItem[] }>('/api/activity/exports'), open ? 'exports' : 'closed', tick);
  useEffect(() => { if (open) setPeriod(defaultPeriod); }, [open, defaultPeriod]);
  const working = list.data?.items.some((e) => e.status === 'queued' || e.status === 'running');
  useEffect(() => {
    if (!open || !working) return;
    const t = setInterval(() => setTick((n) => n + 1), 1500);
    return () => clearInterval(t);
  }, [open, working]);

  const start = async () => {
    setBusy(true);
    setError(null);
    try {
      const f: Record<string, unknown> = useFilters ? { ...filters, failed: filters.failed ? true : undefined } : {};
      delete f.period; delete f.from; delete f.to;
      if (period !== 'all') f.period = period;
      await api('/api/activity/export', 'POST', { format, includeChanges: changes, includeIps: ips, filters: f });
      setTick((n) => n + 1);
    } catch (e) {
      setError((e as Error).message);
    } finally {
      setBusy(false);
    }
  };
  const get = async (e: ExportItem) => {
    try { await download(`/api/activity/exports/${e.id}/download`, `activity-log.${e.format}`); } catch (err) { setError((err as Error).message); }
  };
  return (
    <ModalWindow open={open} onClose={onClose} title="Export activity log" subtitle="Exporting the log is itself logged." module="activity" width={600}
      footer={<>
        <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
        <button type="button" style={disabledStyle(primaryBtn, busy || !!working)} disabled={busy || !!working} onClick={() => void start()}>{busy ? 'Starting…' : 'Start export'}</button>
      </>}>
      {error && <Notice tone="error" onDismiss={() => setError(null)}>{error}</Notice>}
      <label style={labelStyle}>Period
        <select value={period} onChange={(e) => setPeriod(e.target.value)} style={inputStyle}>{PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}</select>
      </label>
      <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        <legend style={{ fontSize: 12, fontWeight: 600, padding: 0, marginBottom: 4 }}>Format</legend>
        {([['csv', 'CSV'], ['xlsx', 'Excel'], ['json', 'JSON with chain proof']] as const).map(([k, l]) => (
          <label key={k} style={{ display: 'flex', gap: 8, fontSize: 13, alignItems: 'center' }}><input type="radio" name="format" checked={format === k} onChange={() => setFormat(k)} />{l}</label>
        ))}
      </fieldset>
      <Check checked={changes} onChange={setChanges} label="Include before → after values" note={format === 'json' && !changes ? 'The chain can then be checked for gaps but not for content' : undefined} />
      <Check checked={ips} onChange={setIps} label="Include IP addresses and handheld IDs" />
      <Check checked={useFilters} onChange={setUseFilters} label="Only entries that match the filters on the page" />
      <p style={noteStyle}>A JSON file can be checked by anyone with the small checker in <code>apps/api/scripts/verify-activity-export.mjs</code>. At most 500,000 entries; five exports an hour.</p>
      {list.data && list.data.items.length > 0 && (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
          <caption style={{ textAlign: 'left', fontWeight: 700, color: '#4A5A78', padding: '6px 0' }}>My recent exports</caption>
          <thead><tr><th scope="col" style={thStyle}>Asked</th><th scope="col" style={thStyle}>Format</th><th scope="col" style={thStyle}>Entries</th><th scope="col" style={thStyle}>State</th></tr></thead>
          <tbody>
            {list.data.items.slice(0, 5).map((e) => (
              <tr key={e.id}>
                <td style={tdStyle}>{ago(e.at)}</td>
                <td style={tdStyle}>{e.format.toUpperCase()}</td>
                <td style={tdStyle}>{e.rows?.toLocaleString('en-US') ?? '—'}</td>
                <td style={tdStyle}>
                  {e.status === 'completed' ? (new Date(e.expiresAt) > new Date() ? <button type="button" style={smallBtn} onClick={() => void get(e)}>Download</button> : 'Expired')
                    : e.status === 'failed' ? <span style={{ color: '#9B1C1C' }}>Failed{e.error ? `: ${e.error}` : ''}</span> : 'Preparing…'}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
    </ModalWindow>
  );
}

function Detail({ id, filterByRecord }: { id: string; filterByRecord: (e: string) => void }) {
  const { data, error, reload } = useLoad(() => api<ActivityDetail>(`/api/activity/${id}`), id, 0);
  if (!data) return <Loading error={error} retry={() => void reload()} />;
  const row = (k: string, v: React.ReactNode) => (
    <div style={{ display: 'flex', gap: 8, fontSize: 13, justifyContent: 'space-between' }}>
      <dt style={{ color: '#6B7A95', flex: 'none' }}>{k}</dt><dd style={{ margin: 0, textAlign: 'right', minWidth: 0, overflowWrap: 'anywhere' }}>{v}</dd>
    </div>
  );
  const rec = data.record;
  const chk = data.integrity.lastCheck;
  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }} aria-live="polite">
      <h2 style={h2Style}>{data.label}</h2>
      <p style={{ margin: 0, fontSize: 13 }}>{data.summary}</p>
      <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
        {row('Event ID', eventId(data.id))}
        {row('When', fullTime(data.at))}
        {row('UTC', data.occurredAtIso)}
        {row('Who', `${data.who.name}${data.who.role ? ` · ${data.who.role}` : ''}`)}
        {row('Area', `${data.moduleLabel} · ${data.categoryLabel}`)}
        {data.branch && row('Branch', data.branch.name)}
        {data.from && row('From', data.from)}
        {data.requestId && row('Request', data.requestId)}
        {rec && row('Record', (
          <span style={{ display: 'inline-flex', gap: 8, flexWrap: 'wrap', justifyContent: 'flex-end' }}>
            {rec.link ? <Link to={rec.link} style={{ color: '#1F5EFF', fontWeight: 700 }}>Open {rec.typeLabel.toLowerCase()}</Link> : <span>{rec.typeLabel}{rec.id ? ' (no longer available)' : ''}</span>}
            {rec.id && <button type="button" style={{ ...smallBtn, padding: '2px 8px' }} onClick={() => filterByRecord(`${rec.type}:${rec.id}`)}>All activity for this</button>}
          </span>
        ))}
      </dl>
      <h3 style={{ ...h2Style, fontSize: 14 }}>Changes</h3>
      {data.changes.length === 0 ? <p style={noteStyle}>No before and after values were recorded for this entry.</p> : (
        <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
          <thead><tr><th scope="col" style={thStyle}>Field</th><th scope="col" style={thStyle}>Before</th><th scope="col" style={thStyle}>After</th></tr></thead>
          <tbody>
            {data.changes.map((c) => (
              <tr key={c.field}><td style={{ ...tdStyle, fontWeight: 600 }}>{c.field}</td><td style={{ ...tdStyle, overflowWrap: 'anywhere' }}>{c.before}</td><td style={{ ...tdStyle, overflowWrap: 'anywhere' }}>{c.after}</td></tr>
            ))}
          </tbody>
        </table>
      )}
      <p style={{ ...noteStyle, margin: 0 }}>
        Entry {data.integrity.position.toLocaleString('en-US')} in the company chain · fingerprint {data.integrity.hashStart}…{' '}
        {chk ? (chk.ok && chk.covered ? `Covered by the check ${ago(chk.at)}: no problem.` : chk.ok ? `Newer than the last check (${ago(chk.at)}); it is covered by the next one.` : `The last check (${ago(chk.at)}) found a problem in the log.`) : 'Not checked yet.'}
        {' '}Entries cannot be edited or deleted.
      </p>
    </div>
  );
}

export function ActivityPage() {
  const { hasPermission } = useAuth();
  const [search, setSearch] = useSearchParams();
  const tab = (['all', 'sec', 'data'].includes(search.get('tab') ?? '') ? search.get('tab') : 'all') as TabId;
  const f: Record<string, string> = {};
  for (const k of FILTER_KEYS) { const v = search.get(k); if (v) f[k] = v; }
  // The branch chosen at the top of the screen decides which branch this page shows
  const { branchId: topBranch, setBranch } = useBranchFilter();
  if (topBranch) f.branch = topBranch; else delete f.branch;
  const period = f.period ?? DEFAULT_PERIOD;
  const [text, setText] = useState(f.q ?? '');
  const [cursors, setCursors] = useState<string[]>([]);
  const [selected, setSelected] = useState<string | null>(null);
  const [exporting, setExporting] = useState(false);
  const [tick, setTick] = useState(0);
  const counts = useRef<{ all: number; sec: number; data: number } | null>(null);

  const update = useCallback((patch: Record<string, string | null>) => {
    const next = new URLSearchParams(search);
    for (const [k, v] of Object.entries(patch)) { if (v) next.set(k, v); else next.delete(k); }
    setSearch(next, { replace: true });
    setCursors([]);
  }, [search, setSearch]);

  // Typing waits a moment before searching (the latest update function is used when the timer fires)
  const updateRef = useRef(update);
  updateRef.current = update;
  useEffect(() => {
    if ((f.q ?? '') === text.trim()) return;
    const t = setTimeout(() => updateRef.current({ q: text.trim() || null }), 350);
    return () => clearTimeout(t);
  }, [text]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (cursors.length > 0) return;
    const t = setInterval(() => { if (document.visibilityState === 'visible') setTick((n) => n + 1); }, 60_000);
    return () => clearInterval(t);
  }, [cursors.length]);

  const params = useMemo(() => {
    const p = new URLSearchParams({ tab, limit: '50', period, ...f });
    p.set('period', period);
    if (cursors.length) p.set('cursor', cursors[cursors.length - 1]);
    return p.toString();
  }, [tab, period, search, cursors, topBranch]); // eslint-disable-line react-hooks/exhaustive-deps
  const key = params;
  const options = useLoad(() => api<ActivityFilterOptions>('/api/activity/filters'), 'options', 0);
  const list = useLoad(() => api<ActivityList>(`/api/activity?${params}`), key, tick);
  if (list.data?.counts) counts.current = list.data.counts;
  const c = counts.current;
  const rows = list.data?.items ?? [];
  const filtered = Object.keys(f).some((k) => k !== 'period') || period !== DEFAULT_PERIOD;
  const [live, setLive] = useState('');
  useEffect(() => { if (list.data) setLive(`${rows.length} entries shown`); }, [list.data]); // eslint-disable-line react-hooks/exhaustive-deps

  const select = (r: ActivityRow) => setSelected(r.id);
  const canExport = hasPermission('activity.export');
  const entity = f.entity;

  return (
    <AppShell activeModule="activity">
      <PageHeader
        module="activity" breadcrumbs={[{ label: 'Administration' }]} title="Activity log" hideSampleLabel
        actions={
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <IntegrityBadge tick={tick} onChecked={() => setTick((n) => n + 1)} />
            {canExport && <button type="button" style={primaryBtn} onClick={() => setExporting(true)}>Export</button>}
          </div>
        }
      />
      <Tabs
        ariaLabel="Activity views" module="activity" activeId={tab}
        onChange={(id) => { update({ tab: id === 'all' ? null : id }); }}
        tabs={[
          { id: 'all', label: 'All activity', count: c?.all.toLocaleString('en-US') },
          { id: 'sec', label: 'Security', count: c?.sec.toLocaleString('en-US') },
          { id: 'data', label: 'Data changes', count: c?.data.toLocaleString('en-US') },
        ]}
      />
      <section aria-label="Filters" style={{ ...cardStyle, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'flex-end', gap: 10 }}>
        <label style={{ ...labelStyle, flex: '1 1 240px' }}>Search activity
          <input type="search" value={text} onChange={(e) => setText(e.target.value)} placeholder="Asset ID, person, IP address or handheld" style={inputStyle} />
        </label>
        <label style={labelStyle}>Period
          <select value={period} onChange={(e) => update({ period: e.target.value === DEFAULT_PERIOD ? null : e.target.value, from: null, to: null })} style={inputStyle}>
            {PERIODS.map(([k, l]) => <option key={k} value={k}>{l}</option>)}
          </select>
        </label>
        <label style={labelStyle}>User
          <select value={f.user ?? ''} onChange={(e) => update({ user: e.target.value || null })} style={inputStyle}>
            <option value="">Everyone</option><option value="system">System</option>
            {options.data?.users.map((u) => <option key={u.id} value={u.id}>{u.name}</option>)}
          </select>
        </label>
        <label style={labelStyle}>Module
          <select value={f.module ?? ''} onChange={(e) => update({ module: e.target.value || null })} style={inputStyle}>
            <option value="">All modules</option>
            {options.data?.modules.map((m) => <option key={m.key} value={m.key}>{m.label}</option>)}
          </select>
        </label>
        <label style={labelStyle}>Branch
          <select value={f.branch ?? ''} onChange={(e) => { setBranch(e.target.value); setCursors([]); }} style={inputStyle}>
            <option value="">All branches</option>
            {options.data?.branches.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
        </label>
        <label style={labelStyle}>From
          <input type="date" value={f.from ?? ''} onChange={(e) => update({ from: e.target.value || null, period: e.target.value ? 'all' : null })} style={inputStyle} />
        </label>
        <Check checked={!!f.failed} onChange={(v) => update({ failed: v ? '1' : null })} label="Failed or refused only" />
        {filtered && <button type="button" style={smallBtn} onClick={() => { setText(''); setSearch(tab === 'all' ? {} : { tab }, { replace: true }); setCursors([]); }}>Clear filters</button>}
      </section>
      {entity && <Notice tone="info" onDismiss={() => update({ entity: null })}>Showing activity for one record: {entity.split(':')[0].replace(/_/g, ' ')}.</Notice>}
      <div aria-live="polite" className="sr-only">{live}</div>
      <Split side={selected ? <Detail id={selected} filterByRecord={(e) => update({ entity: e })} /> : <div><h2 style={h2Style}>Details</h2><p style={noteStyle}>Choose an entry to see who did it, what changed, and the record it belongs to.</p></div>}>
        {!list.data ? <Loading error={list.error} retry={() => void list.reload()} /> : rows.length === 0 ? (
          <div style={{ ...cardStyle, alignItems: 'center', color: '#4A5A78', fontSize: 14, padding: 32 }}>No activity matches. Try a longer period or clear the filters.</div>
        ) : (
          <TableCard label="Activity entries" minWidth={620}>
            <thead><tr><th scope="col" style={thStyle}>When</th><th scope="col" style={thStyle}>Who</th><th scope="col" style={thStyle}>What happened</th><th scope="col" style={thStyle}>From</th></tr></thead>
            <tbody>
              {rows.map((r) => (
                <tr key={r.id} onClick={() => select(r)} style={{ cursor: 'pointer', background: selected === r.id ? '#EEF3FF' : undefined }}>
                  <td style={{ ...tdStyle, whiteSpace: 'nowrap' }}><span title={fullTime(r.at)}>{ago(r.at)}</span></td>
                  <td style={tdStyle}>{r.who.name}{r.who.role && <span style={{ display: 'block', fontSize: 12, color: '#6B7A95' }}>{r.who.role}</span>}</td>
                  <td style={tdStyle}>
                    <button type="button" aria-pressed={selected === r.id} onClick={(e) => { e.stopPropagation(); select(r); }}
                      style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer', font: '600 13px Inter, sans-serif', color: '#0B1B3F' }}>
                      {r.summary}<span className="sr-only"> ({eventId(r.id)})</span>
                    </button>
                    <span style={{ display: 'flex', gap: 6, marginTop: 3, flexWrap: 'wrap' }}>
                      <Pill tone={r.category === 'security' || r.category === 'sign_in' ? 'indigo' : r.category === 'export' ? 'amber' : 'grey'}>{r.moduleLabel}</Pill>
                      <span style={{ fontSize: 12, color: '#6B7A95' }}>{r.label}{r.hasChanges ? ' · has changes' : ''}</span>
                    </span>
                  </td>
                  <td style={{ ...tdStyle, color: '#4A5A78' }}>{r.from ?? '—'}</td>
                </tr>
              ))}
            </tbody>
          </TableCard>
        )}
        <nav aria-label="Pages of activity" style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center', fontSize: 13, color: '#4A5A78' }}>
          <span>Page {cursors.length + 1}</span>
          <button type="button" style={disabledStyle(smallBtn, cursors.length === 0)} disabled={cursors.length === 0} onClick={() => setCursors((c0) => c0.slice(0, -1))}>Newer</button>
          <button type="button" style={disabledStyle(smallBtn, !list.data?.nextCursor)} disabled={!list.data?.nextCursor} onClick={() => list.data?.nextCursor && setCursors((c0) => [...c0, list.data!.nextCursor!])}>Older</button>
        </nav>
        {list.data?.retentionMonths && <p style={{ ...noteStyle, margin: 0 }}>Entries are kept for {list.data.retentionMonths} months, then moved to the archive. Nobody can edit or delete an entry.</p>}
      </Split>
      <ExportWindow open={exporting} onClose={() => setExporting(false)} filters={{ ...(f.q ? { q: f.q } : {}), ...(f.user ? { user: f.user } : {}), ...(f.module ? { module: f.module } : {}), ...(f.branch ? { branch: f.branch } : {}), ...(f.failed ? { failed: '1' } : {}), ...(f.entity ? { entity: f.entity } : {}), ...(tab !== 'all' ? { tab } : {}) }} defaultPeriod={period} />
    </AppShell>
  );
}
