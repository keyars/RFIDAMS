import { apiFetch } from '../../lib/apiClient';
import { useEffect, useState } from 'react';
import { Link, useLocation } from 'react-router-dom';
import { MODULES, SIDEBAR_GROUPS, type ModuleKey } from '../../config/modules';
import { useBranch } from '../../context/BranchContext';
import { useAuth } from '../../context/AuthContext';
import { getOrgMonogram } from '../../config/industryPresets';
import { AdeebBrandLockup } from '../brand/AdeebBrand';
import { ModuleIcon } from '../icons/Icons';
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
  collapsed?: boolean;
  onToggleCollapse?: () => void;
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
  collapsed = false,
  onToggleCollapse,
}: SidebarProps) {
  const { pathname } = useLocation();
  const { hasPermission, user } = useAuth();
  const { selectedBranch } = useBranch();
  const orgName = user?.companyName || 'ASSET LITE';
  const isAdeeb = user?.industryConfig?.brandKey === 'adeeb';
  const orgAccent = user?.industryConfig?.colour || '#00A3AD';
  const orgMonogram = getOrgMonogram(orgName);
  const orgSubtitle = user?.industryConfig?.shortLabel ? `ASSET LITE · ${user.industryConfig.shortLabel}` : 'ASSET LITE';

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
  const statusSummary = `${scanningCount} ${scanningCount === 1 ? 'handheld' : 'handhelds'} scanning now · Last sync ${lastSyncText} · ${onlineCount} of ${totalDevices} online`;

  return (
    <nav
      aria-label="Main"
      className={`${styles.sidebar} ${collapsed ? styles.sidebarCollapsed : ''}`}
    >
      <div className={styles.brandRow}>
        <Link
          to="/"
          className={styles.brand}
          title={isAdeeb ? 'Adeeb Group · RFID Asset Management' : `${orgName} · ASSET LITE`}
          style={{ display: 'flex', alignItems: 'center', gap: 10, textDecoration: 'none', minWidth: 0 }}
        >
          {isAdeeb ? (
            <AdeebBrandLockup variant="dark" compact={collapsed} />
          ) : (
            <>
              <span
                aria-hidden="true"
                style={{
                  width: 34,
                  height: 34,
                  borderRadius: 10,
                  background: orgAccent,
                  color: '#FFFFFF',
                  display: 'inline-flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  fontFamily: 'var(--font-heading)',
                  fontWeight: 800,
                  fontSize: 13,
                  letterSpacing: '0.02em',
                  flexShrink: 0,
                }}
              >
                {orgMonogram}
              </span>
              {!collapsed && (
                <span style={{ display: 'flex', flexDirection: 'column', minWidth: 0, lineHeight: 1.2 }}>
                  <span
                    style={{
                      color: '#FFFFFF',
                      fontFamily: 'var(--font-heading)',
                      fontWeight: 700,
                      fontSize: 13.5,
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {orgName}
                  </span>
                  <span
                    style={{
                      color: 'var(--c-sidebar-label)',
                      fontSize: 10.5,
                      fontWeight: 600,
                      letterSpacing: '0.04em',
                      textTransform: 'uppercase',
                      whiteSpace: 'nowrap',
                      overflow: 'hidden',
                      textOverflow: 'ellipsis',
                    }}
                  >
                    {orgSubtitle}
                  </span>
                </span>
              )}
            </>
          )}
        </Link>
        {onToggleCollapse && (
          <button
            type="button"
            className={styles.collapseBtn}
            onClick={onToggleCollapse}
            aria-label={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
            aria-expanded={!collapsed}
            title={collapsed ? 'Expand sidebar' : 'Collapse sidebar'}
          >
            <svg
              width="16"
              height="16"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="2.2"
              strokeLinecap="round"
              strokeLinejoin="round"
              aria-hidden="true"
            >
              {collapsed ? (
                <>
                  <path d="M13 17l5-5-5-5" />
                  <path d="M6 17l5-5-5-5" />
                </>
              ) : (
                <>
                  <path d="M11 17l-5-5 5-5" />
                  <path d="M18 17l-5-5 5-5" />
                </>
              )}
            </svg>
          </button>
        )}
      </div>

      {SIDEBAR_GROUPS.map((group) => {
        const visibleKeys = group.keys.filter((key) =>
          hasPermission(MODULES[key].permission),
        );
        if (visibleKeys.length === 0) return null;

        return (
          <div key={group.label} className={styles.navGroup}>
            {!collapsed && (
              <div className={styles.navGroupLabel}>{group.label}</div>
            )}
            {visibleKeys.map((key) => {
              const mod = MODULES[key];
              const active = activeModule
                ? activeModule === key
                : isModuleActive(pathname, key);
              const hasBadge =
                mod.badgeCountKey === 'missingCount' &&
                Boolean(resolvedMissingBadge);

              return (
                <Link
                  key={key}
                  to={mod.route}
                  title={mod.name}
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
                    {collapsed && hasBadge && resolvedMissingBadge !== '0' && (
                      <span
                        className={styles.navBadgeDot}
                        aria-hidden="true"
                      />
                    )}
                  </span>
                  {!collapsed && (
                    <span className={styles.navLabel}>{mod.name}</span>
                  )}
                  {!collapsed && hasBadge && (
                    <span className={styles.navBadge}>
                      {resolvedMissingBadge}
                    </span>
                  )}
                </Link>
              );
            })}
          </div>
        );
      })}

      <div className={styles.sidebarFooterStack}>
        <div
          className={styles.footerCard}
          title={collapsed ? statusSummary : undefined}
        >
          {collapsed ? (
            <div className={styles.footerCompact}>
              <span
                className={styles.footerDot}
                aria-hidden="true"
                style={
                  scanningCount === 0
                    ? { background: '#94A3B8', boxShadow: 'none' }
                    : undefined
                }
              />
            </div>
          ) : (
            <>
              <div className={styles.footerLine}>
                <span
                  className={styles.footerDot}
                  aria-hidden="true"
                  style={
                    scanningCount === 0
                      ? { background: '#94A3B8', boxShadow: 'none' }
                      : undefined
                  }
                />
                <span>
                  {scanningCount}{' '}
                  {scanningCount === 1 ? 'handheld' : 'handhelds'} scanning now
                </span>
              </div>
              <div className={styles.footerSub}>
                Last sync {lastSyncText} · {onlineCount} of {totalDevices}{' '}
                online
              </div>
            </>
          )}
        </div>

        <div className={styles.partnerCard} style={{ padding: collapsed ? '6px 4px' : '8px 10px', textAlign: 'center' }}>
          <span style={{ fontSize: collapsed ? 9.5 : 10.5, fontWeight: 700, letterSpacing: '0.04em', color: 'var(--c-sidebar-label)' }}>
            {collapsed ? 'AL' : 'ASSET LITE · O Clock Software'}
          </span>
        </div>
      </div>
    </nav>
  );
}
