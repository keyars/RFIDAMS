import { Link } from 'react-router-dom';
import type { AuditTaskItem } from './auditsApi';
import { fmtDay } from './auditsApi';
import { ProgressBar, StatusBadge, tdStyle, thStyle } from './auditsUi';

export function TasksTable({
  items,
  selected,
  onToggle,
  onToggleAll,
  onOpen,
  selectable,
  showDue = false,
  emptyText = 'No audit tasks match.',
}: {
  items: AuditTaskItem[];
  selected: Set<string>;
  onToggle: (id: string) => void;
  onToggleAll: (checked: boolean) => void;
  onOpen: (id: string) => void;
  selectable: boolean;
  showDue?: boolean;
  emptyText?: string;
}) {
  const allChecked = items.length > 0 && items.every((i) => selected.has(i.id));
  return (
    <div style={{ overflowX: 'auto' }}>
      <table style={{ width: '100%', borderCollapse: 'collapse', minWidth: 860 }}>
        <thead>
          <tr>
            {selectable && (
              <th style={{ ...thStyle, width: 32 }}>
                <input type="checkbox" aria-label="Select all tasks on this page" checked={allChecked} onChange={(e) => onToggleAll(e.target.checked)} />
              </th>
            )}
            <th style={thStyle}>Location</th>
            <th style={thStyle}>Plan</th>
            {showDue && <th style={thStyle}>Due</th>}
            <th style={thStyle}>Assigned</th>
            <th style={{ ...thStyle, textAlign: 'right' }}>Expected</th>
            <th style={thStyle}>Progress</th>
            <th style={thStyle}>Status</th>
          </tr>
        </thead>
        <tbody>
          {items.map((t) => (
            <tr key={t.id}>
              {selectable && (
                <td style={tdStyle}>
                  <input type="checkbox" aria-label={`Select ${t.locationName}`} checked={selected.has(t.id)} onChange={() => onToggle(t.id)} />
                </td>
              )}
              <td style={{ ...tdStyle, maxWidth: 320 }}>
                <button
                  type="button"
                  onClick={() => onOpen(t.id)}
                  style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer', font: '600 13px Inter, sans-serif', color: '#1F5EFF' }}
                >
                  {t.locationName}
                </button>
                <div style={{ fontSize: 12, color: '#6B7A95', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>{t.locationLabel}</div>
              </td>
              <td style={tdStyle}>{t.planName}</td>
              {showDue && <td style={{ ...tdStyle, whiteSpace: 'nowrap', color: t.overdue ? '#A61B1B' : undefined }}>{fmtDay(t.dueDate)}</td>}
              <td style={{ ...tdStyle, color: t.assignedLabel === 'Unassigned' ? '#A61B1B' : undefined }}>{t.assignedLabel}</td>
              <td style={{ ...tdStyle, textAlign: 'right' }} className="tabular-nums">
                {t.expected.toLocaleString('en-US')}
              </td>
              <td style={{ ...tdStyle, minWidth: 150 }}>
                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                  <span className="tabular-nums" style={{ minWidth: 36 }}>
                    {Math.round(t.progressPct)}%
                  </span>
                  <div style={{ flex: 1 }}>
                    <ProgressBar pct={t.progressPct} label={`${t.locationName} progress`} color={t.overdue ? '#DC2626' : undefined} />
                  </div>
                </div>
              </td>
              <td style={tdStyle}>
                <StatusBadge status={t.status} overdue={t.overdue} />
                {t.status === 'on_hold' && t.pendingDecisions > 0 && (
                  <div style={{ fontSize: 11, color: '#8A4B00' }}>{t.pendingDecisions} decision(s) pending on handheld</div>
                )}
                {(t.status === 'to_review' || t.status === 'approved') && t.sessionId && (
                  <div>
                    <Link to={`/audits/sessions/${t.sessionId}`} style={{ fontSize: 12 }}>
                      {t.status === 'to_review' ? 'Review' : 'View result'} →
                    </Link>
                  </div>
                )}
              </td>
            </tr>
          ))}
          {items.length === 0 && (
            <tr>
              <td colSpan={selectable ? 8 : 7} style={{ ...tdStyle, color: '#6B7A95' }}>
                {emptyText}
              </td>
            </tr>
          )}
        </tbody>
      </table>
    </div>
  );
}
