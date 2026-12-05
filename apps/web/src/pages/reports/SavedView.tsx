import { useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { linkBtn, Notice, tdStyle, thStyle } from '../audits/auditsUi';
import { linkStyle, subStyle, TableCard, useLoad } from '../operations/opsUi';
import { ScheduleWindow } from './windows';
import { api, type SavedReport } from './reportsApi';

const BADGE: Record<string, [string, string, string]> = {
  monthly: ['Monthly', '#FDEDF4', '#A01A56'],
  quarterly: ['Quarterly', '#FDEDF4', '#A01A56'],
  weekly: ['Weekly', '#E6F3FB', '#035C8F'],
  daily: ['Daily', '#E7F6EC', '#126B34'],
  none: ['Not scheduled', '#EEF1F6', '#3B4A63'],
};

const date = (v: string | null) => (v ? new Date(v).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }) : '—');

export const savedHref = (s: SavedReport) => `/reports/${s.reportKey}?${new URLSearchParams({ ...s.filters, branch: s.filters.branch ?? 'all' })}`;

export function SavedView({ search, canSchedule }: { search: string; canSchedule: boolean }) {
  const [tick, setTick] = useState(0);
  const [editing, setEditing] = useState<SavedReport | null>(null);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [confirming, setConfirming] = useState<string | null>(null);
  const { data, error, reload } = useLoad(() => api<{ saved: SavedReport[] }>('/api/reports/saved'), 'saved', tick);

  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  if (!data) return <TableSkeleton rows={5} columns={5} />;
  const q = search.trim().toLowerCase();
  const rows = data.saved.filter((s) => !q || s.name.toLowerCase().includes(q) || s.reportTitle.toLowerCase().includes(q));

  const remove = async (s: SavedReport) => {
    try {
      await api(`/api/reports/saved/${s.id}`, 'DELETE');
      setNotice({ tone: 'success', text: `Deleted "${s.name}".` });
      setTick((n) => n + 1);
    } catch (e) {
      setNotice({ tone: 'error', text: (e as Error).message });
    }
    setConfirming(null);
  };

  return (
    <>
      {notice && (
        <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>
          {notice.text}
        </Notice>
      )}
      {rows.length === 0 ? (
        <EmptyState module="reports" message={q ? 'No saved reports match your search.' : 'No saved reports yet. Open a report and choose Save view.'} />
      ) : (
        <TableCard label="Saved reports" minWidth={760}>
          <thead>
            <tr>
              {['Saved report', 'Schedule', 'Sent to', 'Last sent', 'Actions'].map((h) => (
                <th key={h} scope="col" style={{ ...thStyle, textAlign: h === 'Actions' ? 'right' : 'left' }}>
                  {h}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((s) => {
              const [label, bg, fg] = BADGE[s.frequency ?? 'none'];
              return (
                <tr key={s.id}>
                  <td style={tdStyle}>
                    <Link to={savedHref(s)} style={linkStyle}>
                      {s.name}
                    </Link>
                    <span style={subStyle}>
                      {s.reportTitle}
                      {!s.mine && ` · shared by ${s.owner}`}
                    </span>
                  </td>
                  <td style={tdStyle}>
                    <span style={{ padding: '3px 8px', borderRadius: 999, background: bg, color: fg, fontSize: 12, fontWeight: 600, whiteSpace: 'nowrap' }}>
                      {label}
                      {s.paused ? ' · paused' : ''}
                    </span>
                    {s.nextRunAt && !s.paused && <span style={subStyle}>Next {date(s.nextRunAt)}</span>}
                    {s.lastError && <span style={{ ...subStyle, color: '#9B1C1C' }}>{s.lastError}</span>}
                  </td>
                  <td style={tdStyle}>{s.sentTo ?? '—'}</td>
                  <td style={tdStyle}>{date(s.lastSentAt)}</td>
                  <td style={{ ...tdStyle, textAlign: 'right', whiteSpace: 'nowrap' }}>
                    {s.mine ? (
                      confirming === s.id ? (
                        <>
                          <span style={{ marginRight: 8 }}>Delete this view?</span>
                          <button type="button" style={{ ...linkBtn, color: '#A61B1B', marginRight: 10 }} onClick={() => void remove(s)}>
                            Delete
                          </button>
                          <button type="button" style={linkBtn} onClick={() => setConfirming(null)}>
                            Keep
                          </button>
                        </>
                      ) : (
                        <>
                          {/* Detail reports are about one record, so they are not scheduled */}
                          {canSchedule && !s.filters.subject && (
                            <button type="button" style={{ ...linkBtn, marginRight: 12 }} onClick={() => setEditing(s)}>
                              {s.frequency ? 'Edit schedule' : 'Schedule'}
                            </button>
                          )}
                          <button type="button" style={{ ...linkBtn, color: '#4A5A78' }} aria-label={`Delete ${s.name}`} onClick={() => setConfirming(s.id)}>
                            Delete
                          </button>
                        </>
                      )
                    ) : (
                      <span style={{ color: '#6B7A95' }}>—</span>
                    )}
                  </td>
                </tr>
              );
            })}
          </tbody>
        </TableCard>
      )}
      {editing && (
        <ScheduleWindow
          title={editing.name}
          saved={editing}
          hasPeriod={Boolean(editing.filters.period)}
          onClose={() => setEditing(null)}
          onDone={(text) => {
            setEditing(null);
            setNotice({ tone: 'success', text });
            setTick((n) => n + 1);
          }}
        />
      )}
    </>
  );
}
