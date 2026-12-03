import { Link } from 'react-router-dom';
import styles from './DataTable.module.css';

export interface BulkActionItem {
  id: string;
  label: string;
  primary?: boolean;
  to?: string;
  onClick?: () => void;
}

interface BulkActionBarProps {
  selectedCount: number;
  totalMatching?: number;
  allMatchingSelected?: boolean;
  onSelectAllMatching?: () => void;
  actions: BulkActionItem[];
}

export function BulkActionBar({
  selectedCount,
  totalMatching,
  allMatchingSelected,
  onSelectAllMatching,
  actions,
}: BulkActionBarProps) {
  if (selectedCount <= 0) return null;

  return (
    <div className={styles.bulkBar} role="region" aria-label="Bulk actions">
      <span className={styles.bulkCount}>{selectedCount} selected</span>
      {totalMatching && onSelectAllMatching && (
        <button
          type="button"
          className={styles.bulkSelectAll}
          onClick={onSelectAllMatching}
        >
          {allMatchingSelected
            ? `All ${totalMatching.toLocaleString()} matching selected`
            : `Select all ${totalMatching.toLocaleString()} matching`}
        </button>
      )}
      <span className={styles.bulkSpacer} />
      {actions.map((action) => {
        const cls = `${styles.bulkBtn} ${
          action.primary ? styles.bulkBtnPrimary : ''
        }`;
        if (action.to) {
          return (
            <Link key={action.id} to={action.to} className={cls}>
              {action.label}
            </Link>
          );
        }
        return (
          <button
            key={action.id}
            type="button"
            className={cls}
            onClick={action.onClick}
          >
            {action.label}
          </button>
        );
      })}
    </div>
  );
}
