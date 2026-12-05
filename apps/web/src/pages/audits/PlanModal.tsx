import { useEffect, useMemo, useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { SessionExpiredError } from '../../lib/apiClient';
import { auditsJson, DOW_LABELS, type AuditsLookups, type PlanInput, type PlanPreview } from './auditsApi';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn } from './auditsUi';

const TYPES: Array<{ value: PlanInput['type']; label: string; hint: string }> = [
  { value: 'cycle_count', label: 'Cycle count', hint: 'Rotate through every location on a cycle' },
  { value: 'scheduled', label: 'Scheduled', hint: 'Fixed frequency, e.g. weekly high-value rooms' },
  { value: 'full', label: 'Full', hint: 'Every location once, all branches together' },
  { value: 'spot', label: 'Spot', hint: 'One-off check of chosen locations' },
];

function todayIso() {
  const d = new Date();
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-${String(d.getDate()).padStart(2, '0')}`;
}

const EMPTY: PlanInput = {
  name: '',
  type: 'cycle_count',
  locationIds: [],
  categoryIds: [],
  coverEveryDays: 30,
  weighting: 'none',
  workingDays: [1, 2, 3, 4, 5],
  splitLargeLocations: true,
  splitThreshold: 3000,
  requiresApproval: true,
  tolerancePct: 1,
  freezeMoves: false,
  assigneeUserId: null,
  assigneeTeam: null,
  deviceId: null,
  startsOn: todayIso(),
  endsOn: null,
};

export function PlanModal({
  open,
  planId,
  lookups,
  onClose,
  onSaved,
}: {
  open: boolean;
  planId: string | null;
  lookups: AuditsLookups | null;
  onClose: () => void;
  onSaved: (msg: string) => void;
}) {
  const [form, setForm] = useState<PlanInput>(EMPTY);
  const [locFilter, setLocFilter] = useState('');
  const [preview, setPreview] = useState<PlanPreview | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open) return;
    setError(null);
    setPreview(null);
    setLocFilter('');
    if (planId) {
      auditsJson<PlanInput & { id: string }>(`/api/audits/plans/${planId}`)
        .then((p) =>
          setForm({
            ...EMPTY,
            ...p,
            coverEveryDays: p.coverEveryDays ?? 30,
            tolerancePct: p.tolerancePct ?? 1,
            splitThreshold: p.splitThreshold ?? 3000,
          }),
        )
        .catch((err) => {
          if (!(err instanceof SessionExpiredError)) setError((err as Error).message);
        });
    } else setForm({ ...EMPTY, startsOn: todayIso() });
  }, [open, planId]);

  // Live preview
  useEffect(() => {
    if (!open || form.locationIds.length === 0 || form.name.trim().length < 2) {
      setPreview(null);
      return;
    }
    const t = window.setTimeout(() => {
      auditsJson<PlanPreview>('/api/audits/plans/preview', { body: form })
        .then(setPreview)
        .catch(() => setPreview(null));
    }, 400);
    return () => window.clearTimeout(t);
  }, [open, form]);

  const locations = useMemo(() => {
    const q = locFilter.trim().toLowerCase();
    return (lookups?.locations ?? []).filter((l) => !q || l.name.toLowerCase().includes(q) || l.branchName.toLowerCase().includes(q));
  }, [lookups, locFilter]);
  const totalAssets = useMemo(() => (lookups?.locations ?? []).filter((l) => l.depth === 1).reduce((s, l) => s + l.assets, 0), [lookups]);

  const set = <K extends keyof PlanInput>(k: K, v: PlanInput[K]) => setForm((f) => ({ ...f, [k]: v }));
  const toggleIn = (k: 'locationIds' | 'categoryIds', id: string) =>
    setForm((f) => ({ ...f, [k]: f[k].includes(id) ? f[k].filter((x) => x !== id) : [...f[k], id] }));
  const cycle = form.type === 'cycle_count' || form.type === 'scheduled';
  const valid = form.name.trim().length >= 2 && form.locationIds.length > 0 && form.workingDays.length > 0;

  async function save() {
    if (!valid || busy) return;
    setBusy(true);
    setError(null);
    try {
      const body = { ...form, coverEveryDays: cycle ? form.coverEveryDays : null };
      const r = planId
        ? await auditsJson<{ tasksCreated: number }>(`/api/audits/plans/${planId}`, { method: 'PUT', body })
        : await auditsJson<{ code: string; tasksCreated: number }>('/api/audits/plans', { body });
      onSaved(
        planId
          ? `Saved ${form.name}. Future tasks were regenerated (${r.tasksCreated} for the next 14 days); started tasks were not touched.`
          : `Created ${'code' in r ? r.code : ''} ${form.name} with ${r.tasksCreated} task(s) for the next 14 days.`,
      );
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <ModalWindow
      open={open}
      onClose={onClose}
      module="audits"
      width={820}
      title={planId ? 'Edit audit plan' : 'New audit plan'}
      subtitle="Tasks are generated automatically and counted on the handheld."
      footer={
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" style={secondaryBtn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" style={disabledStyle(primaryBtn, !valid || busy)} disabled={!valid || busy} onClick={() => void save()}>
            {busy ? 'Saving…' : planId ? 'Save plan' : 'Create plan'}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <label style={labelStyle}>
          Plan name
          <input value={form.name} onChange={(e) => set('name', e.target.value)} placeholder="e.g. Monthly cycle count · Dubai HQ" style={inputStyle} />
        </label>
        <fieldset style={{ margin: 0, padding: 0, border: 0 }}>
          <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Type</legend>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
            {TYPES.map((t) => (
              <label
                key={t.value}
                style={{
                  display: 'flex',
                  gap: 8,
                  padding: 10,
                  borderRadius: 10,
                  border: form.type === t.value ? '2px solid #16A34A' : '1px solid #D5DCE8',
                  background: form.type === t.value ? '#F0FDF4' : '#FFFFFF',
                  cursor: 'pointer',
                  fontSize: 13,
                }}
              >
                <input type="radio" name="planType" checked={form.type === t.value} onChange={() => set('type', t.value)} />
                <span>
                  <strong>{t.label}</strong>
                  <span style={{ display: 'block', fontSize: 12, color: '#6B7A95' }}>{t.hint}</span>
                </span>
              </label>
            ))}
          </div>
        </fieldset>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(300px, 1fr))', gap: 14 }}>
          <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
              Locations · {form.locationIds.length === 0 ? `All branches (${totalAssets.toLocaleString('en-US')}) — choose below` : `${form.locationIds.length} selected`}
            </legend>
            <input type="search" aria-label="Filter locations" value={locFilter} onChange={(e) => setLocFilter(e.target.value)} placeholder="Filter locations…" style={inputStyle} />
            <div style={{ maxHeight: 210, overflow: 'auto', border: '1px solid #EEF1F6', borderRadius: 10, padding: 6 }}>
              {locations.map((l) => (
                <label key={l.id} style={{ display: 'flex', alignItems: 'center', gap: 6, fontSize: 13, padding: '3px 4px', paddingLeft: 4 + (l.depth - 1) * 14 }}>
                  <input type="checkbox" checked={form.locationIds.includes(l.id)} onChange={() => toggleIn('locationIds', l.id)} />
                  <span style={{ flex: 1, minWidth: 0, overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                    {l.name}
                    {l.depth === 1 ? '' : <span style={{ color: '#6B7A95' }}> · {l.branchName}</span>}
                  </span>
                  <span className="tabular-nums" style={{ color: '#6B7A95', fontSize: 12 }}>
                    {l.assets.toLocaleString('en-US')}
                  </span>
                </label>
              ))}
            </div>
          </fieldset>
          <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 6, minWidth: 0 }}>
            <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>
              Categories · {form.categoryIds.length === 0 ? 'All categories' : `${form.categoryIds.length} selected`}
            </legend>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {(lookups?.categories ?? []).map((c) => {
                const on = form.categoryIds.includes(c.id);
                return (
                  <button
                    key={c.id}
                    type="button"
                    aria-pressed={on}
                    onClick={() => toggleIn('categoryIds', c.id)}
                    style={{
                      height: 30,
                      padding: '0 10px',
                      borderRadius: 999,
                      border: on ? '1.5px solid #16A34A' : '1px solid #D5DCE8',
                      background: on ? '#F0FDF4' : '#FFFFFF',
                      color: on ? '#126B34' : '#33415C',
                      font: '600 12px Inter, sans-serif',
                      cursor: 'pointer',
                    }}
                  >
                    {c.name}
                  </button>
                );
              })}
            </div>
            {preview && (
              <div style={{ marginTop: 8, padding: 12, borderRadius: 10, background: '#F0FDF4', color: '#14532D', fontSize: 13 }} role="status" aria-label="Plan preview">
                <strong>
                  {preview.targets.toLocaleString('en-US')} location(s) · {preview.assets.toLocaleString('en-US')} assets
                </strong>
                <div>
                  {cycle
                    ? `About ${preview.tasksInHorizon} tasks per ${form.coverEveryDays ?? 30} days, ~${preview.perWorkingDay} per working day.`
                    : `${preview.tasksInHorizon} task(s) on ${form.startsOn}.`}
                </div>
                {preview.sample.length > 0 && (
                  <div style={{ fontSize: 12, marginTop: 4, color: '#166534' }}>
                    e.g. {preview.sample.map((s) => `${s.location} (${s.assets})`).join(', ')}
                  </div>
                )}
              </div>
            )}
          </fieldset>
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
          {cycle && (
            <label style={labelStyle}>
              Cover every location every (days)
              <input
                type="number"
                min={1}
                max={730}
                value={form.coverEveryDays ?? 30}
                onChange={(e) => set('coverEveryDays', Math.max(1, Number(e.target.value) || 1))}
                style={inputStyle}
              />
            </label>
          )}
          <label style={labelStyle}>
            Weighting
            <select value={form.weighting} onChange={(e) => set('weighting', e.target.value as PlanInput['weighting'])} style={inputStyle}>
              <option value="none">None (oldest audit first)</option>
              <option value="value">By value</option>
              <option value="category_risk">By risk (missing history)</option>
            </select>
          </label>
          <label style={labelStyle}>
            Starts on
            <input type="date" value={form.startsOn} onChange={(e) => set('startsOn', e.target.value)} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            Ends on (optional)
            <input type="date" value={form.endsOn ?? ''} onChange={(e) => set('endsOn', e.target.value || null)} style={inputStyle} />
          </label>
        </div>

        <fieldset style={{ margin: 0, padding: 0, border: 0 }}>
          <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Working days</legend>
          <div style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
            {DOW_LABELS.map((d, i) => {
              const v = i + 1;
              const on = form.workingDays.includes(v);
              return (
                <button
                  key={d}
                  type="button"
                  aria-pressed={on}
                  onClick={() => set('workingDays', on ? form.workingDays.filter((x) => x !== v) : [...form.workingDays, v].sort())}
                  style={{
                    width: 46,
                    height: 32,
                    borderRadius: 8,
                    border: on ? '1.5px solid #16A34A' : '1px solid #D5DCE8',
                    background: on ? '#F0FDF4' : '#FFFFFF',
                    color: on ? '#126B34' : '#33415C',
                    font: '600 12px Inter, sans-serif',
                    cursor: 'pointer',
                  }}
                >
                  {d}
                </button>
              );
            })}
          </div>
        </fieldset>

        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(190px, 1fr))', gap: 10 }}>
          <label style={labelStyle}>
            Assign to
            <select value={form.assigneeUserId ?? ''} onChange={(e) => set('assigneeUserId', e.target.value || null)} style={inputStyle}>
              <option value="">Team name / unassigned</option>
              {(lookups?.auditors ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {a.role}
                </option>
              ))}
            </select>
          </label>
          {!form.assigneeUserId && (
            <label style={labelStyle}>
              Team or person
              <input list="plan-teams" value={form.assigneeTeam ?? ''} onChange={(e) => set('assigneeTeam', e.target.value || null)} placeholder="e.g. Auditor team A" style={inputStyle} />
              <datalist id="plan-teams">
                {(lookups?.teams ?? []).map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </label>
          )}
          <label style={labelStyle}>
            Handheld (optional)
            <select value={form.deviceId ?? ''} onChange={(e) => set('deviceId', e.target.value || null)} style={inputStyle}>
              <option value="">Any handheld</option>
              {(lookups?.devices ?? []).map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label style={labelStyle}>
            Tolerance % (missing allowed)
            <input type="number" min={0} max={100} step={0.1} value={form.tolerancePct ?? 0} onChange={(e) => set('tolerancePct', Number(e.target.value))} style={inputStyle} />
          </label>
        </div>

        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 18, fontSize: 13 }}>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={form.splitLargeLocations} onChange={(e) => set('splitLargeLocations', e.target.checked)} />
            Split large locations over
            <input
              type="number"
              aria-label="Split threshold (assets)"
              min={50}
              value={form.splitThreshold ?? 3000}
              disabled={!form.splitLargeLocations}
              onChange={(e) => set('splitThreshold', Number(e.target.value) || 3000)}
              style={{ ...inputStyle, width: 90, height: 32 }}
            />
            assets into rooms
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={form.requiresApproval} onChange={(e) => set('requiresApproval', e.target.checked)} />
            Requires approval
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={form.freezeMoves} onChange={(e) => set('freezeMoves', e.target.checked)} />
            Freeze moves during audit
          </label>
        </div>
        {!form.requiresApproval && (
          <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
            Audits with missing items within {form.tolerancePct ?? 0}% are approved automatically when the counter confirms the report. Others go to To review.
          </p>
        )}
      </div>
    </ModalWindow>
  );
}
