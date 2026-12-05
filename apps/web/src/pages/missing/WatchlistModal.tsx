import { useEffect, useMemo, useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { useAuth } from '../../context/AuthContext';
import { inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn, disabledStyle } from '../audits/auditsUi';
import { api, dateLabel, num, type MissingOptions, type WatchFilter, type Watchlist } from './missingApi';
import { RED } from './missingUi';

interface Props {
  options: MissingOptions;
  selectedAssetIds: string[];
  editing: Watchlist | null;
  onClose: () => void;
  onSaved: (message: string) => void;
}

const KEEP = 'keep';

export function WatchlistModal({ options, selectedAssetIds, editing, onClose, onSaved }: Props) {
  const { user } = useAuth();
  const assetIds = editing?.mode === 'assets' ? Array.from(new Set([...editing.assetIds, ...selectedAssetIds])) : selectedAssetIds;
  const f = editing?.filter ?? {};
  const [name, setName] = useState(editing?.name ?? '');
  const [mode, setMode] = useState<'assets' | 'filter'>(editing?.mode ?? (selectedAssetIds.length > 0 ? 'assets' : 'filter'));
  const [filter, setFilter] = useState({
    branchId: f.branchIds?.[0] ?? '',
    locationId: f.locationIds?.[0] ?? '',
    categoryId: f.categoryIds?.[0] ?? '',
    subCategoryId: f.subCategoryIds?.[0] ?? '',
    manufacturerId: f.manufacturerIds?.[0] ?? '',
    minValue: f.minBookValue?.toString() ?? '',
    maxValue: f.maxBookValue?.toString() ?? '',
    minDays: f.minDaysMissing?.toString() ?? '',
    customKey: Object.keys(f.custom ?? {})[0] ?? '',
    customValue: String(Object.values(f.custom ?? {})[0] ?? ''),
  });
  const multiPush = (editing?.pushBranchIds.length ?? 0) > 1;
  const [push, setPush] = useState(multiPush ? KEEP : editing?.pushBranchIds[0] ?? '');
  const [stop, setStop] = useState(editing ? (editing.stopAfter && editing.status === 'Active' ? KEEP : editing.stopAfter ? String(options.settings.defaultWatchDays) : '') : String(options.settings.defaultWatchDays));
  const me = user?.id ?? '';
  const [alert, setAlert] = useState(() => {
    if (!editing) return 'both';
    const mine = editing.alertUserIds.includes(me);
    return mine && editing.alertBranchManager ? 'both' : mine ? 'me' : editing.alertBranchManager ? 'manager' : 'none';
  });
  const [also, setAlso] = useState(editing?.alertUserIds.find((u) => u !== me) ?? '');
  const [preview, setPreview] = useState<{ assets: number; handhelds: number } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const body = useMemo(() => {
    // Keep extra values of a multi-select filter unless this field was changed
    const pick = (value: string, existing?: string[]) => (value === '' ? [] : existing?.[0] === value ? existing : [value]);
    const out: WatchFilter = {
      branchIds: pick(filter.branchId, f.branchIds),
      locationIds: pick(filter.locationId, f.locationIds),
      categoryIds: pick(filter.categoryId, f.categoryIds),
      subCategoryIds: pick(filter.subCategoryId, f.subCategoryIds),
      manufacturerIds: pick(filter.manufacturerId, f.manufacturerIds),
      minBookValue: filter.minValue ? Number(filter.minValue) : null,
      maxBookValue: filter.maxValue ? Number(filter.maxValue) : null,
      minDaysMissing: filter.minDays ? Number(filter.minDays) : null,
    };
    if (filter.customKey && filter.customValue.trim()) out.custom = { [filter.customKey]: filter.customValue.trim() };
    const alertUsers = [...(alert === 'both' || alert === 'me' ? [me] : []), ...(also ? [also] : [])].filter(Boolean);
    return {
      name: name.trim(),
      mode,
      assetIds: mode === 'assets' ? assetIds : [],
      filter: mode === 'filter' ? out : undefined,
      pushBranchIds: push === KEEP ? editing!.pushBranchIds : push ? [push] : [],
      stopAfter: stop === KEEP ? editing!.stopAfter : null,
      stopAfterDays: stop && stop !== KEEP ? Number(stop) : null,
      alertUserIds: Array.from(new Set(alertUsers)),
      alertBranchManager: alert === 'both' || alert === 'manager',
    };
  }, [name, mode, filter, push, stop, alert, also, me, assetIds.join(), editing]); // eslint-disable-line react-hooks/exhaustive-deps

  const previewKey = JSON.stringify([body.mode, body.assetIds, body.filter, body.pushBranchIds]);
  useEffect(() => {
    const t = setTimeout(() => {
      api<{ assets: number; handhelds: number }>('/api/missing/watchlists/preview', 'POST', { ...body, name: 'preview' })
        .then(setPreview)
        .catch(() => setPreview(null));
    }, 300);
    return () => clearTimeout(t);
  }, [previewKey]); // eslint-disable-line react-hooks/exhaustive-deps

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const r = await api<{ assets: number }>(editing ? `/api/missing/watchlists/${editing.id}` : '/api/missing/watchlists', editing ? 'PUT' : 'POST', body);
      onSaved(`Watchlist "${body.name}" ${editing ? 'saved' : 'created'}: ${num(r.assets)} asset(s) now, handhelds check it on their next sync.`);
    } catch (e) {
      setError((e as Error).message);
      setBusy(false);
    }
  };

  const set = (k: keyof typeof filter, v: string) => setFilter((s) => ({ ...s, [k]: v }));
  const select = (label: string, k: keyof typeof filter, items: Array<{ id: string; name: string }>, all: string) => (
    <label style={labelStyle}>
      {label}
      <select value={filter[k]} onChange={(e) => set(k, e.target.value)} style={inputStyle}>
        <option value="">{all}</option>
        {items.map((i) => (
          <option key={i.id} value={i.id}>{i.name}</option>
        ))}
      </select>
    </label>
  );
  const dayChoices = Array.from(new Set([7, options.settings.defaultWatchDays, 90])).sort((a, b) => a - b);
  const radio = (value: 'assets' | 'filter', label: string, disabled = false) => (
    <label style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '10px 12px', border: mode === value ? `2px solid ${RED}` : '1px solid #D5DCE8', borderRadius: 10, background: mode === value ? '#FDF6F6' : '#FFFFFF', fontSize: 14, cursor: disabled ? 'not-allowed' : 'pointer', opacity: disabled ? 0.55 : 1 }}>
      <input type="radio" name="watch-mode" checked={mode === value} disabled={disabled} onChange={() => setMode(value)} />
      {label}
    </label>
  );
  const invalid = name.trim().length < 2 || (mode === 'assets' && assetIds.length === 0);
  const grid = { display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 } as const;

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="missing"
      title={editing ? 'Edit watchlist' : 'New watchlist'}
      subtitle="Every handheld scan checks the list"
      width={580}
      topOffset={60}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button type="button" style={disabledStyle(primaryBtn, invalid || busy)} disabled={invalid || busy} onClick={() => void submit()}>
            {editing ? 'Save and push to handhelds' : 'Create and push to handhelds'}
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <label style={labelStyle}>
          Name
          <input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} style={inputStyle} />
        </label>
        <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Which assets</legend>
          {radio('assets', assetIds.length > 0 ? `The ${num(assetIds.length)} selected asset${assetIds.length === 1 ? '' : 's'}` : 'Selected assets (select them in the Workbench first)', assetIds.length === 0)}
          {radio('filter', 'Every missing asset matching a filter (updates itself)')}
        </fieldset>
        {mode === 'filter' && (
          <div style={{ ...grid, padding: 12, borderRadius: 10, background: '#F7F9FC' }}>
            {select('Branch', 'branchId', options.branches, options.scopeAll ? 'Any branch' : 'All my branches')}
            {select('Location', 'locationId', options.locations.filter((l) => !filter.branchId || l.branchId === filter.branchId).map((l) => ({ id: l.id, name: `${'· '.repeat(Math.max(0, l.depth - 1))}${l.name}` })), 'Any location')}
            {select('Category', 'categoryId', options.categories, 'Any category')}
            {select('Sub-category', 'subCategoryId', options.subCategories.filter((s) => !filter.categoryId || s.categoryId === filter.categoryId), 'Any sub-category')}
            {select('Manufacturer', 'manufacturerId', options.manufacturers, 'Any manufacturer')}
            <label style={labelStyle}>Missing for at least (days)<input type="number" min={0} value={filter.minDays} onChange={(e) => set('minDays', e.target.value)} style={inputStyle} /></label>
            <label style={labelStyle}>Value from ({options.currency})<input type="number" min={0} value={filter.minValue} onChange={(e) => set('minValue', e.target.value)} style={inputStyle} /></label>
            <label style={labelStyle}>Value up to ({options.currency})<input type="number" min={0} value={filter.maxValue} onChange={(e) => set('maxValue', e.target.value)} style={inputStyle} /></label>
            {options.customFields.length > 0 && (
              <>
                {select('Custom field', 'customKey', options.customFields.map((c) => ({ id: c.key, name: c.label })), 'None')}
                <label style={labelStyle}>Custom field value<input value={filter.customValue} disabled={!filter.customKey} onChange={(e) => set('customValue', e.target.value)} style={inputStyle} /></label>
              </>
            )}
          </div>
        )}
        <div style={grid}>
          <label style={labelStyle}>
            Push to handhelds in
            <select value={push} onChange={(e) => setPush(e.target.value)} style={inputStyle}>
              {multiPush && <option value={KEEP}>{editing!.pushBranchIds.length} branches (current)</option>}
              <option value="">{options.scopeAll ? 'All branches' : 'All my branches'} ({options.allDevices} handhelds)</option>
              {options.branches.map((b) => (
                <option key={b.id} value={b.id}>{b.name} ({b.devices} handhelds)</option>
              ))}
            </select>
          </label>
          <label style={labelStyle}>
            Stop watching after
            <select value={stop} onChange={(e) => setStop(e.target.value)} style={inputStyle}>
              {editing?.stopAfter && editing.status === 'Active' && <option value={KEEP}>{dateLabel(editing.stopAfter)} (current)</option>}
              {dayChoices.map((d) => (
                <option key={d} value={d}>{d} days</option>
              ))}
              <option value="">Until found</option>
            </select>
          </label>
          <label style={labelStyle}>
            Alert when found
            <select value={alert} onChange={(e) => setAlert(e.target.value)} style={inputStyle}>
              <option value="both">Me and the location&apos;s Branch Manager</option>
              <option value="me">Only me</option>
              <option value="manager">Only the Branch Manager</option>
              <option value="none">Nobody</option>
            </select>
          </label>
          <label style={labelStyle}>
            Also alert
            <select value={also} onChange={(e) => setAlso(e.target.value)} style={inputStyle}>
              <option value="">No one else</option>
              {options.users.filter((u) => u.id !== me).map((u) => (
                <option key={u.id} value={u.id}>{u.name} · {u.role}</option>
              ))}
            </select>
          </label>
        </div>
        <div role="status" style={{ padding: '10px 12px', borderRadius: 10, background: '#EAF7EF', color: '#126B34', fontSize: 13 }}>
          {preview ? <strong>{num(preview.assets)} asset(s) now · {preview.handhelds} handheld(s). </strong> : null}
          Any scan on any handheld (audit, tagging, move, find) checks this list. The person scanning sees a quiet &quot;watchlist item found&quot; note. Alerts are shown in the app.
        </div>
      </div>
    </ModalWindow>
  );
}
