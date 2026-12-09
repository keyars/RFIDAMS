import React, { useCallback, useState } from 'react';
import type { ModuleKey } from '../../config/modules';
import { CoreNinePartner } from '../brand/AdeebBrand';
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
            © {new Date().getFullYear()} Adeeb Group (Member of Sultan Bin Rashed Group). All rights reserved.
          </span>
          <CoreNinePartner variant="light" layout="inline" height={20} />
        </footer>
      </div>
    </div>
  );
}
