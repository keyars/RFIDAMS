import { apiFetch } from '../../lib/apiClient';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { MODULES, SIDEBAR_GROUPS, type ModuleKey } from '../../config/modules';
import { useBranch } from '../../context/BranchContext';
import { useAuth } from '../../context/AuthContext';
import { ModuleIcon, UiIcon } from '../icons/Icons';
import styles from './AppShell.module.css';

export interface LiveShellStats {
  missingCount: number;
  handheldsScanning: number;
  handheldsOnline: number;
  handheldsTotal: number;
  lastSyncAgo: string;
}

interface SidebarProps {
  activeModule?: ModuleKey;
  missingBadge?: string;
  shellStats?: LiveShellStats | null;
}

function isModuleActive(pathname: string, key: ModuleKey): boolean {
  if (key === 'dashboard') {
    return pathname === '/' || pathname === '/dashboard';
  }
  if (key === 'users') {
    return pathname.startsWith('/users') || pathname.startsWith('/roles');
  }
  const prefix = `/${key}`;
  return pathname === prefix || pathname.startsWith(`${prefix}/`);
}

export function Sidebar({
  activeModule,
  missingBadge,
  shellStats,
}: SidebarProps) {
  const { pathname } = useLocation();
  const { hasPermission } = useAuth();
  const { selectedBranch } = useBranch();

  // Pages that already load live stats pass them in; the others get them here and auto-refresh every 30s
  const [fetched, setFetched] = useState<LiveShellStats | null>(null);
  useEffect(() => {
    if (shellStats) return;
    let live = true;
    const load = () => {
      apiFetch(`/api/shell/stats${selectedBranch.id === 'all' ? '' : `?branch=${encodeURIComponent(selectedBranch.id)}`}`)
        .then((r) => (r.ok ? r.json() : null))
        .then((d) => {
          if (!live || !d) return;
          const secs = d.lastSyncAt ? Math.max(0, Math.round((Date.now() - new Date(d.lastSyncAt).getTime()) / 1000)) : null;
          const ago = secs === null ? 'never' : secs < 60 ? `${secs} s ago` : secs < 3600 ? `${Math.round(secs / 60)} min ago` : secs < 86400 ? `${Math.round(secs / 3600)} h ago` : `${Math.round(secs / 86400)} d ago`;
          setFetched({ ...d, lastSyncAgo: ago });
        })
        .catch(() => {});
    };
    load();
    const timer = window.setInterval(load, 30_000);
    return () => {
      live = false;
      window.clearInterval(timer);
    };
  }, [shellStats, pathname, selectedBranch.id]);

  const stats = shellStats ?? fetched;
  const resolvedMissingBadge = stats ? stats.missingCount.toLocaleString('en-US') : missingBadge;
  const scanningCount = stats?.handheldsScanning ?? 0;
  const onlineCount = stats?.handheldsOnline ?? 0;
  const totalDevices = stats?.handheldsTotal ?? 0;
  const lastSyncText = stats?.lastSyncAgo ?? '—';

  return (
    <nav aria-label="Main" className={styles.sidebar}>
      <Link to="/" className={styles.brand}>
        <span className={styles.brandTile}>
          <UiIcon name="antenna" size={20} color="#FFFFFF" />
        </span>
        <div className={styles.brandText}>
          <span className={styles.brandTitle}>RFID Asset Management</span>
          <span className={styles.brandSub}>Admin control panel</span>
        </div>
      </Link>

      {SIDEBAR_GROUPS.map((group) => {
        const visibleKeys = group.keys.filter((key) =>
          hasPermission(MODULES[key].permission),
        );
        if (visibleKeys.length === 0) return null;

        return (
          <div key={group.label} className={styles.navGroup}>
            <div className={styles.navGroupLabel}>{group.label}</div>
            {visibleKeys.map((key) => {
              const mod = MODULES[key];
              const active = activeModule
                ? activeModule === key
                : isModuleActive(pathname, key);

              return (
                <Link
                  key={key}
                  to={mod.route}
                  aria-current={active ? 'page' : undefined}
                  className={`${styles.navItem} ${
                    active ? styles.navItemActive : ''
                  }`}
                >
                  <span
                    className={styles.navIconTile}
                    style={{ background: mod.colorVar }}
                  >
                    <ModuleIcon module={key} size={16} color="#FFFFFF" />
                  </span>
                  <span className={styles.navLabel}>{mod.name}</span>
                  {mod.badgeCountKey === 'missingCount' && resolvedMissingBadge && (
                    <span className={styles.navBadge}>{resolvedMissingBadge}</span>
                  )}
                </Link>
              );
            })}
          </div>
        );
      })}

      <div className={styles.footerCard}>
        <div className={styles.footerLine}>
          <span
            className={styles.footerDot}
            aria-hidden="true"
            style={scanningCount === 0 ? { background: '#94A3B8', boxShadow: 'none' } : undefined}
          />
          <span>
            {scanningCount} {scanningCount === 1 ? 'handheld' : 'handhelds'} scanning now
          </span>
        </div>
        <div className={styles.footerSub}>
          Last sync {lastSyncText} · {onlineCount} of {totalDevices} online
        </div>
      </div>
    </nav>
  );
}
