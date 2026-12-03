import React from 'react';
import type { ModuleKey } from '../../config/modules';
import { EmptyState } from '../feedback/EmptyState';
import { ErrorBanner } from '../feedback/ErrorBanner';
import { TableSkeleton } from '../feedback/Skeleton';
import { TablePagination } from './TablePagination';
import styles from './DataTable.module.css';

export interface ColumnDef<T> {
  key: string;
  header: string;
  align?: 'left' | 'right';
  width?: string | number;
  render: (row: T) => React.ReactNode;
}

interface DataTableProps<T> {
  ariaLabel: string;
  module: ModuleKey;
  columns: ColumnDef<T>[];
  rows: T[];
  rowKey: (row: T) => string;
  minWidth?: number;
  selectable?: boolean;
  selectedKeys?: Set<string>;
  onToggleRow?: (key: string) => void;
  onToggleAll?: (checked: boolean) => void;
  focusedKey?: string;
  onRowClick?: (row: T) => void;
  loading?: boolean;
  error?: string;
  onRetry?: () => void;
  emptyMessage?: string;
  emptyAction?: React.ReactNode;
  pagination?: {
    page: number;
    pageSize?: number;
    total: number;
    onPageChange: (nextPage: number) => void;
  };
}

export function DataTable<T>({
  ariaLabel,
  module,
  columns,
  rows,
  rowKey,
  minWidth,
  selectable = false,
  selectedKeys,
  onToggleRow,
  onToggleAll,
  focusedKey,
  onRowClick,
  loading = false,
  error,
  onRetry,
  emptyMessage = 'No records match your current filters.',
  emptyAction,
  pagination,
}: DataTableProps<T>) {
  const allChecked =
    selectable &&
    rows.length > 0 &&
    rows.every((r) => selectedKeys?.has(rowKey(r)));

  return (
    <section aria-label={ariaLabel} className={styles.wrap}>
      {error && (
        <div style={{ padding: 14 }}>
          <ErrorBanner message={error} onRetry={onRetry} />
        </div>
      )}

      {loading ? (
        <TableSkeleton rows={6} columns={columns.length} />
      ) : rows.length === 0 && !error ? (
        <EmptyState module={module} message={emptyMessage} action={emptyAction} />
      ) : (
        <>
          <div className={styles.scroll}>
            <table
              className={styles.table}
              style={minWidth ? { minWidth } : undefined}
            >
              <thead className={styles.thead}>
                <tr>
                  {selectable && (
                    <th className={styles.th} style={{ width: 36 }}>
                      <input
                        type="checkbox"
                        checked={allChecked}
                        onChange={(e) => onToggleAll?.(e.target.checked)}
                        aria-label="Select all on page"
                      />
                    </th>
                  )}
                  {columns.map((col) => (
                    <th
                      key={col.key}
                      className={`${styles.th} ${
                        col.align === 'right' ? styles.thRight : ''
                      }`}
                      style={col.width ? { width: col.width } : undefined}
                    >
                      {col.header}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => {
                  const key = rowKey(row);
                  const isSelected =
                    selectedKeys?.has(key) || focusedKey === key;
                  return (
                    <tr
                      key={key}
                      className={[
                        styles.tr,
                        onRowClick ? styles.trClickable : '',
                        isSelected ? styles.trSelected : '',
                      ]
                        .filter(Boolean)
                        .join(' ')}
                      onClick={onRowClick ? () => onRowClick(row) : undefined}
                    >
                      {selectable && (
                        <td
                          className={styles.td}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            checked={Boolean(selectedKeys?.has(key))}
                            onChange={() => onToggleRow?.(key)}
                            aria-label={`Select ${key}`}
                          />
                        </td>
                      )}
                      {columns.map((col) => (
                        <td
                          key={col.key}
                          className={`${styles.td} ${
                            col.align === 'right' ? styles.tdRight : ''
                          }`}
                        >
                          {col.render(row)}
                        </td>
                      ))}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {pagination && (
            <TablePagination
              page={pagination.page}
              pageSize={pagination.pageSize}
              total={pagination.total}
              shownCount={rows.length}
              onPageChange={pagination.onPageChange}
            />
          )}
        </>
      )}
    </section>
  );
}
