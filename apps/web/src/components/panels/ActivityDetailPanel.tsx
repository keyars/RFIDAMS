import { Link } from 'react-router-dom';
import type { ModuleKey } from '../../config/modules';
import { StatusBadge } from '../primitives/Badge';
import { DetailGrid, type DetailField } from './DetailGrid';
import styles from './Panels.module.css';

export interface ActivityDiff {
  field: string;
  before: string;
  after: string;
}

interface ActivityDetailPanelProps {
  eventId: string;
  module: ModuleKey;
  moduleLabel: string;
  title: string;
  isSecurity?: boolean;
  meta: DetailField[];
  diffs?: ActivityDiff[];
  relatedTo?: string;
  relatedLabel?: string;
  integrityNote?: string;
}

export function ActivityDetailPanel({
  eventId,
  module,
  moduleLabel,
  title,
  isSecurity,
  meta,
  diffs,
  relatedTo,
  relatedLabel,
  integrityNote = 'Chained to previous entry · tamper-evident record',
}: ActivityDetailPanelProps) {
  return (
    <aside
      aria-label="Activity details"
      className={styles.sidePanel}
      style={{ width: 360, flex: '0 0 360px' }}
    >
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
        <StatusBadge tone="module" module={module}>
          {moduleLabel}
        </StatusBadge>
        {isSecurity && <StatusBadge tone="danger">Security</StatusBadge>}
        <span
          className="mono"
          style={{
            marginLeft: 'auto',
            fontSize: 'var(--fs-caption)',
            color: 'var(--c-text-faint)',
          }}
        >
          {eventId}
        </span>
      </div>

      <h2
        style={{
          margin: 0,
          fontFamily: 'var(--font-heading)',
          fontSize: 'var(--fs-section)',
          fontWeight: 700,
        }}
      >
        {title}
      </h2>

      <DetailGrid fields={meta} columns={2} />

      {diffs && diffs.length > 0 && (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
          <h3
            style={{
              margin: 0,
              fontFamily: 'var(--font-heading)',
              fontSize: 14,
              fontWeight: 700,
            }}
          >
            Changes
          </h3>
          {diffs.map((d) => (
            <div key={d.field} className={styles.diffRow}>
              <span className={styles.detailLabel}>{d.field}</span>
              <div className={styles.diffChips}>
                <span className={styles.diffOld}>{d.before}</span>
                <span aria-hidden="true" style={{ color: 'var(--c-text-faint)' }}>
                  →
                </span>
                <span className={styles.diffNew}>{d.after}</span>
              </div>
            </div>
          ))}
        </div>
      )}

      {relatedTo && relatedLabel && (
        <Link
          to={relatedTo}
          style={{ fontSize: 'var(--fs-small)', fontWeight: 600 }}
        >
          {relatedLabel} →
        </Link>
      )}

      <div
        style={{
          padding: '10px 12px',
          borderRadius: 'var(--r-md)',
          background: 'var(--c-subtle)',
          fontSize: 'var(--fs-caption)',
          color: 'var(--c-text-muted)',
        }}
      >
        {integrityNote}
      </div>
    </aside>
  );
}
