import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { ago, announceChange, api, AREA_LABEL, countLabel, NOTIFICATIONS_CHANGED, type NotificationList, type NotificationSummary } from '../../pages/notifications/notificationsApi';
import { UiIcon } from '../icons/Icons';
import { IconButton } from '../primitives/Button';
import styles from './AppShell.module.css';

const REFRESH_MS = 30_000;

/** The bell: real unread count, the latest few, read on click. Reloads every 30 seconds while the tab is visible. */
export function NotificationsBell() {
  const navigate = useNavigate();
  const [open, setOpen] = useState(false);
  const [unread, setUnread] = useState(0);
  const [list, setList] = useState<NotificationList | null>(null);
  const [error, setError] = useState<string | null>(null);
  const box = useRef<HTMLDivElement>(null);

  const loadCount = useCallback(() => api<NotificationSummary>('/api/notifications/summary').then((s) => setUnread(s.unread)).catch(() => undefined), []);
  const loadList = useCallback(
    () => api<NotificationList>('/api/notifications?pageSize=8').then((l) => { setList(l); setUnread(l.unread); setError(null); }).catch((e: Error) => setError(e.message)),
    [],
  );

  useEffect(() => {
    void loadCount();
    const t = setInterval(() => { if (document.visibilityState === 'visible') { void loadCount(); if (open) void loadList(); } }, REFRESH_MS);
    const changed = () => { void loadCount(); if (open) void loadList(); };
    window.addEventListener(NOTIFICATIONS_CHANGED, changed);
    return () => { clearInterval(t); window.removeEventListener(NOTIFICATIONS_CHANGED, changed); };
  }, [loadCount, loadList, open]);

  useEffect(() => {
    const out = (e: MouseEvent) => { if (box.current && !box.current.contains(e.target as Node)) setOpen(false); };
    const esc = (e: KeyboardEvent) => { if (e.key === 'Escape' && open) { setOpen(false); box.current?.querySelector('button')?.focus(); } };
    document.addEventListener('mousedown', out);
    document.addEventListener('keydown', esc);
    return () => { document.removeEventListener('mousedown', out); document.removeEventListener('keydown', esc); };
  }, [open]);

  const toggle = () => { const next = !open; setOpen(next); if (next) void loadList(); };
  const openItem = (id: string, link: string | null, wasRead: boolean) => {
    setOpen(false);
    void (wasRead ? Promise.resolve() : api(`/api/notifications/${id}/read`, 'POST', {})).finally(() => { announceChange(); if (link) navigate(link); });
  };
  const readAll = () => void api('/api/notifications/read-all', 'POST', {}).then(() => { announceChange(); void loadList(); });

  return (
    <div ref={box} style={{ position: 'relative' }}>
      <IconButton style={{ position: 'relative' }} aria-label={unread ? `Notifications, ${countLabel(unread)} unread` : 'Notifications'} aria-expanded={open} aria-haspopup="dialog" onClick={toggle}>
        <UiIcon name="bell" size={18} color="var(--c-text)" />
        {unread > 0 && (
          <span aria-hidden="true" style={{ position: 'absolute', top: -4, right: -4, minWidth: 16, height: 16, padding: '0 4px', borderRadius: 8, background: '#DC2626', color: '#fff', fontSize: 10, fontWeight: 700, display: 'flex', alignItems: 'center', justifyContent: 'center' }}>{countLabel(unread)}</span>
        )}
      </IconButton>
      {open && (
        <div className={styles.popover} role="dialog" aria-label="Notifications" style={{ width: 360 }}>
          <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
            <span className={styles.popoverTitle}>Notifications{unread ? ` (${countLabel(unread)})` : ''}</span>
            {unread > 0 && <button type="button" onClick={readAll} style={{ border: 0, background: 'transparent', color: 'var(--c-primary)', fontWeight: 600, fontSize: 12, cursor: 'pointer' }}>Mark all read</button>}
          </div>
          {error ? (
            <p role="alert" style={{ margin: 0, fontSize: 13, color: '#9B1C1C' }}>Could not load notifications. <button type="button" onClick={() => void loadList()} style={{ border: 0, background: 'transparent', color: 'var(--c-primary)', cursor: 'pointer', fontWeight: 600 }}>Try again</button></p>
          ) : !list ? (
            <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }} aria-busy="true">Loading…</p>
          ) : list.items.length === 0 ? (
            <p style={{ margin: 0, fontSize: 13, color: '#6B7A95' }}>You’re all caught up.</p>
          ) : (
            <ul style={{ margin: 0, padding: 0, listStyle: 'none', display: 'flex', flexDirection: 'column', gap: 2, maxHeight: 360, overflowY: 'auto' }}>
              {list.items.map((n) => (
                <li key={n.id}>
                  <button type="button" onClick={() => openItem(n.id, n.link, Boolean(n.readAt))} style={{ width: '100%', textAlign: 'left', border: 0, background: n.readAt ? 'transparent' : '#F3F7FF', borderRadius: 8, padding: '8px 10px', cursor: 'pointer', display: 'flex', flexDirection: 'column', gap: 2, font: '400 13px Inter, sans-serif', color: '#0B1B3F' }}>
                    <span style={{ display: 'flex', gap: 6, alignItems: 'center', fontWeight: n.readAt ? 500 : 700 }}>
                      {!n.readAt && <span aria-label="Unread" role="img" style={{ width: 8, height: 8, borderRadius: 4, background: '#1F5EFF', flex: 'none' }} />}
                      {n.title}
                    </span>
                    {n.body && <span style={{ fontSize: 12, color: '#4A5A78' }}>{n.body}</span>}
                    <span style={{ fontSize: 11, color: '#6B7A95' }}>{AREA_LABEL[n.area] ?? n.area} · {ago(n.at)}</span>
                  </button>
                </li>
              ))}
            </ul>
          )}
          <Link to="/notifications" onClick={() => setOpen(false)} style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-primary)', textDecoration: 'underline' }}>See all</Link>
        </div>
      )}
    </div>
  );
}
