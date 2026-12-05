import { useEffect, useMemo, useRef, useState, type CSSProperties } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { useBranchFilter } from '../../context/BranchContext';
import { useJobs } from '../../context/JobsContext';
import { cardStyle, h2Style, inputStyle, KpiTile, linkBtn, Notice, primaryBtn, secondaryBtn, smallBtn } from '../audits/auditsUi';
import { kpiGrid, useLoad } from '../operations/opsUi';
import { Chart } from './Charts';
import { trackExport } from './exportJobs';
import { ReportTable } from './ReportTable';
import { ExportWindow, SaveViewWindow, ScheduleWindow } from './windows';
import { api, downloadExport, formatCell, type Definition, type Detail, type Option, type Row, type RowsPage, type Summary, type TableData } from './reportsApi';

const TONE = { danger: '#B91C1C', warning: '#8A4B00', success: '#126B34' };
const chipStyle: CSSProperties = {
  display: 'inline-flex',
  alignItems: 'center',
  gap: 4,
  height: 34,
  paddingLeft: 12,
  border: '1px solid #F4B6D2',
  background: '#FDEDF4',
  color: '#A01A56',
  borderRadius: 9,
  fontSize: 13,
  fontWeight: 600,
  maxWidth: '100%',
};
const chipField: CSSProperties = { border: 0, background: 'transparent', color: '#A01A56', font: '600 13px Inter, sans-serif', height: 32, paddingRight: 8, cursor: 'pointer', minWidth: 0, maxWidth: 220 };

function Chip({ label, value, options, onChange }: { label: string; value: string; options: Option[]; onChange: (v: string) => void }) {
  return (
    <label style={chipStyle}>
      {label}:
      <select aria-label={label} style={chipField} value={value} onChange={(e) => onChange(e.target.value)}>
        {options.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </select>
    </label>
  );
}

const queryString = (q: Record<string, string>) => new URLSearchParams(q).toString();

export function ReportViewer({ reportKey }: { reportKey: string }) {
  const { branchId } = useBranchFilter();
  const [def, setDef] = useState<Definition | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [retry, setRetry] = useState(0);

  // Reloaded when the branch changes, so filter choices (locations) match it. The screen stays up meanwhile.
  useEffect(() => {
    let live = true;
    api<Definition>(`/api/reports/${encodeURIComponent(reportKey)}${branchId ? `?branch=${branchId}` : ''}`).then(
      (d) => live && (setDef(d), setError(null)),
      (e: Error) => live && setError(e.message),
    );
    return () => {
      live = false;
    };
  }, [reportKey, branchId, retry]);

  if (error) return <ErrorBanner message={error} onRetry={() => setRetry((n) => n + 1)} />;
  if (!def || def.key !== reportKey) return <TableSkeleton rows={6} columns={5} />;
  return <Viewer def={def} />;
}

function Viewer({ def }: { def: Definition }) {
  const [params, setParams] = useSearchParams();
  const { branchId, setBranch, canViewAll } = useBranchFilter();
  const jobs = useJobs();
  const [added, setAdded] = useState<string[]>([]);
  const [modal, setModal] = useState<null | 'export' | 'schedule' | 'save'>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error' | 'info'; text: string; link?: string } | null>(null);
  const [refresh, setRefresh] = useState(0);

  // The URL holds the filters, so a view can be bookmarked and Back works. The branch is the top bar's.
  const query = useMemo(() => {
    const q: Record<string, string> = {};
    params.forEach((v, k) => {
      if (v && k !== 'branch') q[k] = v;
    });
    const branch = params.get('branch') ?? branchId;
    if (branch && branch !== 'all') q.branch = branch;
    return q;
  }, [params, branchId]);

  // A saved view or link that names a branch sets the top bar to it, once
  useEffect(() => {
    const fromUrl = params.get('branch');
    if (!fromUrl) return;
    setBranch(fromUrl === 'all' ? '' : fromUrl);
    const next = new URLSearchParams(params);
    next.delete('branch');
    setParams(next, { replace: true });
  }, [params]);

  // A location or record picked in one branch does not carry to another
  const lastBranch = useRef(branchId);
  useEffect(() => {
    const before = lastBranch.current;
    lastBranch.current = branchId;
    if (before === branchId || !before || (!params.get('location') && !params.get('subject'))) return;
    setFilter({ location: null, subject: null });
  }, [branchId]);

  const setFilter = (changes: Record<string, string | null>) => {
    const next = new URLSearchParams(params);
    for (const [k, v] of Object.entries(changes)) {
      if (v === null || v === '') next.delete(k);
      else next.set(k, v);
    }
    setParams(next, { replace: true });
  };

  const { subject: subjectId, ...filters } = query;
  const filterKey = queryString(filters);
  const customIncomplete = query.period === 'custom' && !(query.from && query.to && query.from <= query.to);

  const opened = useRef(false);
  const lastRefresh = useRef(0);
  const summary = useLoad(
    async () => {
      if (customIncomplete || def.viewType === 'detail') return null;
      const extra: Record<string, string> = {};
      // Only the first load counts as opening the report, and only the Refresh button skips the cache
      if (!opened.current) extra.opened = '1';
      if (refresh !== lastRefresh.current) extra.refresh = '1';
      opened.current = true;
      lastRefresh.current = refresh;
      return api<Summary>(`/api/reports/${def.key}/summary?${queryString({ ...filters, ...extra })}`);
    },
    filterKey,
    refresh,
  );

  const visibleFilters = def.filters.filter((f) => f.type === 'select' && (!f.optional || added.includes(f.key) || query[f.key]));
  const hiddenFilters = def.filters.filter((f) => f.type === 'select' && !visibleFilters.includes(f));
  const periodValue = query.period ?? def.period?.default ?? '';
  const total = summary.data?.total ?? null;

  const savedFilters = (): Record<string, string> => ({ ...query });

  const startExport = async (opts: { format: 'xlsx' | 'pdf' | 'csv'; includeChart: boolean; includeRows: boolean }) => {
    const out = await api<{ id: string; status: 'completed' | 'queued' | 'failed'; error?: string }>(`/api/reports/${def.key}/export`, 'POST', { ...opts, filters: query });
    if (out.status === 'failed') throw new Error(out.error ?? 'The export did not finish.');
    setModal(null);
    if (out.status === 'completed') {
      await downloadExport(out.id).then(
        () => setNotice({ tone: 'success', text: 'Export downloaded. It stays in Exports for 7 days.', link: '/reports/exports' }),
        (e: Error) => setNotice({ tone: 'error', text: e.message, link: '/reports/exports' }),
      );
    } else {
      trackExport(jobs, out.id, def.title, opts.format);
      setNotice({ tone: 'info', text: 'The export is running in the background. You can keep working.', link: '/reports/exports' });
    }
  };

  const printHref = `/reports/${def.key}/print?${queryString(query)}`;
  const canPrint = def.canExport && (def.key !== 'asset_register' || def.canExportRows) && (def.viewType !== 'detail' || Boolean(subjectId));
  const canExportThis = def.canExport && (def.viewType !== 'detail' || Boolean(subjectId));
  const canSchedule = def.canSchedule && def.canExport && def.viewType !== 'detail';

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 16, minWidth: 0 }}>
      <div style={{ display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
        <Link to="/reports" style={{ ...linkBtn, textDecoration: 'none' }}>
          ← All reports
        </Link>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          <button type="button" style={secondaryBtn} onClick={() => setModal('save')}>
            Save view
          </button>
          {canSchedule && (
            <button type="button" style={secondaryBtn} onClick={() => setModal('schedule')}>
              Schedule email
            </button>
          )}
          {canPrint && (
            <a href={printHref} target="_blank" rel="noopener" style={{ ...secondaryBtn, display: 'inline-flex', alignItems: 'center', textDecoration: 'none' }}>
              Print
            </a>
          )}
          {canExportThis && (
            <button type="button" style={primaryBtn} onClick={() => setModal('export')}>
              Export
            </button>
          )}
        </div>
      </div>

      {notice && (
        <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
          <span>{notice.text}</span>
          {notice.link && (
            <Link to={notice.link} style={{ color: 'inherit', fontWeight: 700 }}>
              Open
            </Link>
          )}
        </Notice>
      )}

      <div style={{ ...cardStyle, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 8, padding: 12 }}>
        <span style={{ fontSize: 12, color: '#6B7A95', fontWeight: 600 }}>Filters</span>
        {def.period && (
          <Chip
            label="Period"
            value={periodValue}
            options={[...def.period.options, { value: 'custom', label: 'Custom dates' }]}
            onChange={(v) => setFilter({ period: v, from: null, to: null })}
          />
        )}
        {periodValue === 'custom' && (
          <>
            <input type="date" aria-label="From date" style={inputStyle} value={query.from ?? ''} onChange={(e) => setFilter({ from: e.target.value })} />
            <input type="date" aria-label="To date" style={inputStyle} value={query.to ?? ''} onChange={(e) => setFilter({ to: e.target.value })} />
          </>
        )}
        {def.compare && <Chip label="Compared with" value={query.compare ?? def.compare.default} options={def.compare.options} onChange={(v) => setFilter({ compare: v })} />}
        <Chip
          label="Branch"
          value={query.branch ?? 'all'}
          options={canViewAll ? [{ value: 'all', label: 'All' }, ...def.branches] : def.branches}
          onChange={(v) => {
            setBranch(v === 'all' ? '' : v);
            setFilter({ location: null, subject: null });
          }}
        />
        {visibleFilters.map((f) => (
          <Chip
            key={f.key}
            label={f.label}
            value={query[f.key] ?? f.default}
            options={f.default !== 'all' || f.options.some((o) => o.value === 'all') ? f.options : [{ value: 'all', label: 'All' }, ...f.options]}
            // 'all' stays in the URL when it overrides a filter's own default
            onChange={(v) => setFilter({ [f.key]: v === 'all' && f.default === 'all' ? null : v })}
          />
        ))}
        {hiddenFilters.length > 0 && (
          <select
            aria-label="Add a filter"
            value=""
            onChange={(e) => setAdded((a) => [...a, e.target.value])}
            style={{ ...inputStyle, height: 34, borderStyle: 'dashed', fontWeight: 600 }}
          >
            <option value="">+ Filter</option>
            {hiddenFilters.map((f) => (
              <option key={f.key} value={f.key}>
                {f.label}
              </option>
            ))}
          </select>
        )}
        {def.viewType !== 'detail' && (
          <span style={{ marginLeft: 'auto', display: 'flex', alignItems: 'center', gap: 10, fontSize: 12, color: '#6B7A95' }}>
            {summary.data && `As of ${new Date(summary.data.asOf).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}`}
            <button type="button" style={smallBtn} onClick={() => setRefresh((n) => n + 1)}>
              Refresh
            </button>
          </span>
        )}
      </div>

      {customIncomplete ? (
        <Notice tone="warning">Choose a start date and an end date that is not before it.</Notice>
      ) : def.viewType === 'detail' ? (
        <DetailView def={def} query={query} onSubject={(id) => setFilter({ subject: id })} />
      ) : summary.error ? (
        <ErrorBanner message={summary.error} onRetry={() => void summary.reload()} />
      ) : !summary.data ? (
        <>
          <CardSkeleton lines={6} />
          <TableSkeleton rows={5} columns={5} />
        </>
      ) : (
        <>
          <SummaryView summary={summary.data} currency={def.currency} />
          {def.hasRows && def.columns && <RowList def={def} query={filters} total={total} refresh={refresh} />}
        </>
      )}

      {modal === 'export' && <ExportWindow def={def} rowCount={total} onClose={() => setModal(null)} onStart={startExport} />}
      {modal === 'save' && (
        <SaveViewWindow
          def={def}
          filters={savedFilters()}
          onClose={() => setModal(null)}
          onSaved={(_, name) => {
            setModal(null);
            setNotice({ tone: 'success', text: `Saved "${name}".`, link: '/reports/saved' });
          }}
        />
      )}
      {modal === 'schedule' && (
        <ScheduleWindow
          title={def.title}
          saved={null}
          saveAs={{ reportKey: def.key, filters: savedFilters() }}
          hasPeriod={Boolean(def.period)}
          onClose={() => setModal(null)}
          onDone={(text) => {
            setModal(null);
            setNotice({ tone: 'success', text, link: '/reports/saved' });
          }}
        />
      )}
    </div>
  );
}

function Tables({ tables, currency }: { tables: TableData[]; currency: string }) {
  return (
    <>
      {tables.map((t) => (
        <section key={t.title} style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
          <h2 style={h2Style}>{t.title}</h2>
          <ReportTable label={t.title} columns={t.columns} rows={t.rows} total={t.total} currency={currency} />
          {Boolean(t.truncated) && <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>Showing the first {t.rows.length.toLocaleString('en-US')} rows. Export carries all of them.</p>}
        </section>
      ))}
    </>
  );
}

function SummaryView({ summary, currency }: { summary: Summary; currency: string }) {
  return (
    <>
      {summary.periodLabel && <p style={{ margin: 0, fontSize: 13, color: '#4A5A78' }}>Period: {summary.periodLabel}</p>}
      {summary.kpis && summary.kpis.length > 0 && (
        <div style={kpiGrid}>
          {summary.kpis.map((k) => (
            <KpiTile key={k.label} label={k.label} value={formatCell(k.type === 'money' && typeof k.value === 'number' ? Math.round(k.value) : k.value, k.type, currency)} sub={k.sub ?? ''} color={k.tone ? TONE[k.tone] : undefined} />
          ))}
        </div>
      )}
      {summary.notes?.map((n) => (
        <p key={n} style={{ margin: 0, padding: '10px 14px', borderRadius: 10, background: '#EEF1F6', color: '#3B4A63', fontSize: 13 }}>
          {n}
        </p>
      ))}
      {summary.charts?.map((c) => <Chart key={c.title} chart={c} currency={currency} />)}
      <Tables tables={summary.tables ?? []} currency={currency} />
    </>
  );
}

/** Asset-level rows, a page at a time, sorted by the server. */
function RowList({ def, query, total, refresh }: { def: Definition; query: Record<string, string>; total: number | null; refresh: number }) {
  const [sort, setSort] = useState<{ key: string; dir: 'asc' | 'desc' } | undefined>();
  const [rows, setRows] = useState<Row[]>([]);
  const [next, setNext] = useState<string | null>(null);
  const [shown, setShown] = useState<{ key: string; dir: 'asc' | 'desc' } | undefined>();
  const [state, setState] = useState<'loading' | 'idle'>('loading');
  const [error, setError] = useState<string | null>(null);
  const seq = useRef(0);
  const base = queryString({ ...query, ...(sort ? { sort: sort.key, dir: sort.dir } : {}) });

  const load = async (after: string | null) => {
    const mine = ++seq.current;
    setState('loading');
    try {
      const page = await api<RowsPage>(`/api/reports/${def.key}/rows?${base}${after ? `&after=${encodeURIComponent(after)}` : ''}`);
      if (mine !== seq.current) return;
      setRows((old) => (after ? [...old, ...page.rows] : page.rows));
      setNext(page.next);
      setShown({ key: page.sort, dir: page.dir });
      setError(null);
    } catch (e) {
      if (mine === seq.current) setError((e as Error).message);
    }
    if (mine === seq.current) setState('idle');
  };

  useEffect(() => {
    setRows([]);
    setNext(null);
    void load(null);
  }, [base, refresh]);

  return (
    <section style={{ display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
      <h2 style={h2Style}>
        {def.listTitle ?? 'Rows'}
        {total !== null && <span style={{ fontWeight: 500, color: '#6B7A95', fontSize: 13 }}> · {total.toLocaleString('en-US')}</span>}
      </h2>
      {error && <ErrorBanner message={error} onRetry={() => void load(null)} />}
      {state === 'loading' && rows.length === 0 ? (
        <TableSkeleton rows={8} columns={Math.min(6, def.columns!.length)} />
      ) : (
        <ReportTable
          label={def.listTitle ?? def.title}
          columns={def.columns!}
          rows={rows}
          currency={def.currency}
          sort={shown}
          onSort={(key) => setSort({ key, dir: shown?.key === key && shown.dir === 'asc' ? 'desc' : 'asc' })}
        />
      )}
      {rows.length > 0 && (
        <div style={{ display: 'flex', gap: 12, alignItems: 'center', justifyContent: 'flex-end', fontSize: 13, color: '#4A5A78' }}>
          <span>
            Showing {rows.length.toLocaleString('en-US')}
            {total !== null && ` of ${total.toLocaleString('en-US')}`}
          </span>
          {next && (
            <button type="button" style={smallBtn} disabled={state === 'loading'} onClick={() => void load(next)}>
              {state === 'loading' ? 'Loading…' : 'Show more'}
            </button>
          )}
        </div>
      )}
    </section>
  );
}

/** One asset, audit or employee: search for it, then see its facts and history. */
function DetailView({ def, query, onSubject }: { def: Definition; query: Record<string, string>; onSubject: (id: string) => void }) {
  const [term, setTerm] = useState('');
  const [options, setOptions] = useState<Option[] | null>(null);
  const label = def.subject!.label;
  const subject = query.subject;

  useEffect(() => {
    let live = true;
    const timer = setTimeout(
      () => {
        void api<{ options: Option[] }>(`/api/reports/${def.key}/subjects?${queryString({ q: term, ...(query.branch ? { branch: query.branch } : {}) })}`)
          .then((r) => live && setOptions(r.options))
          .catch(() => live && setOptions([]));
      },
      term ? 250 : 0,
    );
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [term, query.branch, def.key]);

  const queryText = queryString(query);
  const detail = useLoad(async () => (subject ? api<Detail>(`/api/reports/${def.key}/detail?${queryText}`) : null), queryText, 0);

  return (
    <>
      <div style={cardStyle}>
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
          Choose {label.toLowerCase()}
          <input type="search" style={{ ...inputStyle, maxWidth: 420 }} value={term} onChange={(e) => setTerm(e.target.value)} placeholder="Type to search" />
        </label>
        <div role="group" aria-label={`${label} results`} style={{ display: 'flex', flexWrap: 'wrap', gap: 8, maxHeight: 132, overflowY: 'auto' }}>
          {options?.map((o) => (
            <button
              key={o.value}
              type="button"
              aria-pressed={o.value === subject}
              onClick={() => onSubject(o.value)}
              style={{ ...smallBtn, height: 'auto', minHeight: 30, whiteSpace: 'normal', textAlign: 'left', ...(o.value === subject ? { borderColor: '#DB2777', background: '#FDEDF4', color: '#A01A56' } : {}) }}
            >
              {o.label}
            </button>
          ))}
          {options?.length === 0 && <span style={{ fontSize: 13, color: '#6B7A95' }}>Nothing matches.</span>}
        </div>
      </div>

      {!subject ? (
        <p style={{ margin: 0, fontSize: 13, color: '#4A5A78' }}>Choose {label.toLowerCase()} above to see the report.</p>
      ) : detail.error ? (
        <ErrorBanner message={detail.error} onRetry={() => void detail.reload()} />
      ) : !detail.data ? (
        <CardSkeleton lines={6} />
      ) : (
        <>
          <section style={cardStyle}>
            <h2 style={h2Style}>{detail.data.title}</h2>
            {detail.data.subtitle && <p style={{ margin: 0, fontSize: 13, color: '#4A5A78' }}>{detail.data.subtitle}</p>}
            <dl style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 12, margin: 0 }}>
              {detail.data.facts.map((f) => (
                <div key={f.label}>
                  <dt style={{ fontSize: 12, color: '#6B7A95', fontWeight: 600 }}>{f.label}</dt>
                  <dd style={{ margin: 0, fontSize: 14, overflowWrap: 'anywhere' }}>{formatCell(f.value, f.type, def.currency)}</dd>
                </div>
              ))}
            </dl>
          </section>
          <Tables tables={detail.data.sections} currency={def.currency} />
        </>
      )}
    </>
  );
}
