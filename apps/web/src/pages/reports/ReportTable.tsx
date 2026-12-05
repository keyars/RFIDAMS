import { Link } from 'react-router-dom';
import { cardStyle, tdStyle, thStyle } from '../audits/auditsUi';
import { Chip } from '../operations/opsUi';
import { formatCell, type Column, type Row } from './reportsApi';

const isNumeric = (c: Column) => c.type === 'int' || c.type === 'num' || c.type === 'pct' || c.type === 'money';

interface Props {
  label: string;
  columns: Column[];
  rows: Row[];
  total?: Row;
  currency: string;
  sort?: { key: string; dir: 'asc' | 'desc' };
  onSort?: (key: string) => void;
}

export function ReportTable({ label, columns, rows, total, currency, sort, onSort }: Props) {
  const cell = (c: Column, row: Row, isTotal: boolean) => {
    const text = formatCell(row[c.key], c.type, currency);
    if (isTotal) return text;
    if (c.link && row[c.link.id]) {
      return (
        <Link to={`${c.link.to}${row[c.link.id]}`} style={{ fontWeight: 600, color: '#1F5EFF', textDecoration: 'none', whiteSpace: 'nowrap' }}>
          {text}
        </Link>
      );
    }
    return c.type === 'status' && row[c.key] ? <Chip label={text} /> : text;
  };
  return (
    <div style={{ ...cardStyle, padding: 0, overflowX: 'auto' }} role="region" aria-label={label} tabIndex={0}>
      <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: Math.min(1400, columns.length * 120) }}>
        <thead>
          <tr>
            {columns.map((c) => {
              const sorted = sort?.key === c.key ? (sort.dir === 'asc' ? 'ascending' : 'descending') : undefined;
              return (
                <th key={c.key} scope="col" aria-sort={sorted} style={{ ...thStyle, textAlign: isNumeric(c) ? 'right' : 'left' }}>
                  {onSort && c.sortable !== false ? (
                    <button type="button" onClick={() => onSort(c.key)} style={{ border: 0, background: 'transparent', padding: 0, font: 'inherit', color: 'inherit', cursor: 'pointer' }}>
                      {c.label}
                      {sorted ? (sorted === 'ascending' ? ' ↑' : ' ↓') : ''}
                    </button>
                  ) : (
                    c.label
                  )}
                </th>
              );
            })}
          </tr>
        </thead>
        <tbody>
          {rows.map((row, i) => (
            <tr key={String(row.rid ?? i)}>
              {columns.map((c) => (
                <td key={c.key} className={isNumeric(c) ? 'tabular-nums' : undefined} style={{ ...tdStyle, textAlign: isNumeric(c) ? 'right' : 'left' }}>
                  {cell(c, row, false)}
                </td>
              ))}
            </tr>
          ))}
          {rows.length === 0 && (
            <tr>
              <td colSpan={columns.length} style={{ ...tdStyle, textAlign: 'center', color: '#6B7A95', padding: 24 }}>
                Nothing matches these filters.
              </td>
            </tr>
          )}
          {total && rows.length > 0 && (
            <tr style={{ background: '#F7F9FC', fontWeight: 700 }}>
              {columns.map((c) => (
                <td key={c.key} className={isNumeric(c) ? 'tabular-nums' : undefined} style={{ ...tdStyle, textAlign: isNumeric(c) ? 'right' : 'left' }}>
                  {total[c.key] === '' ? '' : cell(c, total, true)}
                </td>
              ))}
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
