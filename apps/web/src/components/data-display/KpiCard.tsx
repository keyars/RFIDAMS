import { Link } from 'react-router-dom';
import { MODULES, type ModuleKey } from '../../config/modules';
import { ModuleIcon } from '../icons/Icons';
import { Sparkline } from '../charts/Sparkline';
import styles from './KpiCard.module.css';

interface KpiCardProps {
  label: string;
  value: string | number;
  subline?: string;
  dotColor?: string;
  valueTone?: 'default' | 'danger' | 'warning' | 'success';
}

const VALUE_COLOR = {
  default: 'var(--c-text)',
  danger: 'var(--c-danger-fg)',
  warning: 'var(--c-warning-fg)',
  success: 'var(--c-success-fg)',
};

export function KpiCard({
  label,
  value,
  subline,
  dotColor,
  valueTone = 'default',
}: KpiCardProps) {
  return (
    <div className={styles.card}>
      <span className={styles.label}>
        {dotColor && (
          <span
            className={styles.dot}
            style={{ background: dotColor }}
            aria-hidden="true"
          />
        )}
        {label}
      </span>
      <div className={styles.value} style={{ color: VALUE_COLOR[valueTone] }}>
        {value}
      </div>
      {subline && <div className={styles.sub}>{subline}</div>}
    </div>
  );
}

interface DashboardKpiCardProps {
  module: ModuleKey;
  label: string;
  value: string;
  delta: string;
  deltaGood?: boolean;
  sparkData: number[];
  to?: string;
}

export function DashboardKpiCard({
  module,
  label,
  value,
  delta,
  deltaGood = true,
  sparkData,
  to,
}: DashboardKpiCardProps) {
  const mod = MODULES[module];
  const body = (
    <>
      <div className={styles.topRow}>
        <span className={styles.label}>{label}</span>
        <span
          className={styles.iconTile}
          style={{ background: mod.colorVar }}
          aria-hidden="true"
        >
          <ModuleIcon module={module} size={17} color="#FFFFFF" />
        </span>
      </div>
      <div className={styles.value}>{value}</div>
      <div className={styles.bottomRow}>
        <span
          className={`${styles.delta} ${
            deltaGood ? styles.deltaGood : styles.deltaBad
          }`}
        >
          {delta}
        </span>
        <Sparkline data={sparkData} color={mod.colorVar} />
      </div>
    </>
  );

  if (to) {
    return (
      <Link
        to={to}
        className={`${styles.card} ${styles.dashboardCard} ${styles.clickable}`}
        aria-label={`${label}: ${value} (${delta})`}
      >
        {body}
      </Link>
    );
  }

  return (
    <div className={`${styles.card} ${styles.dashboardCard}`}>
      {body}
    </div>
  );
}
