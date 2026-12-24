import React, { useCallback, useState } from 'react';
import type { ModuleKey } from '../../config/modules';
import { useAuth } from '../../context/AuthContext';
import { Sidebar, type LiveShellStats } from './Sidebar';
import { TopBar } from './TopBar';
import styles from './AppShell.module.css';

const SIDEBAR_COLLAPSED_KEY = 'rfidams_sidebar_collapsed';

function readInitialCollapsed(): boolean {
  try {
    return window.localStorage.getItem(SIDEBAR_COLLAPSED_KEY) === 'true';
  } catch {
    return false;
  }
}

interface AppShellProps {
  activeModule?: ModuleKey;
  variant?: 'default' | 'dashboard';
  shellStats?: LiveShellStats | null;
  children: React.ReactNode;
}

export function AppShell({
  activeModule,
  variant = 'default',
  shellStats,
  children,
}: AppShellProps) {
  const [collapsed, setCollapsed] = useState<boolean>(readInitialCollapsed);
  const { user } = useAuth();

  const toggleCollapse = useCallback(() => {
    setCollapsed((prev) => {
      const next = !prev;
      try {
        window.localStorage.setItem(SIDEBAR_COLLAPSED_KEY, String(next));
      } catch {
        // Ignore storage errors in restricted browsing contexts
      }
      return next;
    });
  }, []);

  return (
    <div className={styles.shell}>
      <Sidebar
        activeModule={activeModule}
        shellStats={shellStats}
        collapsed={collapsed}
        onToggleCollapse={toggleCollapse}
      />
      <div className={styles.contentCol}>
        <TopBar />
        <main
          className={`${styles.main} ${
            variant === 'dashboard' ? styles.mainDashboard : ''
          }`}
        >
          {children}
        </main>
        <footer className={styles.appFooter}>
          <span className={styles.appFooterCopy}>
            {user?.industryConfig?.brandKey === 'adeeb'
              ? `© ${new Date().getFullYear()} Adeeb Group (Member of Sultan Bin Rashed Group). All rights reserved.`
              : `© ${new Date().getFullYear()} ${user?.companyName || 'ASSET LITE'}.`}
          </span>
          <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-text-muted)' }}>
            ASSET LITE · A Product of O Clock Software Pvt Ltd
          </span>
        </footer>
      </div>
    </div>
  );
}
