import { useEffect, useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { dangerOutlineBtn, disabledStyle, inputStyle, Notice, primaryBtn, secondaryBtn, smallBtn, thStyle, tdStyle } from '../audits/auditsUi';
import { noteStyle, Pill } from '../devices/devicesUi';
import { TableCard, useLoad, useSubmit } from '../operations/opsUi';
import { ago, api, bytes, download, when, type DataInfo, type RetentionImpact, type RetentionSettings, type SettingsAll } from './settingsApi';
import { Card, Field, grid, HistoryCard, Loading, NumberInput, SaveBar, useDraft, useReportDirty, useSave } from './settingsUi';

function RetentionCard({ all, onSaved, onDirty }: { all: SettingsAll; onSaved: (t: string) => void; onDirty: (d: boolean) => void }) {
  const { draft, set, reset, dirty } = useDraft<RetentionSettings>(all.retention, all.retention.version);
  useReportDirty(dirty, onDirty);
  const save = useSave();
  const [confirm, setConfirm] = useState<RetentionImpact | null>(null);
  const [typed, setTyped] = useState('');
  const can = all.can.manage;
  const cur = all.retention;
  const shorter = draft.activityLogMonths < cur.activityLogMonths || draft.scanReadsMonths < cur.scanReadsMonths || draft.exportsDays < cur.exportsDays;
  const valid = draft.activityLogMonths >= 12 && draft.scanReadsMonths >= 3 && draft.exportsDays >= 1;
  const commit = (confirmed: boolean) => void save.run(() => api('/api/settings/retention', 'PUT', { ...draft, confirm: confirmed }), () => { setConfirm(null); setTyped(''); onSaved('Retention saved.'); });
  const start = () => {
    if (!shorter) return commit(false);
    void api<RetentionImpact>(`/api/settings/retention-impact?activityLogMonths=${draft.activityLogMonths}&scanReadsMonths=${draft.scanReadsMonths}&exportsDays=${draft.exportsDays}`).then(setConfirm).catch((e: Error) => window.alert(e.message));
  };
  return (
    <Card title="How long data is kept" help="Older data is moved to an archive by a daily clean-up. The activity log chain stays intact.">
      <div style={grid}>
        <Field label="Activity log (months)" hint="At least 12."><NumberInput label="Activity log months" value={draft.activityLogMonths} min={12} max={240} disabled={!can} onChange={(n) => set({ activityLogMonths: n })} /></Field>
        <Field label="Raw handheld scans (months)" hint="Every tag read during audits."><NumberInput label="Raw scan months" value={draft.scanReadsMonths} min={3} max={120} disabled={!can} onChange={(n) => set({ scanReadsMonths: n })} /></Field>
        <Field label="Export files (days)" hint="Files ready to download."><NumberInput label="Export file days" value={draft.exportsDays} min={1} max={30} disabled={!can} onChange={(n) => set({ exportsDays: n })} /></Field>
      </div>
      <SaveBar dirty={dirty && valid} busy={save.busy} error={confirm ? null : save.error} canManage={can} onSave={start} onDiscard={() => { reset(); save.clear(); }} />
      {confirm && (
        <ModalWindow open destructive onClose={() => setConfirm(null)} module="settings" title="Keep data for less time?" subtitle="This moves older data out of the live tables."
          footer={<><button type="button" style={secondaryBtn} onClick={() => setConfirm(null)}>Cancel</button><button type="button" style={disabledStyle({ ...primaryBtn, background: '#B42318' }, typed !== 'SHORTEN' || save.busy)} disabled={typed !== 'SHORTEN' || save.busy} onClick={() => commit(true)}>{save.busy ? 'Saving…' : 'Shorten'}</button></>}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 10, fontSize: 14 }}>
            <p style={{ margin: 0 }}>At the next daily clean-up this will archive {confirm.activityLogMonthsToArchive} month{confirm.activityLogMonthsToArchive === 1 ? '' : 's'} of the activity log, {confirm.scanReadMonthsToArchive} month{confirm.scanReadMonthsToArchive === 1 ? '' : 's'} of scans, and remove {confirm.exportFilesToRemove} export file{confirm.exportFilesToRemove === 1 ? '' : 's'}.</p>
            <Field label="Type SHORTEN to confirm"><input style={inputStyle} value={typed} onChange={(e) => setTyped(e.target.value)} autoFocus /></Field>
            {save.error && <div role="alert" style={{ color: '#B42318', fontSize: 13 }}>{save.error}</div>}
          </div>
        </ModalWindow>
      )}
    </Card>
  );
}

function RestoreWindow({ onClose, onDone }: { onClose: () => void; onDone: () => void }) {
  const [when_, setWhen] = useState('');
  const [reason, setReason] = useState('');
  const send = useSubmit();
  const ok = when_ !== '' && new Date(when_).getTime() < Date.now() && reason.trim().length >= 10;
  return (
    <ModalWindow open destructive onClose={onClose} module="settings" title="Ask for a restore" subtitle="A second administrator must approve it."
      footer={<><button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button><button type="button" style={disabledStyle(primaryBtn, !ok || send.busy)} disabled={!ok || send.busy} onClick={() => void send.run(async () => { await api('/api/restore-requests', 'POST', { restoreTo: new Date(when_).toISOString(), reason: reason.trim() }); onDone(); })}>{send.busy ? 'Sending…' : 'Send request'}</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <Field label="Restore the database to"><input type="datetime-local" style={inputStyle} value={when_} max={new Date().toISOString().slice(0, 16)} onChange={(e) => setWhen(e.target.value)} /></Field>
        <Field label="Why" hint="At least 10 characters."><textarea style={{ ...inputStyle, height: 80, padding: 10 }} value={reason} onChange={(e) => setReason(e.target.value)} /></Field>
        <p style={noteStyle}>This records and approves the request. The restore itself is carried out by whoever runs the database; the app does not restore anything.</p>
        {send.error && <div role="alert" style={{ color: '#B42318', fontSize: 13 }}>{send.error}</div>}
      </div>
    </ModalWindow>
  );
}

export function DataSection({ all, tick, onSaved, onDirty }: { all: SettingsAll; tick: number; onSaved: (t: string) => void; onDirty: (d: boolean) => void }) {
  const [local, setLocal] = useState(0);
  const data = useLoad(() => api<DataInfo>('/api/settings/data'), 'data', tick + local);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [restoring, setRestoring] = useState(false);
  const d = data.data;
  const building = d?.exports.some((e) => e.status === 'queued' || e.status === 'running');
  useEffect(() => {
    if (!building) return;
    const t = setInterval(() => setLocal((n) => n + 1), 3000);
    return () => clearInterval(t);
  }, [building]);
  const act = (fn: () => Promise<unknown>, text: string) => fn().then(() => { setLocal((n) => n + 1); setMsg({ tone: 'success', text }); }).catch((e: Error) => setMsg({ tone: 'error', text: e.message }));

  if (!d) return <Loading error={data.error} retry={() => void data.reload()} />;
  const open = d.restores.find((r) => r.status === 'requested');
  return (
    <>
      {msg && <Notice tone={msg.tone} onDismiss={() => setMsg(null)}>{msg.text}</Notice>}
      <RetentionCard all={all} onSaved={(t) => { setLocal((n) => n + 1); onSaved(t); }} onDirty={onDirty} />

      <Card title="Export all company data" help="A zip of CSV files, one per table. Secrets such as password hashes are left out." actions={all.can.manage && <button type="button" style={primaryBtn} disabled={building} onClick={() => void act(() => api('/api/settings/export-all', 'POST', {}), 'Export started. It appears below when ready.')}>{building ? 'Building…' : 'Make an export'}</button>}>
        {d.exports.length === 0 ? <p style={noteStyle}>No exports yet.</p> : (
          <TableCard label="Export list" minWidth={620}>
            <thead><tr><th scope="col" style={thStyle}>Made</th><th scope="col" style={thStyle}>By</th><th scope="col" style={thStyle}>Status</th><th scope="col" style={thStyle}>Size</th><th scope="col" style={thStyle}><span className="sr-only">Download</span></th></tr></thead>
            <tbody>{d.exports.map((e) => (
              <tr key={e.id}>
                <td style={tdStyle}>{when(e.at)}</td><td style={tdStyle}>{e.by ?? '—'}</td>
                <td style={tdStyle}>{e.status === 'completed' ? <Pill tone="green">Ready{e.expiresAt ? ` until ${when(e.expiresAt)}` : ''}</Pill> : e.status === 'failed' ? <Pill tone="red">Failed</Pill> : <Pill tone="amber">Building…</Pill>}{e.error && <span style={{ display: 'block', fontSize: 12, color: '#B42318' }}>{e.error}</span>}</td>
                <td style={tdStyle}>{bytes(e.size)}</td>
                <td style={tdStyle}>{e.status === 'completed' && all.can.manage && <button type="button" style={smallBtn} onClick={() => download(`/api/settings/exports/${e.id}/download`, e.name ?? 'company-data.zip').catch((x: Error) => setMsg({ tone: 'error', text: x.message }))}>Download</button>}</td>
              </tr>
            ))}</tbody>
          </TableCard>
        )}
      </Card>

      <Card title="Backups" help="Reported by the system that runs your database backups.">
        {d.backup ? (
          <p style={{ margin: 0, fontSize: 14 }}>Last backup {ago(d.backup.at)} · {d.backup.ok ? <Pill tone="green">Succeeded</Pill> : <Pill tone="red">Failed</Pill>} · {bytes(d.backup.size)}{d.backup.note ? ` · ${d.backup.note}` : ''}</p>
        ) : <p style={noteStyle}>No backup job is configured, so there is nothing to report. Set one up on the database server and have it report here.</p>}
      </Card>

      <Card title="Restore" help="For a serious problem only. Two administrators must agree." actions={all.can.restore && !open && <button type="button" style={dangerOutlineBtn} onClick={() => setRestoring(true)}>Ask for a restore</button>}>
        {d.restores.length === 0 ? <p style={noteStyle}>No restore requests.</p> : (
          <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 10 }}>
            {d.restores.map((r) => (
              <li key={r.id} style={{ border: '1px solid #EEF1F6', borderRadius: 10, padding: 10, display: 'flex', flexDirection: 'column', gap: 4, fontSize: 13 }}>
                <span><strong>Restore to {when(r.restoreTo)}</strong> · <Pill tone={r.status === 'approved' ? 'green' : r.status === 'requested' ? 'amber' : 'grey'}>{r.status === 'requested' ? 'Waiting for a second administrator' : r.status === 'approved' ? 'Approved' : r.status === 'rejected' ? 'Rejected or cancelled' : r.status}</Pill></span>
                <span>{r.reason}</span>
                <span style={{ color: '#6B7A95' }}>Asked by {r.requestedBy}, {ago(r.at)}{r.approvedBy ? ` · decided by ${r.approvedBy}` : ''}{r.note ? ` · ${r.note}` : ''}</span>
                {r.status === 'requested' && all.can.restore && (
                  <span style={{ display: 'flex', gap: 8 }}>
                    {r.mine ? <button type="button" style={smallBtn} onClick={() => void act(() => api(`/api/restore-requests/${r.id}/cancel`, 'POST', {}), 'Request cancelled.')}>Cancel request</button> : (<>
                      <button type="button" style={smallBtn} onClick={() => void act(() => api(`/api/restore-requests/${r.id}/approve`, 'POST', {}), 'Approved. Whoever runs the database can now carry it out.')}>Approve</button>
                      <button type="button" style={dangerOutlineBtn} onClick={() => void act(() => api(`/api/restore-requests/${r.id}/reject`, 'POST', {}), 'Rejected.')}>Reject</button>
                    </>)}
                  </span>
                )}
              </li>
            ))}
          </ul>
        )}
      </Card>
      <HistoryCard sections={['data']} tick={tick + local} />
      {restoring && <RestoreWindow onClose={() => setRestoring(false)} onDone={() => { setRestoring(false); setLocal((n) => n + 1); setMsg({ tone: 'success', text: 'Request sent. A second administrator can now approve it.' }); }} />}
    </>
  );
}
