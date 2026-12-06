import { useEffect, useState } from 'react';
import { noteStyle } from '../devices/devicesUi';
import { useLoad } from '../operations/opsUi';
import { ago, api, type NotifyData, type NotifyEvent, type NotifyTest } from './settingsApi';
import { Notice, secondaryBtn } from '../audits/auditsUi';
import { announceChange } from '../notifications/notificationsApi';
import { Card, HistoryCard, Loading, SaveBar, useReportDirty, useSave } from './settingsUi';

const MODULE_LABEL: Record<string, string> = { missing: 'Missing', audits: 'Audits', operations: 'Operations', devices: 'Devices', users: 'Users & Roles', reports: 'Reports', settings: 'Settings', assets: 'Assets' };

export function NotificationsSection({ canManage, tick, onSaved, onDirty }: { canManage: boolean; tick: number; onSaved: (text: string) => void; onDirty: (d: boolean) => void }) {
  const [local, setLocal] = useState(0);
  const { data, error, reload } = useLoad(() => api<NotifyData>('/api/settings/notifications'), 'notifications', tick + local);
  const [rows, setRows] = useState<NotifyEvent[] | null>(null);
  const save = useSave();
  const [test, setTest] = useState<NotifyTest | null>(null);
  const [testBusy, setTestBusy] = useState(false);
  useEffect(() => { if (data) setRows(data.events); }, [data]);
  const dirty = Boolean(data && rows && JSON.stringify(rows) !== JSON.stringify(data.events));
  useReportDirty(dirty, onDirty);
  if (!data || !rows) return <Loading error={error} retry={() => void reload()} />;

  const patch = (key: string, p: Partial<NotifyEvent>) => setRows(rows.map((r) => (r.key === key ? { ...r, ...p } : r)));
  const toggleRole = (r: NotifyEvent, id: string) => patch(r.key, { recipientRoleIds: r.recipientRoleIds.includes(id) ? r.recipientRoleIds.filter((x) => x !== id) : [...r.recipientRoleIds, id] });
  const modules = [...new Set(rows.map((r) => r.module))];
  return (
    <>
      <Card title="Notifications" help="Choose how each event reaches people. The people named in the “Usually” column are always included; add roles to tell more people.">
        <div role="group" aria-label="Channel status" style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(240px, 1fr))', gap: 10 }}>
          <div style={noteStyle}><strong>In app</strong><br />Working. Shown in the bell and on the Notifications page.</div>
          <div style={noteStyle}><strong>Email</strong><br />{data.health.email.configured ? <>Working.{data.health.email.lastSentAt ? ` Last sent ${ago(data.health.email.lastSentAt)}.` : ' Nothing sent yet.'}{data.health.email.waiting ? ` ${data.health.email.waiting} waiting.` : ''}{data.health.email.failedLast7Days ? ` ${data.health.email.failedLast7Days} failed in the last 7 days${data.health.email.lastError ? `: ${data.health.email.lastError}` : ''}.` : ''}</> : 'Not set up: no mail server is configured on the server, so no email is sent. Your choices are kept.'}</div>
          <div style={noteStyle}><strong>Handheld</strong><br />Sent when the handheld syncs, for events that suit it. {data.health.handheld.lastDeliveredAt ? `Last delivered ${ago(data.health.handheld.lastDeliveredAt)}.` : 'Nothing delivered yet.'}{data.health.handheld.waiting ? ` ${data.health.handheld.waiting} waiting for a handheld.` : ''}</div>
        </div>
        {canManage && (
          <div style={{ display: 'flex', gap: 10, alignItems: 'center', flexWrap: 'wrap' }}>
            <button type="button" style={secondaryBtn} disabled={testBusy} onClick={() => { setTestBusy(true); void api<NotifyTest>('/api/settings/notifications/test', 'POST', {}).then((r) => { setTest(r); announceChange(); }).catch((e: Error) => setTest({ inApp: { ok: false, message: e.message }, email: { ok: false, message: '' } })).finally(() => setTestBusy(false)); }}>{testBusy ? 'Sending…' : 'Send me a test'}</button>
            <span style={{ fontSize: 12, color: '#6B7A95' }}>Adds a test to your bell and, if email is set up, emails you.</span>
          </div>
        )}
        {test && <Notice tone={test.inApp.ok && test.email.ok ? 'success' : 'warning'} onDismiss={() => setTest(null)}><span>{test.inApp.message}{test.email.message ? ` Email: ${test.email.message}` : ''}</span></Notice>}
        {modules.map((m) => (
          <div key={m} role="group" aria-label={MODULE_LABEL[m] ?? m} style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
            <h3 style={{ margin: '6px 0 0', fontSize: 13, color: '#4A5A78' }}>{MODULE_LABEL[m] ?? m}</h3>
            <div style={{ overflowX: 'auto' }} tabIndex={0}>
              <table style={{ width: '100%', minWidth: 640, borderCollapse: 'collapse', fontSize: 13 }}>
                <thead><tr style={{ textAlign: 'left', color: '#4A5A78', fontSize: 12 }}><th scope="col" style={{ padding: 6 }}>Event</th><th scope="col">Usually</th><th scope="col">In app</th><th scope="col">Email</th><th scope="col">Handheld</th><th scope="col">Also tell</th></tr></thead>
                <tbody>
                  {rows.filter((r) => r.module === m).map((r) => (
                    <tr key={r.key} style={{ borderTop: '1px solid #EEF1F6' }}>
                      <td style={{ padding: 6 }}>{r.label}{r.required && <span title="People cannot mute this in the app" style={{ marginLeft: 6, fontSize: 11, color: '#6B7A95' }}>Required</span>}{r.lastAt && <span style={{ display: 'block', fontSize: 11, color: '#6B7A95' }}>Last sent {ago(r.lastAt)}</span>}</td>
                      <td style={{ color: '#6B7A95' }}>{r.who}</td>
                      <td><input type="checkbox" aria-label={`${r.label}: in app`} checked={r.inApp} disabled={!canManage} onChange={(e) => patch(r.key, { inApp: e.target.checked })} /></td>
                      <td><input type="checkbox" aria-label={`${r.label}: email${data.emailAvailable ? '' : ' (not set up)'}`} checked={r.email} disabled={!canManage || !data.emailAvailable} title={data.emailAvailable ? undefined : 'Email is not set up'} onChange={(e) => patch(r.key, { email: e.target.checked })} /></td>
                      <td><input type="checkbox" aria-label={`${r.label}: handheld${r.handheldOk ? '' : ' (not offered)'}`} checked={r.handheld} disabled={!canManage || !r.handheldOk} title={r.handheldOk ? undefined : 'This event is not sent to handhelds'} onChange={(e) => patch(r.key, { handheld: e.target.checked })} /></td>
                      <td>
                        <details>
                          <summary style={{ cursor: 'pointer', fontSize: 12 }}>{r.recipientRoleIds.length ? `${r.recipientRoleIds.length} role${r.recipientRoleIds.length === 1 ? '' : 's'}` : 'No extra roles'}</summary>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 4, padding: '6px 0' }}>
                            {data.roles.map((ro) => (
                              <label key={ro.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 12 }}>
                                <input type="checkbox" checked={r.recipientRoleIds.includes(ro.id)} disabled={!canManage} onChange={() => toggleRole(r, ro.id)} />{ro.name}
                              </label>
                            ))}
                          </div>
                        </details>
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          </div>
        ))}
        <SaveBar dirty={dirty} busy={save.busy} error={save.error} canManage={canManage} onSave={() => void save.run(() => api('/api/settings/notifications', 'PUT', { rules: rows.map((r) => ({ eventKey: r.key, email: r.email, inApp: r.inApp, handheld: r.handheld, recipientRoleIds: r.recipientRoleIds })) }), () => { setLocal((n) => n + 1); onSaved('Notification choices saved.'); })} onDiscard={() => setRows(data.events)} />
      </Card>
      <HistoryCard sections={['notifications']} tick={tick + local} />
    </>
  );
}
