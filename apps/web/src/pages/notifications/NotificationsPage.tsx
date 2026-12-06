import { useCallback, useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import { Tabs } from '../../components/navigation/Tabs';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { Notice, Pager, cardStyle, disabledStyle, primaryBtn, secondaryBtn, smallBtn } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { useLoad } from '../operations/opsUi';
import { Check, Loading } from '../settings/settingsUi';
import { ago, announceChange, api, AREA_LABEL, type NotificationItem, type NotificationList, type NotificationSummary, type Preferences } from './notificationsApi';

type Tab = 'all' | 'unread' | 'choices';

function Inbox({ tab, tick, onChanged }: { tab: 'all' | 'unread'; tick: number; onChanged: () => void }) {
  const navigate = useNavigate();
  const [area, setArea] = useState('');
  const [page, setPage] = useState(1);
  const [error, setError] = useState<string | null>(null);
  const summary = useLoad(() => api<NotificationSummary>('/api/notifications/summary'), 'summary', tick);
  const qs = `state=${tab}&page=${page}${area ? `&area=${area}` : ''}`;
  const list = useLoad(() => api<NotificationList>(`/api/notifications?${qs}`), qs, tick);
  useEffect(() => setPage(1), [tab, area]);

  const act = (path: string, body: unknown = {}) =>
    api(path, 'POST', body).then(() => { announceChange(); onChanged(); }).catch((e: Error) => setError(e.message));
  const open = (n: NotificationItem) => {
    void (n.readAt ? Promise.resolve() : api(`/api/notifications/${n.id}/read`, 'POST', {})).finally(() => { announceChange(); onChanged(); if (n.link) navigate(n.link); });
  };
  const s = summary.data;
  const l = list.data;
  return (
    <>
      {error && <Notice tone="error" onDismiss={() => setError(null)}>{error}</Notice>}
      <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
        <div role="group" aria-label="Filter by area" style={{ display: 'flex', gap: 6, flexWrap: 'wrap' }}>
          {[['', 'All areas'], ...(s?.areas ?? []).map((a) => [a, AREA_LABEL[a] ?? a])].map(([k, label]) => (
            <button key={k} type="button" aria-pressed={area === k} onClick={() => setArea(k)} style={{ ...smallBtn, background: area === k ? '#EEF3FF' : '#fff', borderColor: area === k ? '#1F5EFF' : '#D5DCE8' }}>
              {label}{k && s?.byArea[k] ? ` · ${s.byArea[k]}` : ''}
            </button>
          ))}
        </div>
        <span style={{ flex: 1 }} />
        <button type="button" style={disabledStyle(secondaryBtn, !s?.unread)} disabled={!s?.unread} onClick={() => void act('/api/notifications/read-all', area ? { area } : {})}>Mark all read</button>
      </div>
      {!l ? <Loading error={list.error} retry={() => void list.reload()} /> : l.items.length === 0 ? (
        <div style={{ ...cardStyle, alignItems: 'center', color: '#4A5A78', fontSize: 14, padding: 32 }}>{tab === 'unread' ? 'Nothing unread. You’re all caught up.' : 'No notifications yet.'}</div>
      ) : (
        <section aria-label="Notifications list" style={{ ...cardStyle, padding: 0, gap: 0 }}>
          <ul style={{ margin: 0, padding: 0, listStyle: 'none' }}>
            {l.items.map((n) => (
              <li key={n.id} style={{ display: 'flex', gap: 12, alignItems: 'flex-start', padding: '12px 16px', borderTop: '1px solid #EEF1F6', background: n.readAt ? '#fff' : '#F7FAFF' }}>
                <span aria-hidden="true" style={{ width: 8, height: 8, borderRadius: 4, marginTop: 6, background: n.readAt ? 'transparent' : '#1F5EFF', flex: 'none' }} />
                <button type="button" onClick={() => open(n)} style={{ flex: 1, minWidth: 0, textAlign: 'left', border: 0, background: 'transparent', cursor: 'pointer', padding: 0, display: 'flex', flexDirection: 'column', gap: 2, font: '400 14px Inter, sans-serif', color: '#0B1B3F' }}>
                  <span style={{ fontWeight: n.readAt ? 500 : 700 }}>{n.readAt ? '' : <span className="sr-only">Unread: </span>}{n.title}</span>
                  {n.body && <span style={{ fontSize: 13, color: '#4A5A78' }}>{n.body}</span>}
                  <span style={{ fontSize: 12, color: '#6B7A95' }}>{AREA_LABEL[n.area] ?? n.area} · {ago(n.at)}</span>
                </button>
                <span style={{ display: 'flex', gap: 6, flex: 'none' }}>
                  <button type="button" style={smallBtn} onClick={() => void act(`/api/notifications/${n.id}/${n.readAt ? 'unread' : 'read'}`)}>{n.readAt ? 'Mark unread' : 'Mark read'}</button>
                  <button type="button" style={smallBtn} aria-label={`Clear: ${n.title}`} onClick={() => void act(`/api/notifications/${n.id}/clear`)}>Clear</button>
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
      {l && <Pager page={page} pageSize={l.pageSize} total={l.total} onPage={setPage} label="notifications" />}
    </>
  );
}

function Choices({ tick }: { tick: number }) {
  const { data, error, reload } = useLoad(() => api<Preferences>('/api/notifications/preferences'), 'prefs', tick);
  const [draft, setDraft] = useState<Preferences['events'] | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (data) setDraft(data.events); }, [data]);
  if (!data || !draft) return <Loading error={error} retry={() => void reload()} />;
  const dirty = JSON.stringify(draft) !== JSON.stringify(data.events);
  const patch = (key: string, p: Partial<Preferences['events'][number]['mine']>) => setDraft(draft.map((e) => (e.key === key ? { ...e, mine: { ...e.mine, ...p } } : e)));
  const save = async () => {
    setBusy(true);
    try {
      await api('/api/notifications/preferences', 'PUT', { prefs: draft.map((e) => ({ eventKey: e.key, inApp: e.mine.inApp, email: e.mine.email, handheld: e.mine.handheld })) });
      setMsg({ tone: 'success', text: 'Your choices are saved.' });
      await reload();
    } catch (e) {
      setMsg({ tone: 'error', text: (e as Error).message });
    } finally {
      setBusy(false);
    }
  };
  const modules = [...new Set(draft.map((e) => e.module))];
  return (
    <section aria-label="My choices" style={cardStyle}>
      {msg && <Notice tone={msg.tone} onDismiss={() => setMsg(null)}>{msg.text}</Notice>}
      <p style={noteStyle}>You are told about an event only if you are one of the people it is for. Here you can turn things off for yourself. You cannot turn on something your company has switched off, and required alerts always show in the app.{!data.emailAvailable && ' Email is not set up, so no email is sent to you.'}</p>
      {modules.map((m) => (
        <div key={m} role="group" aria-label={AREA_LABEL[m] ?? m} style={{ overflowX: 'auto' }} tabIndex={0}>
          <table style={{ width: '100%', minWidth: 560, borderCollapse: 'collapse', fontSize: 13 }}>
            <caption style={{ textAlign: 'left', fontWeight: 700, color: '#4A5A78', padding: '6px 0' }}>{AREA_LABEL[m] ?? m}</caption>
            <thead><tr style={{ textAlign: 'left', fontSize: 12, color: '#4A5A78' }}><th scope="col">Event</th><th scope="col">In the app</th><th scope="col">Email</th><th scope="col">My handheld</th></tr></thead>
            <tbody>
              {draft.filter((e) => e.module === m).map((e) => (
                <tr key={e.key} style={{ borderTop: '1px solid #EEF1F6' }}>
                  <td style={{ padding: '6px 0' }}>{e.label}{e.required && <span title="Required" style={{ marginLeft: 6, fontSize: 11, color: '#6B7A95' }}>Required</span>}</td>
                  <td><Check checked={e.mine.inApp || e.required} disabled={e.required || !e.company.inApp} onChange={(v) => patch(e.key, { inApp: v })} label={`${e.label}: in the app`} /></td>
                  <td><Check checked={e.mine.email && e.company.email} disabled={!e.company.email || !data.emailAvailable} onChange={(v) => patch(e.key, { email: v })} label={`${e.label}: email`} /></td>
                  <td><Check checked={e.mine.handheld && e.company.handheld} disabled={!e.handheldOk || !e.company.handheld || !data.handheldAvailable} onChange={(v) => patch(e.key, { handheld: v })} label={`${e.label}: my handheld`} /></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      ))}
      <div style={{ display: 'flex', gap: 10 }}>
        <button type="button" style={disabledStyle(primaryBtn, !dirty || busy)} disabled={!dirty || busy} onClick={() => void save()}>{busy ? 'Saving…' : 'Save my choices'}</button>
        <button type="button" style={disabledStyle(secondaryBtn, !dirty || busy)} disabled={!dirty || busy} onClick={() => setDraft(data.events)}>Discard</button>
      </div>
    </section>
  );
}

export function NotificationsPage() {
  const [search, setSearch] = useSearchParams();
  const tab: Tab = search.get('tab') === 'unread' ? 'unread' : search.get('tab') === 'choices' ? 'choices' : 'all';
  const [tick, setTick] = useState(0);
  const changed = useCallback(() => setTick((n) => n + 1), []);
  useEffect(() => {
    const t = setInterval(() => { if (document.visibilityState === 'visible') setTick((n) => n + 1); }, 30_000);
    return () => clearInterval(t);
  }, []);
  const summary = useLoad(() => api<NotificationSummary>('/api/notifications/summary'), 'tabs', tick);
  return (
    <AppShell>
      <PageHeader module="settings" breadcrumbs={[{ label: 'Notifications' }]} title="Notifications" hideSampleLabel />
      <Tabs
        ariaLabel="Notification views" module="settings" activeId={tab}
        onChange={(id) => setSearch(id === 'all' ? {} : { tab: id }, { replace: true })}
        tabs={[{ id: 'all', label: 'All' }, { id: 'unread', label: 'Unread', count: summary.data?.unread || undefined, countTone: 'module' }, { id: 'choices', label: 'My choices' }]}
      />
      {tab === 'choices' ? <Choices tick={tick} /> : <Inbox tab={tab} tick={tick} onChanged={changed} />}
    </AppShell>
  );
}
