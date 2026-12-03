import { useMemo, useState } from 'react';
import { Link, useNavigate, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { EmptyState } from '../../components/feedback/EmptyState';
import { MODULES, type ModuleKey } from '../../config/modules';
import { useActivity } from '../../context/ActivityContext';
import { useJobs } from '../../context/JobsContext';

type ActivityTab = 'all' | 'sec' | 'data';

const MODULE_SHORT_NAME: Record<ModuleKey, string> = {
  dashboard: 'Dashboard',
  assets: 'Assets',
  locations: 'Locations',
  masters: 'Masters',
  tags: 'Tags',
  audits: 'Audits',
  missing: 'Missing',
  operations: 'Operations',
  reports: 'Reports',
  devices: 'Devices',
  users: 'Users',
  settings: 'Settings',
  activity: 'Activity',
};

interface SampleLogEntry {
  id: string;
  when: string;
  who: string;
  mod: ModuleKey;
  what: string;
  from: string;
  sec: boolean;
  data: boolean;
  meta: Array<[string, string]>;
  diff: Array<[string, string, string]>;
  link: string;
  linkText: string;
}

const SAMPLE_LOGS: SampleLogEntry[] = [
  {
    id: 'EV-918204',
    when: 'Today 11:32',
    who: 'Sara Thomas',
    mod: 'settings',
    what: 'Changed audit tolerance',
    from: 'Web · 10.20.4.18',
    sec: false,
    data: true,
    meta: [['Role', 'Company Admin'], ['Section', 'Settings › Audit rules'], ['Browser', 'Chrome on Windows']],
    diff: [['Allowed tolerance', '97% found', '98% found']],
    link: '/settings/audit-rules',
    linkText: 'Open settings',
  },
  {
    id: 'EV-918199',
    when: 'Today 11:05',
    who: 'Leena George',
    mod: 'reports',
    what: 'Exported Asset register · all branches (XLSX)',
    from: 'Web · 10.20.4.33',
    sec: true,
    data: false,
    meta: [['Role', 'Finance'], ['Rows', '1,248,560'], ['Download link', 'Expires in 5 minutes']],
    diff: [],
    link: '/reports/exports',
    linkText: 'Open exports',
  },
  {
    id: 'EV-918190',
    when: 'Today 10:47',
    who: 'Omar Haddad',
    mod: 'assets',
    what: 'Edited AST-004812 · Dell Latitude 7440',
    from: 'Web · 10.20.4.21',
    sec: false,
    data: true,
    meta: [['Role', 'Branch Manager'], ['Branch', 'Dubai HQ']],
    diff: [
      ['Custodian', 'Ravi Menon', 'Aisha Khan'],
      ['Location', 'Floor 3 › Finance', 'Floor 2 › IT Store'],
    ],
    link: '/assets/AST-004812',
    linkText: 'Open asset',
  },
  {
    id: 'EV-918176',
    when: 'Today 10:14',
    who: 'Ravi Menon',
    mod: 'audits',
    what: 'Started audit · Dubai HQ › Floor 3 › Finance',
    from: 'CW-C72-014',
    sec: false,
    data: false,
    meta: [['Role', 'Auditor'], ['Plan', 'Monthly · Dubai HQ'], ['Expected assets', '418']],
    diff: [],
    link: '/audits/today',
    linkText: 'Open audits',
  },
  {
    id: 'EV-918160',
    when: 'Today 09:58',
    who: 'Ravi Menon',
    mod: 'devices',
    what: 'Synced 1,048 scans',
    from: 'CW-C72-014',
    sec: false,
    data: false,
    meta: [['Batch', '3 uploads'], ['Duplicates dropped', '12']],
    diff: [],
    link: '/devices/handhelds/CW-C72-014',
    linkText: 'Open handheld',
  },
  {
    id: 'EV-918141',
    when: 'Today 08:12',
    who: "Joseph D'Souza",
    mod: 'users',
    what: 'Locked out after 5 wrong PINs',
    from: 'CW-C66-021',
    sec: true,
    data: false,
    meta: [['Role', 'Store Keeper'], ['Branch', 'Sharjah DC'], ['Alert sent to', 'Company Admin']],
    diff: [],
    link: '/users',
    linkText: 'Open user',
  },
  {
    id: 'EV-918122',
    when: 'Today 07:31',
    who: 'Unknown',
    mod: 'users',
    what: 'Failed web sign-in for sara.thomas (wrong password)',
    from: 'Web · 185.220.101.4 · Germany',
    sec: true,
    data: false,
    meta: [['Attempt', '2 of 5'], ['Blocked by', 'Not on allowed IP list'], ['Alert sent to', 'Sara Thomas']],
    diff: [],
    link: '',
    linkText: '',
  },
  {
    id: 'EV-918010',
    when: 'Yesterday 17:40',
    who: 'Sara Thomas',
    mod: 'devices',
    what: 'Disabled CW-C72-006 · reported lost',
    from: 'Web · 10.20.4.18',
    sec: true,
    data: true,
    meta: [['Reason', 'Reported lost at Jebel Ali Yard'], ['Second approver', 'Omar Haddad']],
    diff: [['Status', 'Online', 'Disabled']],
    link: '/devices/handhelds',
    linkText: 'Open handhelds',
  },
  {
    id: 'EV-917994',
    when: 'Yesterday 16:22',
    who: 'Ravi Menon',
    mod: 'tags',
    what: 'Assigned 120 tags · IT Hardware',
    from: 'CW-C72-014',
    sec: false,
    data: true,
    meta: [['Category', 'IT Hardware'], ['Location', 'Dubai HQ › Floor 3']],
    diff: [['Untagged in category', '642', '522']],
    link: '/tags/print',
    linkText: 'Open tags',
  },
  {
    id: 'EV-917950',
    when: 'Yesterday 15:03',
    who: 'Leena George',
    mod: 'missing',
    what: 'Approved write-off of 4 assets · AED 18,400',
    from: 'Web · 10.20.4.33',
    sec: false,
    data: true,
    meta: [['Requested by', 'Omar Haddad'], ['Approved by', 'Leena George (different person)']],
    diff: [['Status', 'Missing', 'Written off']],
    link: '/missing/write-offs',
    linkText: 'Open write-offs',
  },
];

const FILTERS = ['Last 7 days', 'User: All', 'Module: All', 'Branch: All', 'From: Web and handheld'];

export function ActivityPage() {
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { entries, recordActivity } = useActivity();
  const { enqueueJob } = useJobs();

  const viewState = searchParams.get('state');
  const [tab, setTab] = useState<ActivityTab>('all');
  const [selectedIndex, setSelectedIndex] = useState(0);
  const [search, setSearch] = useState('');
  const [showExport, setShowExport] = useState(false);
  const [exportPeriod, setExportPeriod] = useState('Last 7 days');
  const [exportFormat, setExportFormat] = useState('CSV');
  const [feedback, setFeedback] = useState<string | null>(null);

  const combinedLogs: SampleLogEntry[] = useMemo(() => {
    const liveMapped: SampleLogEntry[] = entries.map((e) => ({
      id: e.id,
      when: e.when,
      who: e.who,
      mod: e.module,
      what: e.summary,
      from: e.from,
      sec: !!e.isSecurity,
      data: !e.isSecurity,
      meta: e.reason ? [['Reason', e.reason]] : [['Source', e.from]],
      diff: e.diffs ? e.diffs.map((d) => [d.field, d.before, d.after]) : [],
      link: e.relatedPath ?? '',
      linkText: e.relatedLabel ? `Open ${e.relatedLabel.toLowerCase()}` : '',
    }));
    return [...liveMapped, ...SAMPLE_LOGS];
  }, [entries]);

  const filteredLogs = useMemo(() => {
    const q = search.trim().toLowerCase();
    return combinedLogs.filter((x) => {
      if (tab === 'sec' && !x.sec) return false;
      if (tab === 'data' && !x.data) return false;
      if (!q) return true;
      return (
        x.what.toLowerCase().includes(q) ||
        x.who.toLowerCase().includes(q) ||
        x.from.toLowerCase().includes(q) ||
        x.id.toLowerCase().includes(q)
      );
    });
  }, [combinedLogs, tab, search]);

  const safeIndex = Math.min(selectedIndex, Math.max(0, filteredLogs.length - 1));
  const selectedLog = filteredLogs[safeIndex];

  const handleStartExport = () => {
    const fmt = exportFormat.startsWith('JSON') ? 'JSON' : (exportFormat as 'CSV' | 'Excel');
    enqueueJob({
      title: `Activity log export (${exportPeriod} · ${exportFormat})`,
      kind: 'export',
      status: 'running',
      progress: 20,
      detail: `18,406 events · tamper-evident export`,
      format: fmt,
    });
    recordActivity({
      who: 'Company Admin',
      module: 'activity',
      summary: `Exported activity log (${exportPeriod}, ${exportFormat})`,
      from: 'Web · 10.20.4.18',
      isSecurity: true,
      relatedPath: '/reports/exports',
      relatedLabel: 'exports',
    });
    setShowExport(false);
    setFeedback(`Started activity log export (${exportFormat}). This export has been recorded in the log.`);
  };

  return (
    <AppShell activeModule="activity">
      <PageHeader
        module="activity"
        breadcrumbs={[{ label: 'Administration' }]}
        title="Activity log"
        actions={
          <div style={{ display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
            <span
              style={{
                display: 'inline-flex',
                alignItems: 'center',
                gap: 6,
                padding: '6px 10px',
                borderRadius: 999,
                background: '#E7F6EC',
                color: '#126B34',
                fontSize: 12,
                fontWeight: 600,
              }}
            >
              <span style={{ width: 6, height: 6, borderRadius: 999, background: '#126B34' }} />
              Log checked · no gaps or edits
            </span>
            <button
              type="button"
              onClick={() => setShowExport(true)}
              style={{
                height: 40,
                padding: '0 16px',
                border: 0,
                borderRadius: 10,
                background: '#1F5EFF',
                font: '600 14px Inter, sans-serif',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              Export
            </button>
          </div>
        }
      />

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Activity"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 4,
          borderBottom: '1px solid #E3E8F0',
        }}
      >
        {(
          [
            { key: 'all', name: 'All activity', n: '18,406' },
            { key: 'sec', name: 'Security', n: '214' },
            { key: 'data', name: 'Data changes', n: '6,932' },
          ] as const
        ).map((t) => {
          const on = tab === t.key;
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => {
                setTab(t.key);
                setSelectedIndex(0);
              }}
              style={{
                height: 40,
                padding: '0 14px',
                border: 0,
                borderBottom: `2px solid ${on ? '#334155' : 'transparent'}`,
                background: 'transparent',
                font: '600 14px Inter, sans-serif',
                color: on ? '#0B1B3F' : '#4A5A78',
                cursor: 'pointer',
              }}
            >
              {t.name}{' '}
              <span
                style={{
                  marginLeft: 4,
                  padding: '1px 7px',
                  borderRadius: 999,
                  background: '#EEF1F6',
                  color: '#3B4A63',
                  fontSize: 12,
                }}
              >
                {t.n}
              </span>
            </button>
          );
        })}
      </div>

      {/* Filters row */}
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
        <label
          style={{
            flex: '0 1 300px',
            display: 'flex',
            alignItems: 'center',
            gap: 8,
            height: 36,
            padding: '0 12px',
            border: '1px solid #D5DCE8',
            borderRadius: 9,
            background: '#FFFFFF',
            color: '#4A5A78',
          }}
        >
          <svg width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
            <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />
          </svg>
          <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}>Search activity</span>
          <input
            type="search"
            value={search}
            onChange={(e) => {
              setSearch(e.target.value);
              setSelectedIndex(0);
            }}
            placeholder="Asset ID, user, IP, handheld"
            style={{
              flex: 1,
              minWidth: 0,
              border: 0,
              outline: 0,
              font: '400 13px Inter, sans-serif',
              background: 'transparent',
              color: '#0B1B3F',
            }}
          />
        </label>
        {FILTERS.map((f) => (
          <button
            key={f}
            type="button"
            style={{
              height: 36,
              padding: '0 12px',
              border: '1px solid #D5DCE8',
              borderRadius: 9,
              background: '#FFFFFF',
              font: '600 13px Inter, sans-serif',
              color: '#33415C',
              cursor: 'pointer',
            }}
          >
            {f} ▾
          </button>
        ))}
      </div>

      {feedback && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: '#EEF1F6',
            color: '#1E293B',
            fontSize: 13,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{feedback}</span>
          <button
            type="button"
            aria-label="Dismiss notice"
            onClick={() => setFeedback(null)}
            style={{ border: 0, background: 'transparent', color: '#1E293B', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load activity log. Retry to verify chain integrity and reload events."
          onRetry={() => navigate('/activity')}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 380px', gap: 16 }}>
          <TableSkeleton rows={8} columns={4} />
          <CardSkeleton lines={8} />
        </div>
      ) : filteredLogs.length === 0 ? (
        <EmptyState
          module="activity"
          message="No activity events match your search."
          action={
            <button
              type="button"
              onClick={() => setSearch('')}
              style={{
                height: 36,
                padding: '0 14px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                background: '#FFFFFF',
                font: '600 13px Inter, sans-serif',
                color: '#0B1B3F',
                cursor: 'pointer',
              }}
            >
              Clear search
            </button>
          }
        />
      ) : (
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
          {/* Event table */}
          <section
            style={{
              flex: '1 1 642px',
              minWidth: 0,
              background: '#FFFFFF',
              border: '1px solid #E3E8F0',
              borderRadius: 14,
              overflow: 'hidden',
            }}
          >
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', minWidth: 720, borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>When</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Who</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>What happened</th>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>From</th>
                  </tr>
                </thead>
                <tbody>
                  {filteredLogs.map((l, idx) => {
                    const m = MODULES[l.mod];
                    const selected = idx === safeIndex;
                    return (
                      <tr
                        key={l.id}
                        onClick={() => setSelectedIndex(idx)}
                        style={{
                          borderTop: '1px solid #EEF1F6',
                          background: selected ? '#F3F6FD' : '#FFFFFF',
                          cursor: 'pointer',
                        }}
                      >
                        <td style={{ padding: '10px 16px', whiteSpace: 'nowrap', color: '#33415C', fontVariantNumeric: 'tabular-nums' }}>
                          {l.when}
                        </td>
                        <td style={{ padding: '10px 12px', whiteSpace: 'nowrap', fontWeight: 600 }}>{l.who}</td>
                        <td style={{ padding: '10px 12px' }}>
                          <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                            <span
                              style={{
                                padding: '2px 8px',
                                borderRadius: 999,
                                background: m.tintVar,
                                color: m.textVar,
                                fontSize: 11,
                                fontWeight: 700,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {MODULE_SHORT_NAME[l.mod]}
                            </span>
                            <span>{l.what}</span>
                            {l.sec && (
                              <span
                                style={{
                                  padding: '2px 7px',
                                  borderRadius: 999,
                                  background: '#FDEEEE',
                                  color: '#A61B1B',
                                  fontSize: 11,
                                  fontWeight: 700,
                                }}
                              >
                                Security
                              </span>
                            )}
                          </span>
                        </td>
                        <td style={{ padding: '10px 16px', whiteSpace: 'nowrap', color: '#6B7A95' }}>{l.from}</td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
            <div
              style={{
                padding: '12px 16px',
                borderTop: '1px solid #EEF1F6',
                display: 'flex',
                justifyContent: 'space-between',
                fontSize: 13,
                color: '#4A5A78',
              }}
            >
              <span>Showing {filteredLogs.length} of 18,406 events in the last 7 days</span>
              <span style={{ color: '#1F5EFF', fontWeight: 600 }}>Load older</span>
            </div>
          </section>

          {/* Right detail panel */}
          {selectedLog && (
            <aside
              style={{
                flex: '0 1 418px',
                background: '#FFFFFF',
                border: '1px solid #E3E8F0',
                borderRadius: 14,
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <span
                  style={{
                    padding: '2px 8px',
                    borderRadius: 999,
                    background: MODULES[selectedLog.mod].tintVar,
                    color: MODULES[selectedLog.mod].textVar,
                    fontSize: 11,
                    fontWeight: 700,
                  }}
                >
                  {MODULE_SHORT_NAME[selectedLog.mod]}
                </span>
                <span style={{ fontSize: 12, color: '#6B7A95' }}>Event {selectedLog.id}</span>
              </div>
              <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 17, fontWeight: 700 }}>
                {selectedLog.what}
              </h2>
              {[
                ['When', selectedLog.when],
                ['Who', selectedLog.who],
                ['From', selectedLog.from],
                ...selectedLog.meta,
              ].map(([k, v]) => (
                <div
                  key={k}
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    gap: 12,
                    padding: '7px 0',
                    borderTop: '1px solid #EEF1F6',
                    fontSize: 13,
                  }}
                >
                  <span style={{ color: '#4A5A78' }}>{k}</span>
                  <span style={{ fontWeight: 600, textAlign: 'right' }}>{v}</span>
                </div>
              ))}

              {selectedLog.diff.length > 0 && (
                <>
                  <h3 style={{ margin: '6px 0 0', fontSize: 14, fontWeight: 700 }}>Changes</h3>
                  {selectedLog.diff.map(([f, a, b]) => (
                    <div
                      key={f}
                      style={{
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 4,
                        padding: '8px 10px',
                        border: '1px solid #EEF1F6',
                        borderRadius: 10,
                        fontSize: 13,
                      }}
                    >
                      <span style={{ fontSize: 12, fontWeight: 600, color: '#4A5A78' }}>{f}</span>
                      <span style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 6 }}>
                        <span
                          style={{
                            padding: '2px 6px',
                            borderRadius: 6,
                            background: '#FDEEEE',
                            color: '#A61B1B',
                            textDecoration: 'line-through',
                          }}
                        >
                          {a}
                        </span>
                        →
                        <span
                          style={{
                            padding: '2px 6px',
                            borderRadius: 6,
                            background: '#E7F6EC',
                            color: '#126B34',
                          }}
                        >
                          {b}
                        </span>
                      </span>
                    </div>
                  ))}
                </>
              )}

              {selectedLog.link && (
                <Link
                  to={selectedLog.link}
                  style={{
                    alignSelf: 'flex-start',
                    font: '600 13px Inter, sans-serif',
                    color: '#1F5EFF',
                    textDecoration: 'none',
                  }}
                >
                  {selectedLog.linkText} →
                </Link>
              )}

              <span style={{ fontSize: 12, color: '#6B7A95' }}>
                Entries can&apos;t be edited or deleted. Each one is linked to the one before, so a missing or changed entry shows up.
              </span>
            </aside>
          )}
        </div>
      )}

      {/* Export activity log modal */}
      <ModalWindow
        open={showExport}
        onClose={() => setShowExport(false)}
        module="activity"
        title="Export activity log"
        subtitle="Uses the filters on screen"
        width={540}
        topOffset={120}
        footer={
          <>
            <button
              type="button"
              onClick={() => setShowExport(false)}
              style={{
                height: 42,
                padding: '0 16px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                background: '#FFFFFF',
                font: '600 14px Inter, sans-serif',
                color: '#0B1B3F',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleStartExport}
              style={{
                height: 42,
                padding: '0 18px',
                border: 0,
                borderRadius: 10,
                background: '#1F5EFF',
                font: '600 14px Inter, sans-serif',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              Start export
            </button>
          </>
        }
      >
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Period
            <select
              value={exportPeriod}
              onChange={(e) => setExportPeriod(e.target.value)}
              style={{
                height: 40,
                padding: '0 8px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                font: '400 14px Inter, sans-serif',
                background: '#FFFFFF',
                color: '#0B1B3F',
              }}
            >
              <option>Last 7 days</option>
              <option>Last 30 days</option>
              <option>Custom range</option>
            </select>
          </label>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Format
            <select
              value={exportFormat}
              onChange={(e) => setExportFormat(e.target.value)}
              style={{
                height: 40,
                padding: '0 8px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                font: '400 14px Inter, sans-serif',
                background: '#FFFFFF',
                color: '#0B1B3F',
              }}
            >
              <option>CSV</option>
              <option>Excel</option>
              <option>JSON (with chain proof)</option>
            </select>
          </label>
        </div>
        <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 }}>
          <input type="checkbox" defaultChecked />
          Include before → after values
        </label>
        <label style={{ display: 'flex', gap: 10, alignItems: 'center', fontSize: 13 }}>
          <input type="checkbox" />
          Include IP addresses and handheld IDs
        </label>
        <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', color: '#4A5A78', fontSize: 13 }}>
          18,406 events. The export runs in the background and appears in Reports › Exports. Exporting the log is itself logged.
        </div>
      </ModalWindow>
    </AppShell>
  );
}
