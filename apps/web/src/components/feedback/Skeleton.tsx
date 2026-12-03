import styles from './Feedback.module.css';

export function TableSkeleton({
  rows = 5,
  columns = 5,
}: {
  rows?: number;
  columns?: number;
}) {
  return (
    <div
      className={styles.skeletonWrap}
      role="status"
      aria-label="Loading table rows"
    >
      {Array.from({ length: rows }).map((_, r) => (
        <div
          key={r}
          className={styles.skeletonRow}
          style={{ gridTemplateColumns: `repeat(${columns}, minmax(0, 1fr))` }}
        >
          {Array.from({ length: columns }).map((__, c) => (
            <div
              key={c}
              className={styles.skeletonBar}
              style={{ width: c === 0 ? '80%' : '65%' }}
            />
          ))}
        </div>
      ))}
    </div>
  );
}

export function CardSkeleton({ lines = 3 }: { lines?: number }) {
  return (
    <div
      className={styles.skeletonWrap}
      role="status"
      aria-label="Loading content"
    >
      {Array.from({ length: lines }).map((_, idx) => (
        <div
          key={idx}
          className={styles.skeletonBar}
          style={{ width: idx === 0 ? '45%' : idx === lines - 1 ? '70%' : '95%' }}
        />
      ))}
    </div>
  );
}
