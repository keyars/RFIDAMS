import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ModuleIcon } from '../../components/icons/Icons';
import { cardStyle, dangerOutlineBtn, disabledStyle, h2Style, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { useLoad, useSubmit } from '../operations/opsUi';
import { ago, api, plural, shortDate, sizeGb, type ActivityItem, type DeviceDetail, type DeviceSummary } from './devicesApi';
import { cardGrid, INDIGO, INDIGO_TINT, noteStyle, Pill, STATE } from './devicesUi';
import { DisableWipeModal } from './DisableWipeModal';
import { EditDeviceModal } from './EditDeviceModal';
import { EnrolModal } from './EnrolModal';
import { SettingsFields } from './SettingsFields';

const MODULE_DOT: Record<string, string> = { audits: '#16A34A', devices: INDIGO, tags: '#7C3AED', missing: '#DC2626', operations: '#EA580C', auth: '#0284C7' };

export function HandheldDetailView({ id, summary, tick, onChanged }: { id: string; summary: DeviceSummary; tick: number; onChanged: (message: string) => void }) {
  const device = useLoad(() => api<DeviceDetail>(`/api/devices/${id}`), id, tick);
  const activity = useLoad(() => api<{ items: ActivityItem[] }>(`/api/devices/${id}/activity`), `activity:${id}`, tick);
  const [modal, setModal] = useState<'disable' | 'edit' | 'qr' | null>(null);
  const action = useSubmit();
  const d = device.data;

  if (device.error) return <ErrorBanner message={device.error} onRetry={() => void device.reload()} />;
  if (!d) return <><CardSkeleton lines={3} /><CardSkeleton lines={6} /></>;

  const changed = (message: string) => {
    setModal(null);
    onChanged(message);
    void device.reload();
    void activity.reload();
  };
  const act = (path: string, message: string, body: unknown = {}) =>
    void action.run(async () => {
      await api(`/api/devices/${id}/${path}`, 'POST', body);
      changed(message);
      // useSubmit stays busy after success so a closing window cannot be sent twice; this page stays open
      window.setTimeout(action.reset, 0);
    });

  const state = STATE[d.state];
  const removed = d.state === 'wiped';
  const facts = [
    `Chainway ${d.model}`,
    d.osVersion && (d.osVersion.startsWith('Android') ? d.osVersion : `Android ${d.osVersion}`),
    d.readerFirmware && `Reader ${d.readerFirmware}`,
    `Serial ${d.serialNumber}`,
    d.branch,
    d.approvedAt && `Enrolled ${shortDate(d.approvedAt)}${d.approvedBy ? ` by ${d.approvedBy}` : ''}`,
  ].filter(Boolean);

  const stats = [
    { label: 'Battery', value: d.battery === null ? '—' : `${d.battery}%`, sub: d.charging ? 'Charging' : d.batteryHours ? `About ${d.batteryHours} h of scanning left` : `Reported ${ago(d.lastSeenAt)}` },
    { label: 'Waiting to sync', value: plural(d.pending, 'scan'), sub: d.lastSyncAt ? `Last upload ${ago(d.lastSyncAt)}` : 'No upload yet' },
    {
      label: 'Storage',
      value: d.storageUsed !== null && d.storageTotal !== null ? `${sizeGb(d.storageUsed)} / ${sizeGb(d.storageTotal)} GB` : '—',
      sub: d.storageUsed === null ? 'Not reported yet' : 'Used on the handheld',
    },
    { label: 'App version', value: d.appVersion ?? '—', sub: d.outdated ? 'A newer version is available' : d.isPilot ? 'In the pilot group' : 'Up to date' },
  ];

  return (
    <>
      <Link to="/devices/handhelds" style={{ fontSize: 13, fontWeight: 700, color: '#1F5EFF', textDecoration: 'none' }}>← All handhelds</Link>

      <section style={{ ...cardStyle, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 16 }}>
        <span aria-hidden="true" style={{ width: 56, height: 56, borderRadius: 12, background: INDIGO_TINT, display: 'grid', placeItems: 'center' }}>
          <ModuleIcon module="devices" size={26} color={INDIGO} />
        </span>
        <div style={{ flex: '1 1 320px', minWidth: 0 }}>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 style={{ ...h2Style, fontSize: 20 }}>{d.name}</h2>
            <Pill tone={state.tone} dot>{state.label}{d.activity ? ` · ${d.activity} running` : ''}</Pill>
            {d.user && <span style={{ fontSize: 12, color: '#4A5A78' }}>{d.user} signed in</span>}
          </div>
          <p style={{ margin: '4px 0 0', fontSize: 13, color: '#4A5A78' }}>{facts.join(' · ')}</p>
          {d.state === 'disabled' && d.reason && <p style={{ margin: '4px 0 0', fontSize: 13, color: '#A61B1B' }}>Disabled: {d.reason}</p>}
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {summary.can.enrol && d.state !== 'pending' && (
            <button type="button" style={primaryBtn} onClick={() => setModal('qr')}>
              QR / One-Time Code
            </button>
          )}
          {summary.can.manage && !removed && d.state !== 'pending' && (
            <>
              <button type="button" style={secondaryBtn} onClick={() => setModal('edit')}>Edit</button>
              {d.user && <button type="button" style={disabledStyle(secondaryBtn, action.busy)} disabled={action.busy} onClick={() => act('sign-out', `${d.user} was signed out of ${d.name}.`)}>Sign user out</button>}
              {d.state === 'disabled' && <button type="button" style={disabledStyle(secondaryBtn, action.busy)} disabled={action.busy} onClick={() => act('enable', `${d.name} is enabled again.`)}>Enable</button>}
              {!d.wipeRequest && <button type="button" style={dangerOutlineBtn} onClick={() => setModal('disable')}>{d.state === 'disabled' ? 'Wipe' : 'Disable or wipe'}</button>}
              <button
                type="button"
                style={disabledStyle(dangerOutlineBtn, action.busy)}
                disabled={action.busy}
                onClick={() => {
                  if (window.confirm(`Remove ${d.name}? It will be revoked and can be re-enrolled with a new code.`)) {
                    void act('remove', `${d.name} was removed.`);
                  }
                }}
              >
                Remove
              </button>
            </>
          )}
          {summary.can.enrol && d.state === 'pending' && (
            <>
              <button type="button" style={disabledStyle(dangerOutlineBtn, action.busy)} disabled={action.busy} onClick={() => act('reject', `${d.name} was rejected.`)}>Reject</button>
              <button type="button" style={disabledStyle(primaryBtn, action.busy)} disabled={action.busy} onClick={() => act('approve', `${d.name} is approved. Users can now sign in on it.`)}>Approve</button>
            </>
          )}
        </div>
      </section>

      {action.error && <Notice tone="error">{action.error}</Notice>}

      {d.wipeRequest && !removed && (
        <Notice tone="warning">
          {d.wipeRequest.approved ? (
            <span>Wipe approved. The handheld erases its data the next time it contacts the server.</span>
          ) : (
            <>
              <span>{d.wipeRequest.by} asked to wipe this handheld{d.wipeRequest.reason ? `: ${d.wipeRequest.reason}` : '.'} {d.wipeRequest.mine ? 'Another person must approve it.' : ''}</span>
              {summary.can.wipe && !d.wipeRequest.mine && (
                <>
                  <button type="button" style={secondaryBtn} disabled={action.busy} onClick={() => act('wipe-decision', 'Wipe rejected. The handheld stays disabled.', { decision: 'rejected' })}>Reject wipe</button>
                  <button type="button" style={primaryBtn} disabled={action.busy} onClick={() => act('wipe-decision', 'Wipe approved.', { decision: 'approved' })}>Approve wipe</button>
                </>
              )}
              {summary.can.manage && <button type="button" style={secondaryBtn} disabled={action.busy} onClick={() => act('wipe-withdraw', 'Wipe request withdrawn.')}>Withdraw request</button>}
            </>
          )}
        </Notice>
      )}

      <div style={cardGrid}>
        {stats.map((s) => (
          <div key={s.label} style={{ ...cardStyle, gap: 4, padding: 16 }}>
            <span style={{ fontSize: 13, color: '#4A5A78' }}>{s.label}</span>
            <span className="tabular-nums" style={{ fontSize: 22, fontWeight: 800 }}>{s.value}</span>
            <span style={{ fontSize: 12, color: '#5B6B88' }}>{s.sub}</span>
          </div>
        ))}
      </div>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'stretch' }}>
        <SettingsCard key={`${d.id}:${d.settingsVersion}`} device={d} summary={summary} canEdit={summary.can.manage && !removed} onSaved={changed} />
        <section style={{ ...cardStyle, flex: '1 1 340px' }}>
          <h2 style={h2Style}>Recent activity on this handheld</h2>
          {activity.error ? (
            <ErrorBanner message={activity.error} onRetry={() => void activity.reload()} />
          ) : !activity.data ? (
            <CardSkeleton lines={4} />
          ) : activity.data.items.length === 0 ? (
            <p style={noteStyle}>Nothing has been recorded for this handheld yet.</p>
          ) : (
            <ul style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column' }}>
              {activity.data.items.map((a) => (
                <li key={a.id} style={{ display: 'flex', gap: 10, padding: '10px 0', borderTop: '1px solid #EEF1F6' }}>
                  <span aria-hidden="true" style={{ width: 8, height: 8, marginTop: 5, borderRadius: 999, flex: 'none', background: MODULE_DOT[a.module] ?? '#475569' }} />
                  <span style={{ minWidth: 0 }}>
                    <span style={{ display: 'block', fontSize: 13 }}>{a.text}</span>
                    <span style={{ fontSize: 12, color: '#5B6B88' }}>{ago(a.at)}{a.by ? ` · ${a.by}` : ''}</span>
                  </span>
                </li>
              ))}
            </ul>
          )}
        </section>
      </div>

      {modal === 'disable' && <DisableWipeModal device={d} canWipeOnly={d.state === 'disabled'} onClose={() => setModal(null)} onDone={changed} />}
      {modal === 'edit' && <EditDeviceModal device={d} summary={summary} onClose={() => setModal(null)} onDone={changed} />}
      {modal === 'qr' && (
        <EnrolModal
          summary={summary}
          defaultBranchId={d.branchId}
          initialDevice={{ id: d.id, name: d.name, branchId: d.branchId, profileId: d.profileId }}
          autoCreate
          onClose={() => setModal(null)}
          onChanged={changed}
        />
      )}
    </>
  );
}

/** Mounted again whenever the stored settings version changes, so the form never holds stale values. */
function SettingsCard({ device, summary, canEdit, onSaved }: { device: DeviceDetail; summary: DeviceSummary; canEdit: boolean; onSaved: (message: string) => void }) {
  const [settings, setSettings] = useState(device.settings);
  const save = useSubmit();
  const dirty = JSON.stringify(settings) !== JSON.stringify(device.settings);
  const send = (next: typeof settings | null, message: string) =>
    void save.run(async () => {
      await api(`/api/devices/${device.id}/settings`, 'PUT', { settings: next, version: device.settingsVersion });
      onSaved(message);
    });

  return (
    <section style={{ ...cardStyle, flex: '1 1 380px' }}>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'baseline', gap: 8, flexWrap: 'wrap' }}>
        <h2 style={h2Style}>Remote settings</h2>
        <span style={{ fontSize: 12, color: '#5B6B88' }}>{device.settingsApplied ? 'In use on the handheld' : 'Applied at next sync'}</span>
      </div>
      <p style={{ margin: 0, fontSize: 12, color: '#5B6B88' }}>
        Profile: {device.profile ?? 'none'}{device.changed.length ? ` · ${plural(device.changed.length, 'setting')} changed for this handheld` : ''}
      </p>
      {save.error && <Notice tone="error">{save.error}</Notice>}
      <SettingsFields value={settings} onChange={setSettings} options={device.options} branches={summary.branches} ownBranchId={device.branchId} disabled={!canEdit} />
      {canEdit && (
        <div style={{ display: 'flex', justifyContent: 'flex-end', gap: 8, flexWrap: 'wrap' }}>
          {device.changed.length > 0 && <button type="button" style={disabledStyle(secondaryBtn, save.busy)} disabled={save.busy} onClick={() => send(null, `${device.name} uses its profile settings again.`)}>Use profile settings</button>}
          <button type="button" style={disabledStyle(primaryBtn, !dirty || save.busy)} disabled={!dirty || save.busy} onClick={() => send(settings, `Settings saved. ${device.name} picks them up at its next sync.`)}>Save settings</button>
        </div>
      )}
    </section>
  );
}
