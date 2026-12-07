import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { uploadFile } from '../operations/operationsApi';
import { auditsJson, fmtDay, fmtWhen, STATUS_LABEL, type AuditsLookups, type TaskDetail } from './auditsApi';
import { disabledStyle, inputStyle, labelStyle, Notice, ProgressBar, secondaryBtn, smallBtn, StatusBadge, primaryBtn } from './auditsUi';

export function TaskDetailModal({
  taskId,
  lookups,
  onClose,
  onChanged,
}: {
  taskId: string | null;
  lookups: AuditsLookups | null;
  onClose: () => void;
  onChanged: () => void;
}) {
  const [task, setTask] = useState<TaskDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [mode, setMode] = useState<null | 'edit' | 'cancel'>(null);
  const [due, setDue] = useState('');
  const [assignee, setAssignee] = useState('');
  const [device, setDevice] = useState('');
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState('');
  const [noteEdit, setNoteEdit] = useState(false);
  const canPlan = lookups?.permissions.plan ?? false;

  useEffect(() => {
    if (!taskId) return;
    setTask(null);
    setError(null);
    setNotice(null);
    setMode(null);
    auditsJson<TaskDetail>(`/api/audits/tasks/${taskId}`)
      .then((t) => {
        setTask(t);
        setDue(t.dueDate);
        setAssignee(t.assignedUserId ?? '');
        setDevice(t.assignedDeviceId ?? '');
        setNote(t.note ?? '');
        setNoteEdit(false);
      })
      .catch((err) => {
        if (!(err instanceof SessionExpiredError)) setError((err as Error).message);
      });
  }, [taskId]);

  async function run(fn: () => Promise<unknown>, msg: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      setNotice(msg);
      setMode(null);
      onChanged();
      if (taskId) setTask(await auditsJson<TaskDetail>(`/api/audits/tasks/${taskId}`));
    } catch (err) {
      if (!(err instanceof SessionExpiredError)) setError((err as Error).message);
    } finally {
      setBusy(false);
    }
  }

  const editable = task && !['approved', 'cancelled'].includes(task.status);
  const devices = (lookups?.devices ?? []).filter((d) => !task || lookups?.locations.find((l) => l.id === task.locationId)?.branchId === d.branchId);

  return (
    <ModalWindow
      open={taskId !== null}
      onClose={onClose}
      module="audits"
      width={640}
      title={task ? task.locationLabel.split(' › ').slice(-1)[0] : 'Audit task'}
      subtitle={task ? `${task.taskCode} · ${task.locationLabel}` : undefined}
      footer={
        <div style={{ display: 'flex', gap: 8, justifyContent: 'space-between', flexWrap: 'wrap', width: '100%' }}>
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {canPlan && editable && mode === null && (
              <>
                <button type="button" style={smallBtn} onClick={() => setMode('edit')}>
                  Reassign / change due
                </button>
                {task?.status === 'not_started' && (
                  <button type="button" style={smallBtn} onClick={() => setMode('cancel')}>
                    Cancel task
                  </button>
                )}
              </>
            )}
            {canPlan && task && ['re_audit', 'approved'].includes(task.status) && mode === null && (
              <button
                type="button"
                style={smallBtn}
                disabled={busy}
                onClick={() => void run(() => auditsJson(`/api/audits/tasks/${task.id}/re-audit`, { body: {} }), 'Re-audit task created for tomorrow.')}
              >
                Create re-audit
              </button>
            )}
          </div>
          <button type="button" style={secondaryBtn} onClick={onClose}>
            Close
          </button>
        </div>
      }
    >
      {error && <Notice tone="error">{error}</Notice>}
      {notice && <Notice onDismiss={() => setNotice(null)}>{notice}</Notice>}
      {!task ? (
        <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>Loading…</p>
      ) : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <StatusBadge status={task.status} overdue={task.overdue} />
            <span style={{ fontSize: 13, color: '#4A5A78' }}>
              {task.planName ?? (task.reAuditOfTaskId ? 'Re-audit' : 'Spot check')} · due {fmtDay(task.dueDate)} · {task.expected.toLocaleString('en-US')} expected
            </span>
          </div>
          <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: 'auto 1fr', gap: '6px 14px', fontSize: 13 }}>
            <dt style={{ color: '#6B7A95' }}>Branch</dt>
            <dd style={{ margin: 0 }}>{task.branchName}</dd>
            <dt style={{ color: '#6B7A95' }}>Assigned</dt>
            <dd style={{ margin: 0 }}>{[task.assignedLabel ?? task.assignedTeam, task.deviceName].filter(Boolean).join(' · ') || 'Unassigned (any auditor in the branch)'}</dd>
            <dt style={{ color: '#6B7A95' }}>Progress</dt>
            <dd style={{ margin: 0, display: 'flex', alignItems: 'center', gap: 8 }}>
              {Math.round(task.progressPct)}%
              <span style={{ flex: 1, maxWidth: 200 }}>
                <ProgressBar pct={task.progressPct} label="Task progress" />
              </span>
            </dd>
            {task.cancelReason && (
              <>
                <dt style={{ color: '#6B7A95' }}>Cancelled</dt>
                <dd style={{ margin: 0 }}>{task.cancelReason}</dd>
              </>
            )}
          </dl>
          {task.status === 'on_hold' && (
            <Notice tone="warning">On hold: the counter must resolve every Missing, Unknown and Misplaced item and confirm the final report on the handheld.</Notice>
          )}

          {mode === 'edit' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))', gap: 10 }}>
              <label style={labelStyle}>
                Due
                <input type="date" value={due} onChange={(e) => setDue(e.target.value)} style={inputStyle} />
              </label>
              <label style={labelStyle}>
                Team or person
                <select value={assignee} onChange={(e) => setAssignee(e.target.value)} style={inputStyle}>
                  <option value="">Unassigned</option>
                  {(lookups?.auditors ?? []).map((a) => (
                    <option key={a.id} value={a.id}>
                      {a.name} · {a.role}
                    </option>
                  ))}
                </select>
              </label>
              <label style={labelStyle}>
                Handheld (optional)
                <select value={device} onChange={(e) => setDevice(e.target.value)} style={inputStyle}>
                  <option value="">Any handheld</option>
                  {devices.map((d) => (
                    <option key={d.id} value={d.id}>
                      {d.name}
                    </option>
                  ))}
                </select>
              </label>
              <div style={{ gridColumn: '1 / -1', display: 'flex', gap: 8, justifyContent: 'flex-end' }}>
                <button type="button" style={secondaryBtn} onClick={() => setMode(null)}>
                  Cancel
                </button>
                <button
                  type="button"
                  style={disabledStyle(primaryBtn, busy)}
                  disabled={busy}
                  onClick={() =>
                    void run(
                      () =>
                        auditsJson(`/api/audits/tasks/${task.id}`, {
                          method: 'PATCH',
                          body: { dueDate: due, assignedUserId: assignee || null, assignedTeam: null, assignedDeviceId: device || null },
                        }),
                      'Task updated.',
                    )
                  }
                >
                  Save
                </button>
              </div>
            </div>
          )}

          {mode === 'cancel' && (
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <label style={{ ...labelStyle, flex: '1 1 240px' }}>
                Reason
                <input value={reason} onChange={(e) => setReason(e.target.value)} placeholder="e.g. Room closed for renovation" style={inputStyle} />
              </label>
              <button type="button" style={secondaryBtn} onClick={() => setMode(null)}>
                Keep task
              </button>
              <button
                type="button"
                style={disabledStyle({ ...primaryBtn, background: '#DC2626' }, busy || !reason.trim())}
                disabled={busy || !reason.trim()}
                onClick={() => void run(() => auditsJson(`/api/audits/tasks/${task.id}/cancel`, { body: { reason } }), 'Task cancelled.')}
              >
                Cancel task
              </button>
            </div>
          )}

          <div>
            <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Note for the counter</h3>
            {noteEdit ? (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <textarea value={note} maxLength={1000} rows={3} onChange={(e) => setNote(e.target.value)} placeholder="e.g. Cabinet 4 key is with the front desk." style={{ ...inputStyle, resize: 'vertical' }} aria-label="Note for the counter" />
                <div style={{ display: 'flex', gap: 8, justifyContent: 'flex-end', alignItems: 'center' }}>
                  <span style={{ fontSize: 12, color: '#6B7A95', marginRight: 'auto' }}>{note.length} / 1000 · shown on the handheld</span>
                  <button type="button" style={secondaryBtn} onClick={() => { setNote(task.note ?? ''); setNoteEdit(false); }}>Cancel</button>
                  <button type="button" style={disabledStyle(primaryBtn, busy)} disabled={busy}
                    onClick={() => void run(() => auditsJson(`/api/audits/tasks/${task.id}`, { method: 'PATCH', body: { note: note.trim() || null } }), 'Note saved.')}>Save note</button>
                </div>
              </div>
            ) : (
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-start' }}>
                <p style={{ margin: 0, fontSize: 13, color: task.note ? '#33415C' : '#6B7A95', whiteSpace: 'pre-wrap', flex: 1 }}>{task.note ?? 'No note.'}</p>
                {canPlan && !['approved', 'cancelled'].includes(task.status) && <button type="button" style={smallBtn} onClick={() => setNoteEdit(true)}>{task.note ? 'Edit' : 'Add note'}</button>}
              </div>
            )}
          </div>
          <div>
            <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Attachments</h3>
            {task.files.length === 0 && <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>No attachments.</p>}
            {task.files.map((f) => (
              <div key={f.fileId} style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, padding: '4px 0' }}>
                <button type="button" style={{ ...smallBtn, flex: 1, textAlign: 'left' }}
                  onClick={() => void apiFetch(`/api/audits/tasks/${task.id}/files/${f.fileId}`).then(async (r) => { if (!r.ok) { setError('Could not open the file.'); return; } const url = URL.createObjectURL(await r.blob()); window.open(url, '_blank', 'noopener'); setTimeout(() => URL.revokeObjectURL(url), 60_000); })}>
                  {f.name} · {f.size >= 1048576 ? `${(f.size / 1048576).toFixed(1)} MB` : `${Math.max(1, Math.round(f.size / 1024))} KB`}
                </button>
                {canPlan && !['approved', 'cancelled'].includes(task.status) && (
                  <button type="button" style={smallBtn} aria-label={`Remove ${f.name}`} disabled={busy}
                    onClick={() => void run(() => auditsJson(`/api/audits/tasks/${task.id}/files/${f.fileId}`, { method: 'DELETE' }), 'Attachment removed.')}>Remove</button>
                )}
              </div>
            ))}
            {canPlan && !['approved', 'cancelled'].includes(task.status) && task.files.length < 10 && (
              <label style={{ ...smallBtn, display: 'inline-block', marginTop: 6, cursor: busy ? 'default' : 'pointer' }}>
                Attach a file
                <input type="file" accept="image/*,application/pdf" style={{ display: 'none' }} disabled={busy}
                  onChange={(e) => { const file = e.target.files?.[0]; e.target.value = ''; if (!file) return; void run(async () => { const up = await uploadFile(file); await auditsJson(`/api/audits/tasks/${task.id}/files`, { body: { fileId: up.id } }); }, 'File attached.'); }} />
              </label>
            )}
          </div>

          <div>
            <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Timeline</h3>
            <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13, color: '#33415C' }}>
              {task.timeline.map((e) => (
                <li key={e.label}>
                  {e.label} · {fmtWhen(e.at)}
                </li>
              ))}
            </ul>
          </div>
          <div>
            <h3 style={{ margin: '0 0 6px', fontSize: 14 }}>Sessions</h3>
            {task.sessions.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>Not counted yet. Counting happens on the handheld.</p>
            ) : (
              task.sessions.map((s) => (
                <div key={s.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, fontSize: 13, padding: '6px 0', borderTop: '1px solid #EEF1F6', flexWrap: 'wrap' }}>
                  <Link to={`/audits/sessions/${s.id}`} style={{ fontWeight: 600 }}>
                    {s.code}
                  </Link>
                  <span>
                    {STATUS_LABEL[s.status] ?? s.status} · {s.found.toLocaleString('en-US')} found · {s.missing.toLocaleString('en-US')} missing
                    {s.pending > 0 ? ` · ${s.pending} pending` : ''}
                  </span>
                  <span style={{ color: '#6B7A95' }}>
                    {s.countedBy} · {fmtWhen(s.startedAt)}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </ModalWindow>
  );
}
