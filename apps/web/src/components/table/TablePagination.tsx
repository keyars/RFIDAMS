import { Button } from '../primitives/Button';
import { formatNumber } from '../../services/format';
import styles from './DataTable.module.css';

interface TablePaginationProps {
  page: number;
  pageSize?: number;
  total: number;
  shownCount?: number;
  onPageChange: (nextPage: number) => void;
}

export function TablePagination({
  page,
  pageSize = 50,
  total,
  shownCount,
  onPageChange,
}: TablePaginationProps) {
  const start = total === 0 ? 0 : (page - 1) * pageSize + 1;
  const end =
    shownCount !== undefined
      ? Math.min(total, start + shownCount - 1)
      : Math.min(total, page * pageSize);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));

  return (
    <div className={styles.footer}>
      <span className="tabular-nums">
        Showing {formatNumber(start)}–{formatNumber(end)} of{' '}
        {formatNumber(total)} · {pageSize} per page
      </span>
      <div className={styles.pagerBtns}>
        <Button
          size="sm"
          variant="secondary"
          disabled={page <= 1}
          onClick={() => onPageChange(page - 1)}
        >
          Previous
        </Button>
        <Button
          size="sm"
          variant="secondary"
          disabled={page >= totalPages}
          onClick={() => onPageChange(page + 1)}
        >
          Next
        </Button>
      </div>
    </div>
  );
}
