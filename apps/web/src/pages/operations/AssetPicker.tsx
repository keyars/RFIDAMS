import { useState } from 'react';
import { inputStyle, Notice, Pager } from '../audits/auditsUi';
import { api, plural, type PickAsset } from './operationsApi';
import { subStyle, useLoad } from './opsUi';

/** Searchable list of free assets in one branch. Selection survives searching and paging. */
export function AssetPicker({ branchId, selected, onChange }: { branchId: string; selected: Map<string, string>; onChange: (next: Map<string, string>) => void }) {
  const [q, setQ] = useState('');
  const [page, setPage] = useState(1);
  const url = `/api/operations/pick-assets?${new URLSearchParams({ branchId, page: String(page), ...(q.trim() && { q: q.trim() }) })}`;
  const { data, error } = useLoad(() => api<{ assets: PickAsset[]; total: number; pageSize: number }>(url), url, 0);

  const toggle = (a: PickAsset) => {
    const next = new Map(selected);
    if (!next.delete(a.id)) next.set(a.id, a.code);
    onChange(next);
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
      <input type="search" aria-label="Search assets to add" placeholder="Search by code, name or serial" value={q} onChange={(e) => { setQ(e.target.value); setPage(1); }} style={inputStyle} />
      {error && <Notice tone="error">{error}</Notice>}
      <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid #E3E8F0', borderRadius: 10 }} tabIndex={0} role="group" aria-label="Free assets">
        {!data ? (
          <p style={{ margin: 0, padding: 12, fontSize: 13, color: '#4A5A78' }}>Loading assets…</p>
        ) : data.assets.length === 0 ? (
          <p style={{ margin: 0, padding: 12, fontSize: 13, color: '#4A5A78' }}>No free asset matches.</p>
        ) : (
          data.assets.map((a) => (
            <label key={a.id} style={{ display: 'flex', gap: 10, alignItems: 'flex-start', padding: '7px 10px', borderTop: '1px solid #EEF1F6', fontSize: 13, cursor: 'pointer' }}>
              <input type="checkbox" checked={selected.has(a.id)} onChange={() => toggle(a)} />
              <span style={{ minWidth: 0 }}>
                <strong>{a.code}</strong> {a.name}
                <span style={subStyle}>{a.location}</span>
              </span>
            </label>
          ))
        )}
      </div>
      <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 12, color: '#4A5A78' }}>
        <span>{data ? `${plural(data.total, 'free asset')} · ${selected.size} selected` : ''}</span>
        {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} label="Asset pages" />}
      </div>
    </div>
  );
}
