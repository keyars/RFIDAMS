import React from 'react';
import type { ModuleKey } from '../../config/modules';
import { Sidebar } from './Sidebar';
import { TopBar } from './TopBar';
import styles from './AppShell.module.css';

interface AppShellProps {
  activeModule?: ModuleKey;
  variant?: 'default' | 'dashboard';
  children: React.ReactNode;
}

export function AppShell({
  activeModule,
  variant = 'default',
  children,
}: AppShellProps) {
  return (
    <div className={styles.shell}>
      <Sidebar activeModule={activeModule} />
      <div className={styles.contentCol}>
        <TopBar />
        <main
          className={`${styles.main} ${
            variant === 'dashboard' ? styles.mainDashboard : ''
          }`}
        >
          {children}
        </main>
      </div>
    </div>
  );
}
