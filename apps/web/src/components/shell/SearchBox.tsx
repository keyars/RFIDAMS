import React, { useCallback, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useLocation, useNavigate } from 'react-router-dom';
import { useBranch, useBranchFilter } from '../../context/BranchContext';
import { UiIcon } from '../icons/Icons';
import {
  clearRecent, getRecent, highlightParts, rememberItem, rememberSearch, runSearch,
  type Recent, type SearchGroup, type SearchItem, type SearchResult,
} from '../../lib/searchApi';
import styles from './SearchBox.module.css';

type Row =
  | { kind: 'item'; id: string; item: SearchItem; exact?: boolean }
  | { kind: 'recent-search'; id: string; query: string }
  | { kind: 'recent-item'; id: string; item: SearchItem }
  | { kind: 'group-all'; id: string; group: SearchGroup }
  | { kind: 'all'; id: string; query: string };

const DEBOUNCE_MS = 200;
const MIN_CHARS = 2;

function Marked({ text, query }: { text: string; query: string }) {
  return <>{highlightParts(text, query).map((p, i) => (p.hit ? <mark key={i}>{p.t}</mark> : <React.Fragment key={i}>{p.t}</React.Fragment>))}</>;
}

export function SearchBox() {
  const navigate = useNavigate();
  const location = useLocation();
  const { selectedBranch } = useBranch();
  const { branchId, setBranch, canViewAll } = useBranchFilter();
  const uid = useId();
  const listId = `${uid}-list`;

  const [value, setValue] = useState('');
  const [open, setOpen] = useState(false);
  const [result, setResult] = useState<SearchResult | null>(null);
  const [recent, setRecent] = useState<Recent | null>(null);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [active, setActive] = useState(-1);

  const inputRef = useRef<HTMLInputElement>(null);
  const wrapRef = useRef<HTMLDivElement>(null);
  const seq = useRef(0);
  const abort = useRef<AbortController | null>(null);

  const typed = value.trim();
  const searching = typed.length >= MIN_CHARS;

  // Typing: wait for a pause, drop anything still on its way, and ignore an answer that is no longer for what is typed
  useEffect(() => {
    abort.current?.abort();
    setActive(-1);
    if (!searching) { setResult(null); setLoading(false); setError(null); return; }
    setLoading(true);
    const mine = ++seq.current;
    const ctl = new AbortController();
    abort.current = ctl;
    const timer = window.setTimeout(() => {
      runSearch(typed, branchId, { limit: 5, signal: ctl.signal })
        .then((r) => { if (mine === seq.current) { setResult(r); setError(null); setLoading(false); } })
        .catch((e: unknown) => {
          if ((e as Error).name === 'AbortError' || mine !== seq.current) return;
          setError(e instanceof Error ? e.message : 'Search is not available right now.');
          setLoading(false);
        });
    }, DEBOUNCE_MS);
    return () => { window.clearTimeout(timer); ctl.abort(); };
  }, [typed, searching, branchId]);

  const loadRecent = useCallback(() => { getRecent().then(setRecent).catch(() => setRecent({ searches: [], items: [] })); }, []);

  // Shortcuts: "/" and Ctrl/Cmd+K take the cursor here from anywhere that is not a text field
  useEffect(() => {
    function onKey(e: KeyboardEvent) {
      const el = e.target as HTMLElement | null;
      const inField = !!el && (el.tagName === 'INPUT' || el.tagName === 'TEXTAREA' || el.tagName === 'SELECT' || el.isContentEditable);
      const k = e.key.toLowerCase();
      if ((k === 'k' && (e.ctrlKey || e.metaKey)) || (e.key === '/' && !inField && !e.ctrlKey && !e.metaKey && !e.altKey)) {
        e.preventDefault();
        inputRef.current?.focus();
        inputRef.current?.select();
      }
    }
    function onDown(e: MouseEvent) {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    }
    document.addEventListener('keydown', onKey);
    document.addEventListener('mousedown', onDown);
    return () => { document.removeEventListener('keydown', onKey); document.removeEventListener('mousedown', onDown); };
  }, []);

  // Moving to another page closes the list
  useEffect(() => { setOpen(false); }, [location.pathname, location.search]);

  const rows = useMemo<Row[]>(() => {
    if (!searching) {
      const out: Row[] = [];
      for (const s of recent?.searches ?? []) out.push({ kind: 'recent-search', id: `rs-${s.query}`, query: s.query });
      for (const i of recent?.items ?? []) out.push({ kind: 'recent-item', id: `ri-${i.type}-${i.id}`, item: { id: i.id, type: i.type, title: i.title, subtitle: '', badge: null, url: i.url, rank: 0 } });
      return out;
    }
    if (!result) return [];
    const out: Row[] = [];
    if (result.exact) out.push({ kind: 'item', id: `ex-${result.exact.id}`, item: result.exact, exact: true });
    for (const g of result.groups) {
      let shown = 0;
      for (const it of g.items) {
        if (result.exact && it.id === result.exact.id && it.type === result.exact.type) continue;
        out.push({ kind: 'item', id: `it-${g.key}-${it.id}`, item: it });
        shown += 1;
      }
      if (g.total > shown) out.push({ kind: 'group-all', id: `ga-${g.key}`, group: g });
    }
    if (result.groups.length || result.exact) out.push({ kind: 'all', id: 'all', query: typed });
    return out;
  }, [searching, result, recent, typed]);

  function openItem(item: SearchItem) {
    rememberItem({ type: item.type, id: item.id, title: item.title, url: item.url });
    setOpen(false);
    setValue('');
    inputRef.current?.blur();
    navigate(item.url);
  }
  function openResults(q: string, type?: string) {
    const text = q.trim();
    if (!text) return;
    if (text.length >= MIN_CHARS) rememberSearch(text);
    setOpen(false);
    inputRef.current?.blur();
    const p = new URLSearchParams({ q: text });
    if (type) p.set('type', type);
    navigate(`/search?${p}`);
  }
  function choose(row: Row) {
    if (row.kind === 'item' || row.kind === 'recent-item') openItem(row.item);
    else if (row.kind === 'recent-search') { setValue(row.query); openResults(row.query); }
    else if (row.kind === 'group-all') openResults(typed, row.group.key);
    else openResults(row.query);
  }

  async function onKeyDown(e: React.KeyboardEvent<HTMLInputElement>) {
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) { setOpen(true); return; }
      if (!rows.length) return;
      setActive((a) => (e.key === 'ArrowDown' ? (a + 1) % rows.length : a <= 0 ? rows.length - 1 : a - 1));
    } else if (e.key === 'Escape') {
      if (open) { setOpen(false); e.stopPropagation(); } else if (value) setValue('');
    } else if (e.key === 'Enter') {
      e.preventDefault();
      if (!typed) return;
      if (e.shiftKey) { openResults(typed); return; }
      if (active >= 0 && rows[active]) { choose(rows[active]); return; }
      // A scanner types the code and presses Enter before the pause is over: ask now, and open the one thing it matches
      if (typed.length < MIN_CHARS && !/\d/.test(typed)) { openResults(typed); return; }
      try {
        abort.current?.abort();
        seq.current += 1;
        const r = result && result.query === typed ? result : await runSearch(typed, branchId, { limit: 5 });
        if (r.exact) { openItem(r.exact); return; }
      } catch { /* fall through to the results page, which shows the error properly */ }
      openResults(typed);
    }
  }

  const otherTotal = result?.otherBranches ? Object.values(result.otherBranches).reduce((a, b) => a + b, 0) : 0;
  const empty = searching && !loading && !error && result && !result.exact && result.groups.length === 0;
  const showRecentEmpty = !searching && recent && rows.length === 0;
  // The highlighted row stays in view while arrowing through a long list
  useEffect(() => {
    if (active >= 0 && rows[active]) document.getElementById(`${uid}-${rows[active].id}`)?.scrollIntoView({ block: 'nearest' });
  }, [active, rows, uid]);
  const activeId = active >= 0 && rows[active] ? `${uid}-${rows[active].id}` : undefined;

  // Rows grouped for display (the index is the place in the keyboard order)
  const groupsToShow: Array<{ key: string; label: string; rows: Array<{ row: Row; index: number }> }> = [];
  if (searching && result) {
    let idx = 0;
    if (result.exact) groupsToShow.push({ key: 'exact', label: 'Exact match', rows: [{ row: rows[idx], index: idx++ }] });
    for (const g of result.groups) {
      const mine: Array<{ row: Row; index: number }> = [];
      while (idx < rows.length && ((rows[idx].kind === 'item' && rows[idx].id.startsWith(`it-${g.key}-`)) || rows[idx].id === `ga-${g.key}`)) { mine.push({ row: rows[idx], index: idx }); idx += 1; }
      if (mine.length) groupsToShow.push({ key: g.key, label: g.label, rows: mine });
    }
  }
  const allIndex = rows.findIndex((r) => r.kind === 'all');

  const status = loading ? 'Searching' : error ? error : searching && result ? `${rows.filter((r) => r.kind === 'item').length} results shown` : '';

  return (
    <div className={styles.wrap} ref={wrapRef} role="search">
      <div className={styles.field}>
        <UiIcon name="search" size={18} />
        <label htmlFor={`${uid}-input`} className="sr-only">Search</label>
        <input
          id={`${uid}-input`}
          ref={inputRef}
          type="text"
          role="combobox"
          aria-expanded={open}
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeId}
          autoComplete="off"
          spellCheck={false}
          value={value}
          onChange={(e) => { setValue(e.target.value); setOpen(true); }}
          onFocus={() => { setOpen(true); if (!searching) loadRecent(); }}
          onKeyDown={(e) => { void onKeyDown(e); }}
          placeholder="Search assets, locations, people…  ( / )"
          className={styles.input}
          data-testid="global-search"
        />
        {loading && <span className={styles.spinner} aria-hidden="true" />}
        {value && (
          <button type="button" className={styles.clear} aria-label="Clear search" onClick={() => { setValue(''); inputRef.current?.focus(); }}>×</button>
        )}
      </div>
      <div className="sr-only" aria-live="polite" aria-atomic="true">{status}</div>

      {open && (
        <div className={styles.panel} id={`${uid}-panel`} data-testid="search-panel" tabIndex={0}>
          {searching && error && <div className={styles.note} role="alert">{error}</div>}
          {searching && !error && loading && !result && <div className={styles.note}>Searching…</div>}
          {searching && result?.wrongCompany && (
            <div className={styles.note}>That code belongs to another company, so it cannot be opened here.</div>
          )}
          {searching && result?.interpreted && !result.wrongCompany && (
            <div className={styles.hint}>Read as {result.interpreted.kind === 'asset' ? 'asset' : 'location'} <strong>{result.interpreted.code}</strong> ({result.interpreted.from === 'link' ? 'from a link' : 'from a scan'})</div>
          )}
          {!searching && rows.length > 0 && (
            <div className={styles.head}>
              <span>Recent</span>
              <button type="button" className={styles.link} onMouseDown={(e) => e.preventDefault()} onClick={() => { void clearRecent().then(() => setRecent({ searches: [], items: [] })); }}>Clear</button>
            </div>
          )}

          <div id={listId} role="listbox" aria-label="Search results">
            {!searching && rows.map((r, i) => (
              <div key={r.id} id={`${uid}-${r.id}`} role="option" aria-selected={i === active} className={`${styles.row} ${i === active ? styles.active : ''}`}
                onMouseDown={(e) => e.preventDefault()} onClick={() => choose(r)} onMouseEnter={() => setActive(i)}>
                <span className={styles.kind}>{r.kind === 'recent-search' ? 'Search' : r.kind === 'recent-item' ? r.item.type : ''}</span>
                <span className={styles.main}>{r.kind === 'recent-search' ? r.query : r.kind === 'recent-item' ? r.item.title : ''}</span>
              </div>
            ))}

            {groupsToShow.map((g, gi) => (
              <div key={g.key} role="group" aria-label={g.label}>
                <div className={styles.head} aria-hidden="true"><span>{g.label}</span></div>
                {g.rows.map(({ row, index }) => row.kind === 'item' ? (
                  <div key={row.id} id={`${uid}-${row.id}`} role="option" aria-selected={index === active}
                    className={`${styles.row} ${index === active ? styles.active : ''}`}
                    onMouseDown={(e) => e.preventDefault()} onClick={() => choose(row)} onMouseEnter={() => setActive(index)}
                    data-testid="search-option" data-type={row.item.type}>
                    <span className={styles.main}>
                      <span className={styles.title}><Marked text={row.item.title} query={typed} /></span>
                      <span className={styles.sub}><Marked text={row.item.subtitle} query={typed} /></span>
                    </span>
                    {row.item.badge && <span className={styles.badge}>{row.item.badge}</span>}
                  </div>
                ) : row.kind === 'group-all' ? (
                  <div key={row.id} id={`${uid}-${row.id}`} role="option" aria-selected={index === active}
                    className={`${styles.row} ${styles.more} ${index === active ? styles.active : ''}`}
                    onMouseDown={(e) => e.preventDefault()} onClick={() => choose(row)} onMouseEnter={() => setActive(index)}>
                    See all {row.group.total.toLocaleString('en-US')}{row.group.capped ? '+' : ''} {row.group.label.toLowerCase()}
                  </div>
                ) : null)}
                {gi < groupsToShow.length - 1 && <div className={styles.sep} aria-hidden="true" />}
              </div>
            ))}

            {allIndex >= 0 && rows[allIndex].kind === 'all' && (
              <div id={`${uid}-all`} role="option" aria-selected={allIndex === active} className={`${styles.row} ${styles.all} ${allIndex === active ? styles.active : ''}`}
                onMouseDown={(e) => e.preventDefault()} onClick={() => openResults(typed)} onMouseEnter={() => setActive(allIndex)}>
                <span className={styles.main}>See all results for “{typed}”</span>
                <span className={styles.keys}>Shift + Enter</span>
              </div>
            )}
          </div>

          {!searching && showRecentEmpty && <div className={styles.note}>Type at least two letters, or scan a code. Press <kbd>/</kbd> from anywhere to come here.</div>}
          {!searching && !recent && <div className={styles.note}>Loading…</div>}

          {empty && (
            <div className={styles.note} data-testid="search-empty">
              Nothing found for “{typed}”.
              {otherTotal > 0 && (
                <div className={styles.other}>
                  {otherTotal} {otherTotal === 1 ? 'match' : 'matches'} in other branches
                  {selectedBranch.id !== 'all' && canViewAll && (
                    <button type="button" className={styles.link} onMouseDown={(e) => e.preventDefault()} onClick={() => setBranch('')}>Search all branches</button>
                  )}
                </div>
              )}
              <div className={styles.tips}>Try fewer words, part of a code, or the last digits of a serial number.</div>
            </div>
          )}
          {!empty && otherTotal > 0 && searching && (
            <div className={styles.other}>
              More in other branches ({otherTotal})
              {canViewAll && <button type="button" className={styles.link} onMouseDown={(e) => e.preventDefault()} onClick={() => setBranch('')}>Search all branches</button>}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
