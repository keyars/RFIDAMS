import { useEffect, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { Tabs } from '../../components/navigation/Tabs';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { useBranch, useBranchFilter } from '../../context/BranchContext';
import { Pager, cardStyle, smallBtn } from '../audits/auditsUi';
import {
  getRecent, highlightParts, rememberItem, rememberSearch, runSearch, runSearchPage,
  type Recent, type SearchItem, type SearchPage as PageData, type SearchResult,
} from '../../lib/searchApi';

function Marked({ text, query }: { text: string; query: string }) {
  return <>{highlightParts(text, query).map((p, i) => (p.hit ? <mark key={i} style={{ background: 'var(--c-primary-tint)', color: 'inherit' }}>{p.t}</mark> : <span key={i}>{p.t}</span>))}</>;
}

function Row({ item, q }: { item: SearchItem; q: string }) {
  const navigate = useNavigate();
  return (
    <li style={{ borderTop: '1px solid #EEF1F6' }}>
      <a
        href={item.url}
        onClick={(e) => {
          if (e.metaKey || e.ctrlKey || e.shiftKey || e.button !== 0) return;
          e.preventDefault();
          rememberItem({ type: item.type, id: item.id, title: item.title, url: item.url });
          navigate(item.url);
        }}
        style={{ display: 'flex', alignItems: 'center', gap: 12, padding: '12px 16px', textDecoration: 'none', color: 'inherit', minHeight: 48 }}
      >
        <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, flex: 1 }}>
          <span style={{ fontWeight: 600, color: '#0F1B33' }}><Marked text={item.title} query={q} /></span>
          <span style={{ fontSize: 13, color: '#4A5A78' }}><Marked text={item.subtitle} query={q} /></span>
        </span>
        {item.badge && <span style={{ fontSize: 12, fontWeight: 700, padding: '2px 8px', borderRadius: 999, background: '#E8EEFB', color: '#1D3E8A' }}>{item.badge}</span>}
      </a>
    </li>
  );
}

export function SearchPage() {
  const [params, setParams] = useSearchParams();
  const { selectedBranch } = useBranch();
  const { branchId, setBranch, canViewAll } = useBranchFilter();
  const q = (params.get('q') ?? '').trim();
  const type = params.get('type') ?? 'all';
  const page = Math.max(1, Number(params.get('page') ?? 1) || 1);

  const [overview, setOverview] = useState<SearchResult | null>(null);
  const [pageData, setPageData] = useState<PageData | null>(null);
  const [recent, setRecent] = useState<Recent | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loading, setLoading] = useState(false);

  useEffect(() => { if (q.length >= 2) rememberSearch(q); }, [q]);
  useEffect(() => { if (q.length < 2) getRecent().then(setRecent).catch(() => setRecent({ searches: [], items: [] })); }, [q]);

  // The tab counts and the "all" view come from one call
  useEffect(() => {
    if (q.length < 2) { setOverview(null); return; }
    const ctl = new AbortController();
    setLoading(true); setError(null);
    runSearch(q, branchId, { limit: 5, signal: ctl.signal })
      .then((r) => { setOverview(r); setLoading(false); })
      .catch((e: Error) => { if (e.name !== 'AbortError') { setError(e.message); setLoading(false); } });
    return () => ctl.abort();
  }, [q, branchId]);

  useEffect(() => {
    if (q.length < 2 || type === 'all') { setPageData(null); return; }
    const ctl = new AbortController();
    setLoading(true); setError(null);
    runSearchPage(q, type, branchId, page, ctl.signal)
      .then((r) => { setPageData(r); setLoading(false); })
      .catch((e: Error) => { if (e.name !== 'AbortError') { setError(e.message); setLoading(false); } });
    return () => ctl.abort();
  }, [q, type, branchId, page]);

  const set = (next: Record<string, string>) => setParams(next, { replace: false });
  const groups = overview?.groups ?? [];
  const otherTotal = overview?.otherBranches ? Object.values(overview.otherBranches).reduce((a, b) => a + b, 0) : 0;
  const nothing = !!overview && !loading && !overview.exact && groups.length === 0;

  return (
    <AppShell>
      <PageHeader module="dashboard" breadcrumbs={[{ label: 'Search' }]} title={q ? `Search: ${q}` : 'Search'} hideSampleLabel />
      {q.length < 2 ? (
        <div style={{ ...cardStyle, padding: 20, display: 'grid', gap: 12 }}>
          <p style={{ margin: 0 }}>Type at least two letters in the search box at the top, or scan a code.</p>
          {recent && recent.searches.length > 0 && (
            <div>
              <strong>Recent searches</strong>
              <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0', display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                {recent.searches.map((s) => <li key={s.query}><button type="button" style={smallBtn} onClick={() => set({ q: s.query })}>{s.query}</button></li>)}
              </ul>
            </div>
          )}
          {recent && recent.items.length > 0 && (
            <div>
              <strong>Recently opened</strong>
              <ul style={{ listStyle: 'none', padding: 0, margin: '8px 0 0' }}>
                {recent.items.map((i) => <li key={`${i.type}-${i.id}`}><Link to={i.url}>{i.title}</Link> <span style={{ color: '#4A5A78', fontSize: 13 }}>· {i.type}</span></li>)}
              </ul>
            </div>
          )}
        </div>
      ) : (
        <>
          <Tabs
            ariaLabel="Result groups" module="dashboard" activeId={type}
            onChange={(id) => set(id === 'all' ? { q } : { q, type: id })}
            tabs={[{ id: 'all', label: 'All' }, ...groups.map((g) => ({ id: g.key, label: g.label, count: g.total }))]}
          />
          {error && <div role="alert" style={{ ...cardStyle, padding: 16, color: '#B42318' }}>{error}</div>}
          {loading && !overview && <p role="status">Searching…</p>}
          {overview?.wrongCompany && <div style={{ ...cardStyle, padding: 16 }}>That code belongs to another company, so it cannot be opened here.</div>}
          {overview?.interpreted && !overview.wrongCompany && (
            <div style={{ fontSize: 13, color: '#4A5A78' }}>Read as {overview.interpreted.kind} <strong>{overview.interpreted.code}</strong> ({overview.interpreted.from === 'link' ? 'from a link' : 'from a scan'}).</div>
          )}

          {type === 'all' && overview && !overview.wrongCompany && (
            <div style={{ display: 'grid', gap: 16 }}>
              {overview.exact && (
                <section style={cardStyle} aria-label="Exact match">
                  <h2 style={{ margin: 0, padding: '14px 16px', fontSize: 15 }}>Exact match</h2>
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}><Row item={overview.exact} q={q} /></ul>
                </section>
              )}
              {groups.map((g) => (
                <section key={g.key} style={cardStyle} aria-label={g.label}>
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '14px 16px' }}>
                    <h2 style={{ margin: 0, fontSize: 15 }}>{g.label} <span style={{ color: '#4A5A78', fontWeight: 400 }}>({g.total.toLocaleString('en-US')}{g.capped ? '+' : ''})</span></h2>
                    {g.total > g.items.length && <button type="button" style={smallBtn} onClick={() => set({ q, type: g.key })}>See all</button>}
                  </div>
                  <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>{g.items.map((it) => <Row key={`${it.type}-${it.id}`} item={it} q={q} />)}</ul>
                </section>
              ))}
            </div>
          )}

          {type !== 'all' && pageData && (
            <section style={cardStyle} aria-label={pageData.label}>
              <ul style={{ listStyle: 'none', margin: 0, padding: 0 }}>
                {pageData.items.map((it) => <Row key={`${it.type}-${it.id}`} item={it} q={q} />)}
                {pageData.items.length === 0 && <li style={{ padding: 16 }}>Nothing here.</li>}
              </ul>
              <div style={{ padding: 12 }}>
                <Pager page={pageData.page} pageSize={pageData.pageSize} total={pageData.total} onPage={(p) => set({ q, type, page: String(p) })} label="Result pages" />
                {pageData.capped && <p style={{ margin: '8px 0 0', fontSize: 13, color: '#4A5A78' }}>Showing the first {pageData.total} matches. Add more letters to narrow the search.</p>}
              </div>
            </section>
          )}

          {nothing && (
            <div style={{ ...cardStyle, padding: 20, display: 'grid', gap: 8 }} data-testid="search-empty">
              <strong>Nothing found for “{q}”.</strong>
              {otherTotal > 0 && (
                <div>
                  {otherTotal} {otherTotal === 1 ? 'match' : 'matches'} in other branches than {selectedBranch.name}.{' '}
                  {canViewAll && <button type="button" style={smallBtn} onClick={() => setBranch('')}>Search all branches</button>}
                </div>
              )}
              <span style={{ color: '#4A5A78' }}>Try fewer words, part of a code, or the last digits of a serial number.</span>
            </div>
          )}
        </>
      )}
    </AppShell>
  );
}
