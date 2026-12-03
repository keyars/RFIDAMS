import React from 'react';
import { MODULES, type ModuleKey } from '../../config/modules';
import styles from './Badge.module.css';

export type StatusTone = 'success' | 'danger' | 'warning' | 'neutral' | 'module';

interface StatusBadgeProps {
  tone?: StatusTone;
  module?: ModuleKey;
  dot?: boolean;
  children: React.ReactNode;
  className?: string;
}

const DOT_COLOR: Record<Exclude<StatusTone, 'module'>, string> = {
  success: 'var(--c-success)',
  danger: 'var(--c-danger)',
  warning: 'var(--c-warning)',
  neutral: 'var(--c-text-faint)',
};

export function StatusBadge({
  tone = 'neutral',
  module,
  dot = false,
  children,
  className = '',
}: StatusBadgeProps) {
  const toneClass = styles[tone];
  const style =
    tone === 'module' && module
      ? ({
          '--badge-bg': MODULES[module].tintVar,
          '--badge-fg': MODULES[module].textVar,
        } as React.CSSProperties)
      : undefined;

  const dotColor =
    tone === 'module' && module
      ? MODULES[module].colorVar
      : DOT_COLOR[tone === 'module' ? 'neutral' : tone];

  return (
    <span className={`${styles.badge} ${toneClass} ${className}`} style={style}>
      {dot && (
        <span
          className={styles.dot}
          style={{ background: dotColor }}
          aria-hidden="true"
        />
      )}
      {children}
    </span>
  );
}

interface CountPillProps {
  value: string | number;
  tone?: 'neutral' | 'warning' | 'danger' | 'module';
  module?: ModuleKey;
}

export function CountPill({ value, tone = 'neutral', module }: CountPillProps) {
  const cls =
    tone === 'warning'
      ? `${styles.countPill} ${styles.countPillWarning}`
      : tone === 'danger'
        ? `${styles.countPill} ${styles.countPillDanger}`
        : styles.countPill;

  const style =
    tone === 'module' && module
      ? {
          background: MODULES[module].tintVar,
          color: MODULES[module].textVar,
        }
      : undefined;

  return (
    <span className={cls} style={style}>
      {value}
    </span>
  );
}

interface CodeChipProps {
  children: React.ReactNode;
  module?: ModuleKey;
  onClick?: () => void;
}

export function CodeChip({
  children,
  module = 'tags',
  onClick,
}: CodeChipProps) {
  const style = {
    '--chip-bg': MODULES[module].tintVar,
    '--chip-fg': MODULES[module].textVar,
  } as React.CSSProperties;

  if (onClick) {
    return (
      <button
        type="button"
        className={styles.codeChip}
        style={style}
        onClick={onClick}
      >
        {children}
      </button>
    );
  }

  return (
    <span className={styles.codeChip} style={style}>
      {children}
    </span>
  );
}

export function LiveDot({ label = 'Live' }: { label?: string }) {
  return (
    <span className={styles.live}>
      <span className={styles.liveDot} aria-hidden="true" />
      {label}
    </span>
  );
}
