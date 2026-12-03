import React from 'react';
import { MODULES, type ModuleKey } from '../../config/modules';
import { ModuleIcon } from '../icons/Icons';
import styles from './Feedback.module.css';

interface EmptyStateProps {
  module: ModuleKey;
  message: string;
  action?: React.ReactNode;
}

export function EmptyState({ module, message, action }: EmptyStateProps) {
  const mod = MODULES[module];
  return (
    <div className={styles.empty}>
      <div
        className={styles.emptyTile}
        style={{ background: mod.tintVar }}
        aria-hidden="true"
      >
        <ModuleIcon module={module} size={20} color={mod.colorVar} />
      </div>
      <p className={styles.emptyText}>{message}</p>
      {action}
    </div>
  );
}
