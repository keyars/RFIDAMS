import React from 'react';
import { Link } from 'react-router-dom';
import {
  MODULES,
  SHOW_SAMPLE_DATA_BADGE,
  type ModuleKey,
} from '../../config/modules';
import { ModuleIcon } from '../icons/Icons';
import styles from './PageHeader.module.css';

export interface BreadcrumbItem {
  label: string;
  to?: string;
}

interface PageHeaderProps {
  module: ModuleKey;
  breadcrumbs: BreadcrumbItem[];
  title: string;
  count?: string;
  badge?: React.ReactNode;
  customTile?: React.ReactNode;
  actions?: React.ReactNode;
  hideSampleLabel?: boolean;
  sampleLabel?: string;
}

export function PageHeader({
  module,
  breadcrumbs,
  title,
  count,
  badge,
  customTile,
  actions,
  hideSampleLabel = false,
  sampleLabel = 'Sample data',
}: PageHeaderProps) {
  const mod = MODULES[module];

  return (
    <div className={styles.header}>
      <div className={styles.left}>
        {customTile ?? (
          <span
            className={styles.iconTile}
            style={{ background: mod.colorVar }}
          >
            <ModuleIcon
              module={module}
              size={24}
              color="#FFFFFF"
              strokeWidth={1.8}
            />
          </span>
        )}
        <div className={styles.textCol}>
          <nav aria-label="Breadcrumb" className={styles.breadcrumb}>
            {breadcrumbs.map((bc, idx) => (
              <React.Fragment key={`${bc.label}-${idx}`}>
                {idx > 0 && <span aria-hidden="true">/</span>}
                {bc.to ? <Link to={bc.to}>{bc.label}</Link> : <span>{bc.label}</span>}
              </React.Fragment>
            ))}
            {SHOW_SAMPLE_DATA_BADGE && !hideSampleLabel && (
              <>
                <span aria-hidden="true">·</span>
                <span className={styles.sampleText}>{sampleLabel}</span>
              </>
            )}
          </nav>
          <div className={styles.titleRow}>
            <h1 className={styles.title}>
              {title}
              {count && (
                <>
                  {' '}
                  <span className={styles.count} style={{ color: mod.textVar }}>
                    {count}
                  </span>
                </>
              )}
            </h1>
            {badge}
          </div>
        </div>
      </div>
      {actions && <div className={styles.actions}>{actions}</div>}
    </div>
  );
}
