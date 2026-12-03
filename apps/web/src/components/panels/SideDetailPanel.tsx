import React from 'react';
import styles from './Panels.module.css';

interface SideDetailPanelProps {
  ariaLabel: string;
  header: React.ReactNode;
  onClose?: () => void;
  footer?: React.ReactNode;
  width?: number;
  children: React.ReactNode;
}

export function SideDetailPanel({
  ariaLabel,
  header,
  onClose,
  footer,
  width = 320,
  children,
}: SideDetailPanelProps) {
  return (
    <aside
      aria-label={ariaLabel}
      className={styles.sidePanel}
      style={{ width, flex: `0 0 ${width}px` }}
    >
      <div className={styles.sideHeader}>
        <div style={{ flex: 1, minWidth: 0 }}>{header}</div>
        {onClose && (
          <button
            type="button"
            className={styles.closeBtn}
            aria-label="Close panel"
            onClick={onClose}
          >
            ×
          </button>
        )}
      </div>
      {children}
      {footer && (
        <div
          style={{
            display: 'flex',
            gap: 8,
            paddingTop: 12,
            borderTop: '1px solid var(--c-row-divider)',
          }}
        >
          {footer}
        </div>
      )}
    </aside>
  );
}
