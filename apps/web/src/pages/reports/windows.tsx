import { useEffect, useState, type CSSProperties } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn, disabledStyle } from '../audits/auditsUi';
import { useSubmit } from '../operations/opsUi';
import { api, FORMAT_LABEL, type Definition, type SavedReport } from './reportsApi';

const PINK = '#DB2777';
const noteStyle: CSSProperties = { margin: 0, padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', fontSize: 13, color: '#4A5A78' };
const check: CSSProperties = { display: 'flex', gap: 10, alignItems: 'flex-start', fontSize: 13 };
const body: CSSProperties = { display: 'flex', flexDirection: 'column', gap: 12 };

function Footer({ onClose, onSubmit, label, busy, disabled }: { onClose: () => void; onSubmit: () => void; label: string; busy: boolean; disabled?: boolean }) {
  return (
    <>
      <button type="button" style={secondaryBtn} onClick={onClose}>
        Cancel
      </button>
      <button type="button" style={disabledStyle(primaryBtn, busy || Boolean(disabled))} disabled={busy || disabled} onClick={onSubmit}>
        {busy ? 'Working…' : label}
      </button>
    </>
  );
}

export function ExportWindow({
  def,
  rowCount,
  onClose,
  onStart,
}: {
  def: Definition;
  rowCount: number | null;
  onClose: () => void;
  onStart: (opts: { format: 'xlsx' | 'pdf' | 'csv'; includeChart: boolean; includeRows: boolean }) => Promise<void>;
}) {
  const [format, setFormat] = useState<'xlsx' | 'pdf' | 'csv'>('xlsx');
  const [includeChart, setIncludeChart] = useState(true);
  const [includeRows, setIncludeRows] = useState(false);
  const { busy, error, run } = useSubmit();
  const offersRows = def.viewType === 'graph' && def.canExportRows;
  return (
    <ModalWindow
      open
      onClose={onClose}
      module="reports"
      title="Export report"
      subtitle={def.title}
      width={560}
      footer={<Footer onClose={onClose} busy={busy} label="Start export" onSubmit={() => void run(() => onStart({ format, includeChart, includeRows: offersRows && includeRows }))} />}
    >
      <div style={body}>
        {error && <Notice tone="error">{error}</Notice>}
        <fieldset style={{ border: 0, padding: 0, margin: 0 }}>
          <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 6, padding: 0 }}>Format</legend>
          <div style={{ display: 'flex', gap: 8 }}>
            {(['xlsx', 'pdf', 'csv'] as const).map((f) => (
              <label key={f} style={{ flex: 1, display: 'flex', gap: 10, alignItems: 'center', padding: '10px 16px', borderRadius: 10, cursor: 'pointer', border: format === f ? `2px solid ${PINK}` : '1px solid #D5DCE8', background: format === f ? '#FDEDF4' : '#FFFFFF', fontSize: 14 }}>
                <input type="radio" name="format" checked={format === f} onChange={() => setFormat(f)} />
                {FORMAT_LABEL[f]}
              </label>
            ))}
          </div>
        </fieldset>
        {def.viewType === 'graph' && (
          <label style={check}>
            <input type="checkbox" checked={includeChart} disabled={format === 'csv'} onChange={(e) => setIncludeChart(e.target.checked)} />
            <span>
              Include the chart (PDF and Excel)
              <span style={{ display: 'block', color: '#6B7A95', fontSize: 12 }}>Excel shows it as bars inside the cells.</span>
            </span>
          </label>
        )}
        {offersRows && (
          <label style={check}>
            <input type="checkbox" checked={includeRows} onChange={(e) => setIncludeRows(e.target.checked)} />
            Include asset-level rows{rowCount && rowCount > 5000 ? ` (${rowCount.toLocaleString('en-US')} rows · runs in the background)` : rowCount !== null ? ` (${rowCount.toLocaleString('en-US')} rows)` : ''}
          </label>
        )}
        {format === 'pdf' && <p style={noteStyle}>PDF shows at most 2,000 rows. Excel and CSV carry all of them.</p>}
        <p style={noteStyle}>Cells starting with = + - @ are made safe so they can't run as formulas in Excel. The export is logged.</p>
      </div>
    </ModalWindow>
  );
}

export function SaveViewWindow({ def, filters, onClose, onSaved }: { def: Definition; filters: Record<string, string>; onClose: () => void; onSaved: (id: string, name: string) => void }) {
  const [name, setName] = useState('');
  const [roles, setRoles] = useState<Array<{ id: string; name: string }>>([]);
  const [shared, setShared] = useState<string[]>([]);
  const { busy, error, run } = useSubmit();
  useEffect(() => {
    if (def.canSchedule) void api<{ roles: Array<{ id: string; name: string }> }>('/api/reports/recipients').then((r) => setRoles(r.roles)).catch(() => {});
  }, [def.canSchedule]);
  return (
    <ModalWindow
      open
      onClose={onClose}
      module="reports"
      title="Save view"
      subtitle={def.title}
      width={520}
      footer={
        <Footer
          onClose={onClose}
          busy={busy}
          disabled={!name.trim()}
          label="Save view"
          onSubmit={() =>
            void run(async () => {
              const { id } = await api<{ id: string }>('/api/reports/saved', 'POST', { name: name.trim(), reportKey: def.key, filters, sharedRoleIds: shared });
              onSaved(id, name.trim());
            })
          }
        />
      }
    >
      <div style={body}>
        {error && <Notice tone="error">{error}</Notice>}
        <label style={labelStyle}>
          Name
          <input style={inputStyle} value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
        </label>
        {roles.length > 0 && (
          <fieldset style={{ border: 0, padding: 0, margin: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
            <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 6, padding: 0 }}>Share with roles</legend>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 12 }}>
              {roles.map((r) => (
                <label key={r.id} style={check}>
                  <input type="checkbox" checked={shared.includes(r.id)} onChange={(e) => setShared((s) => (e.target.checked ? [...s, r.id] : s.filter((x) => x !== r.id)))} />
                  {r.name}
                </label>
              ))}
            </div>
          </fieldset>
        )}
        <p style={noteStyle}>The current filters are saved. People you share it with only ever see their own branches.</p>
      </div>
    </ModalWindow>
  );
}

const PERIODS = [
  ['saved', 'The saved period'],
  ['yesterday', 'Previous day'],
  ['last_week', 'Previous week'],
  ['last_month', 'Previous month'],
  ['last_quarter', 'Previous quarter'],
  ['month_to_date', 'Month to date'],
];

/** Schedules a saved report. From the viewer, the view is saved first under `saveAs`. */
export function ScheduleWindow({
  title,
  saved,
  saveAs,
  hasPeriod,
  onClose,
  onDone,
}: {
  title: string;
  saved: SavedReport | null;
  saveAs?: { reportKey: string; filters: Record<string, string> };
  hasPeriod: boolean;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [choices, setChoices] = useState<{ roles: Array<{ id: string; name: string }>; users: Array<{ id: string; name: string }> }>({ roles: [], users: [] });
  const [frequency, setFrequency] = useState(saved?.frequency ?? 'monthly');
  const [day, setDay] = useState(saved?.dayOfWeek ?? 1);
  const [time, setTime] = useState(saved?.time ?? '07:00');
  const [format, setFormat] = useState(saved?.format ?? 'pdf');
  const [period, setPeriod] = useState(saved?.period ?? (hasPeriod ? 'last_month' : 'saved'));
  const [userIds, setUserIds] = useState<string[]>(saved?.userIds ?? []);
  const [roleIds, setRoleIds] = useState<string[]>(saved?.roleIds ?? []);
  const [paused, setPaused] = useState(Boolean(saved?.paused));
  const [createdId, setCreatedId] = useState<string | null>(null);
  const { busy, error, run } = useSubmit();

  useEffect(() => {
    void api<typeof choices>('/api/reports/recipients').then(setChoices).catch(() => {});
  }, []);

  const chips = [
    ...roleIds.map((id) => ({ id, kind: 'role' as const, name: `${choices.roles.find((r) => r.id === id)?.name ?? '…'} role` })),
    ...userIds.map((id) => ({ id, kind: 'user' as const, name: choices.users.find((u) => u.id === id)?.name ?? '…' })),
  ];

  const submit = () =>
    run(async () => {
      let id = saved?.id ?? createdId;
      if (!id) {
        id = (await api<{ id: string }>('/api/reports/saved', 'POST', { name: title, reportKey: saveAs!.reportKey, filters: saveAs!.filters })).id;
        // Kept so a corrected second attempt does not save the view twice
        setCreatedId(id);
      }
      await api(`/api/reports/saved/${id}/schedule`, 'PUT', { frequency, time, dayOfWeek: day, format, period, userIds, roleIds, paused });
      onDone('Schedule saved. Recipients get a notification with a sign-in link.');
    });

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="reports"
      title="Schedule email"
      subtitle={title}
      width={560}
      footer={
        <>
          {saved?.frequency && (
            <button
              type="button"
              style={{ ...secondaryBtn, color: '#A61B1B', marginRight: 'auto' }}
              onClick={() =>
                void run(async () => {
                  await api(`/api/reports/saved/${saved.id}/schedule`, 'DELETE');
                  onDone('Schedule removed.');
                })
              }
            >
              Remove schedule
            </button>
          )}
          <Footer onClose={onClose} busy={busy} disabled={chips.length === 0} label="Save schedule" onSubmit={() => void submit()} />
        </>
      }
    >
      <div style={body}>
        {error && <Notice tone="error">{error}</Notice>}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 12 }}>
          <label style={labelStyle}>
            How often
            <select style={inputStyle} value={frequency} onChange={(e) => setFrequency(e.target.value as typeof frequency)}>
              <option value="daily">Daily</option>
              <option value="weekly">Weekly</option>
              <option value="monthly">Monthly · 1st working day</option>
              <option value="quarterly">Quarterly · 1st working day</option>
            </select>
          </label>
          <label style={labelStyle}>
            Time
            <input type="time" style={inputStyle} value={time} onChange={(e) => setTime(e.target.value)} />
          </label>
          {frequency === 'weekly' && (
            <label style={labelStyle}>
              Day
              <select style={inputStyle} value={day} onChange={(e) => setDay(Number(e.target.value))}>
                {['Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday', 'Sunday'].map((d, i) => (
                  <option key={d} value={i + 1}>
                    {d}
                  </option>
                ))}
              </select>
            </label>
          )}
          <label style={labelStyle}>
            Format
            <select style={inputStyle} value={format} onChange={(e) => setFormat(e.target.value as typeof format)}>
              <option value="pdf">PDF</option>
              <option value="xlsx">Excel</option>
              <option value="csv">CSV</option>
            </select>
          </label>
          {hasPeriod && (
            <label style={labelStyle}>
              Period
              <select style={inputStyle} value={period} onChange={(e) => setPeriod(e.target.value)}>
                {PERIODS.map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </select>
            </label>
          )}
        </div>
        <div>
          <span style={{ fontSize: 12, fontWeight: 600 }}>Recipients (users only)</span>
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, marginTop: 6, alignItems: 'center' }}>
            {chips.map((c) => (
              <button
                key={c.id}
                type="button"
                aria-label={`Remove ${c.name}`}
                onClick={() => (c.kind === 'role' ? setRoleIds((ids) => ids.filter((x) => x !== c.id)) : setUserIds((ids) => ids.filter((x) => x !== c.id)))}
                style={{ border: 0, borderRadius: 999, padding: '6px 12px', background: '#FDEDF4', color: '#A01A56', font: '600 13px Inter, sans-serif', cursor: 'pointer' }}
              >
                {c.name} ×
              </button>
            ))}
            <select
              aria-label="Add a user or role"
              style={{ ...inputStyle, width: 210, borderStyle: 'dashed' }}
              value=""
              onChange={(e) => {
                const [kind, id] = e.target.value.split(':');
                if (kind === 'role') setRoleIds((ids) => [...ids, id]);
                if (kind === 'user') setUserIds((ids) => [...ids, id]);
              }}
            >
              <option value="">Add a user or role</option>
              <optgroup label="Roles">
                {choices.roles.filter((r) => !roleIds.includes(r.id)).map((r) => (
                  <option key={r.id} value={`role:${r.id}`}>
                    {r.name}
                  </option>
                ))}
              </optgroup>
              <optgroup label="Users">
                {choices.users.filter((u) => !userIds.includes(u.id)).map((u) => (
                  <option key={u.id} value={`user:${u.id}`}>
                    {u.name}
                  </option>
                ))}
              </optgroup>
            </select>
          </div>
        </div>
        {saved?.frequency && (
          <label style={check}>
            <input type="checkbox" checked={paused} onChange={(e) => setPaused(e.target.checked)} />
            Paused
          </label>
        )}
        {saved?.lastError && <Notice tone="warning">{saved.lastError}</Notice>}
        <p style={noteStyle}>
          Each recipient only sees the branches they have access to. They get a notification in the app with a link that needs sign-in; the file is never attached. Email delivery starts when mail settings are added.
        </p>
      </div>
    </ModalWindow>
  );
}
