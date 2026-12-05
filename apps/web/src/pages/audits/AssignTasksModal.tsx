import { useEffect, useMemo, useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { SessionExpiredError } from '../../lib/apiClient';
import { auditsJson, fmtDay, type AuditsLookups, type TasksResponse } from './auditsApi';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn, tdStyle, thStyle } from './auditsUi';

export function AssignTasksModal({
  open,
  lookups,
  preselected,
  branchId,
  onClose,
  onDone,
}: {
  open: boolean;
  lookups: AuditsLookups | null;
  preselected: string[];
  branchId: string | null;
  onClose: () => void;
  onDone: (msg: string) => void;
}) {
  const [planId, setPlanId] = useState('');
  const [from, setFrom] = useState('');
  const [to, setTo] = useState('');
  const [unassignedOnly, setUnassignedOnly] = useState(true);
  const [tasks, setTasks] = useState<TasksResponse | null>(null);
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [who, setWho] = useState('');
  const [team, setTeam] = useState('');
  const [device, setDevice] = useState('');
  const [due, setDue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setSelected(new Set(preselected));
    setUnassignedOnly(preselected.length === 0);
    setError(null);
  }, [open, preselected]);

  useEffect(() => {
    if (!open) return;
    const qs = new URLSearchParams({ status: 'open', pageSize: '200' });
    if (planId) qs.set('planId', planId);
    if (from) qs.set('from', from);
    if (to) qs.set('to', to);
    if (branchId) qs.set('branch', branchId);
    if (unassignedOnly) qs.set('unassigned', 'true');
    auditsJson<TasksResponse>(`/api/audits/tasks?${qs.toString()}`)
      .then(setTasks)
      .catch((err) => {
        if (!(err instanceof SessionExpiredError)) setError((err as Error).message);
      });
  }, [open, planId, from, to, unassignedOnly, branchId]);

  const items = tasks?.items ?? [];
  const allChecked = items.length > 0 && items.every((i) => selected.has(i.id));
  const devices = useMemo(() => (lookups?.devices ?? []).filter((d) => !branchId || d.branchId === branchId), [lookups, branchId]);
  const canSave = selected.size > 0 && (who || team.trim() || device || due);

  async function save() {
    if (!canSave || busy) return;
    setBusy(true);
    setError(null);
    try {
      const body: Record<string, unknown> = { taskIds: Array.from(selected) };
      if (who || team.trim()) {
        body.assignedUserId = who || null;
        body.assignedTeam = who ? null : team.trim() || null;
      }
      if (device) body.assignedDeviceId = device;
      if (due) body.dueDate = due;
      const r = await auditsJson<{ updated: number }>('/api/audits/tasks/assign', { body });
      onDone(`Assigned ${r.updated} task(s). They now show on the handheld task list.`);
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
      width={760}
      title="Assign tasks"
      subtitle="Pick tasks, then choose who counts them and on which handheld."
      footer={
        <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
          <button type="button" style={secondaryBtn} onClick={onClose}>
            Cancel
          </button>
          <button type="button" style={disabledStyle(primaryBtn, !canSave || busy)} disabled={!canSave || busy} onClick={() => void save()}>
            {busy ? 'Assigning…' : `Assign ${selected.size} task${selected.size === 1 ? '' : 's'}`}
          </button>
        </div>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))', gap: 10 }}>
          <label style={labelStyle}>
            Plan
            <select value={planId} onChange={(e) => setPlanId(e.target.value)} style={inputStyle}>
              <option value="">All plans</option>
              {(lookups?.plans ?? []).map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name}
                </option>
              ))}
            </select>
          </label>
          <label style={labelStyle}>
            From
            <input type="date" value={from} onChange={(e) => setFrom(e.target.value)} style={inputStyle} />
          </label>
          <label style={labelStyle}>
            To
            <input type="date" value={to} onChange={(e) => setTo(e.target.value)} style={inputStyle} />
          </label>
          <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, marginTop: 18 }}>
            <input type="checkbox" checked={unassignedOnly} onChange={(e) => setUnassignedOnly(e.target.checked)} />
            Unassigned only
          </label>
        </div>
        <div style={{ maxHeight: 260, overflow: 'auto', border: '1px solid #EEF1F6', borderRadius: 10 }}>
          <table style={{ width: '100%', borderCollapse: 'collapse' }}>
            <thead>
              <tr>
                <th style={{ ...thStyle, width: 32 }}>
                  <input
                    type="checkbox"
                    aria-label="Select all listed tasks"
                    checked={allChecked}
                    onChange={(e) =>
                      setSelected((prev) => {
                        const next = new Set(prev);
                        for (const i of items) {
                          if (e.target.checked) next.add(i.id);
                          else next.delete(i.id);
                        }
                        return next;
                      })
                    }
                  />
                </th>
                <th style={thStyle}>Location</th>
                <th style={thStyle}>Due</th>
                <th style={thStyle}>Assigned</th>
              </tr>
            </thead>
            <tbody>
              {items.map((t) => (
                <tr key={t.id}>
                  <td style={tdStyle}>
                    <input
                      type="checkbox"
                      aria-label={`Select ${t.locationName}`}
                      checked={selected.has(t.id)}
                      onChange={() =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (next.has(t.id)) next.delete(t.id);
                          else next.add(t.id);
                          return next;
                        })
                      }
                    />
                  </td>
                  <td style={tdStyle}>
                    {t.locationName} <span style={{ color: '#6B7A95', fontSize: 12 }}>· {t.branchName}</span>
                  </td>
                  <td style={{ ...tdStyle, color: t.overdue ? '#A61B1B' : undefined }}>{fmtDay(t.dueDate)}</td>
                  <td style={tdStyle}>{t.assignedLabel}</td>
                </tr>
              ))}
              {items.length === 0 && (
                <tr>
                  <td colSpan={4} style={{ ...tdStyle, color: '#6B7A95' }}>
                    No open tasks match.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
          <label style={labelStyle}>
            Team or person
            <select value={who} onChange={(e) => setWho(e.target.value)} style={inputStyle}>
              <option value="">— Team name below —</option>
              {(lookups?.auditors ?? []).map((a) => (
                <option key={a.id} value={a.id}>
                  {a.name} · {a.role}
                </option>
              ))}
            </select>
          </label>
          {!who && (
            <label style={labelStyle}>
              Team name
              <input list="audit-teams" value={team} onChange={(e) => setTeam(e.target.value)} placeholder="e.g. Auditor team A" style={inputStyle} />
              <datalist id="audit-teams">
                {(lookups?.teams ?? []).map((t) => (
                  <option key={t} value={t} />
                ))}
              </datalist>
            </label>
          )}
          <label style={labelStyle}>
            Handheld (optional)
            <select value={device} onChange={(e) => setDevice(e.target.value)} style={inputStyle}>
              <option value="">Keep current</option>
              {devices.map((d) => (
                <option key={d.id} value={d.id}>
                  {d.name}
                </option>
              ))}
            </select>
          </label>
          <label style={labelStyle}>
            Due
            <input type="date" value={due} onChange={(e) => setDue(e.target.value)} style={inputStyle} />
          </label>
        </div>
      </div>
    </ModalWindow>
  );
}
