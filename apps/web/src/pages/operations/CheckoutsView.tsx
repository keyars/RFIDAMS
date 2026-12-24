import { useBranchFilter } from '../../context/BranchContext';
import { useState } from 'react';
import { Link } from 'react-router-dom';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, KpiTile, labelStyle, linkBtn, Notice, Pager, primaryBtn, secondaryBtn, smallBtn, tdStyle, thStyle } from '../audits/auditsUi';
import { AssetPicker } from './AssetPicker';
import { TaglessChecklistModal } from './TaglessChecklistModal';
import { api, num, plural, shortDate, type CheckoutList, type CheckoutRow, type OpsOptions } from './operationsApi';
import { Chip, kpiGrid, linkStyle, SideNote, SideTitle, Split, subStyle, TableCard, useLoad, useSubmit } from './opsUi';

export interface CheckoutFilters {
  status: string;
  branchId: string;
  q: string;
}

const STATUSES = [['all', 'All statuses'], ['overdue', 'Overdue'], ['leaving', 'Leaving'], ['due_soon', 'Due soon'], ['on_time', 'Checked out']] as const;

export const checkoutParams = (f: CheckoutFilters) => ({ ...(f.status !== 'all' && { status: f.status }), ...(f.branchId && { branchId: f.branchId }), ...(f.q.trim() && { q: f.q.trim() }) });

export function CheckoutsView({ options, filters, onFilters, tick, canManage, onClearance, onChanged }: {
  options: OpsOptions;
  filters: CheckoutFilters;
  onFilters: (f: CheckoutFilters) => void;
  tick: number;
  canManage: boolean;
  onClearance: (employeeId: string) => void;
  onChanged: (message: string) => void;
}) {
  const { canViewAll } = useBranchFilter();
  const [page, setPage] = useState(1);
  const [open, setOpen] = useState<CheckoutRow | null>(null);
  const [issueOpen, setIssueOpen] = useState(false);
  const [checklistOpen, setChecklistOpen] = useState(false);
  const [printingQr, setPrintingQr] = useState(false);

  const downloadQrSheet = async () => {
    setPrintingQr(true);
    try {
      const res = await fetch('/api/hybrid/qr-sheet.pdf', {
        method: 'POST',
        credentials: 'include',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ branchId: filters.branchId || undefined, onlyNonRfid: false }),
      });
      if (!res.ok) throw new Error('Could not generate A4 QR label sheet.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `ASSETLite-QR-Labels-${new Date().toISOString().slice(0, 10)}.pdf`;
      a.click();
      URL.revokeObjectURL(url);
    } catch {
      // handled silently
    } finally {
      setPrintingQr(false);
    }
  };
  const query = new URLSearchParams({ ...checkoutParams(filters), page: String(page) }).toString();
  const { data, error, reload } = useLoad(() => api<CheckoutList>(`/api/operations/checkouts?${query}`), query, tick);
  const analyticsQuery = filters.branchId ? `?branchId=${encodeURIComponent(filters.branchId)}` : '';
  const { data: usageStats } = useLoad(
    () => api<{
      byMode: { rfid: number; qr_barcode: number; tagless: number };
      topUsed: Array<{ assetId: string; assetCode: string; name: string; usageCount: number; totalUsageMinutes: number }>;
    }>(`/api/operations/usage-analytics${analyticsQuery}`),
    analyticsQuery,
    tick,
  );
  const set = (patch: Partial<CheckoutFilters>) => {
    setPage(1);
    onFilters({ ...filters, ...patch });
  };

  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  const k = data?.kpis;
  const first = data?.clearance[0];

  return (
    <>
      {k && (
        <div style={kpiGrid}>
          <KpiTile label="Checked out now" value={num(k.checkedOut)} sub={`to ${plural(k.employees, 'employee')}`} color="#035C8F" onClick={() => set({ status: 'all' })} />
          <KpiTile label="Overdue" value={num(k.overdue)} sub={k.overdue && k.oldestDays !== null ? `oldest ${plural(k.oldestDays, 'day')}` : 'nothing overdue'} color="#A61B1B" onClick={() => set({ status: 'overdue' })} />
          <KpiTile label="Due this week" value={num(k.dueSoon)} sub={`${plural(k.remindersSent, 'reminder')} sent`} color="#8A4B00" onClick={() => set({ status: 'due_soon' })} />
          <KpiTile label="Leaving this month" value={num(k.leavingThisMonth)} sub="need clearance" onClick={() => set({ status: 'leaving' })} />
        </div>
      )}

      <Split
        side={
          <>
            <SideTitle>Clearance needed</SideTitle>
            {!data ? null : data.clearance.length === 0 ? (
              <p style={{ margin: 0, fontSize: 13, color: '#4A5A78' }}>No leaver is holding assets.</p>
            ) : (
              <>
                {data.clearance.map((c, i) => (
                  <button key={c.employeeId} type="button" onClick={() => onClearance(c.employeeId)} style={{ border: 0, background: 'transparent', padding: 0, textAlign: 'left', cursor: 'pointer', font: 'inherit', color: 'inherit' }}>
                    <SideNote title={`${c.code} · ${c.jobTitle ?? c.name}`} text={`Last day ${shortDate(c.leftOn)} · ${plural(c.held, 'asset')} still held`} tint={i === 0 ? '#FDF6F6' : '#F7F9FC'} />
                  </button>
                ))}
                {data.clearanceTotal > data.clearance.length && <span style={{ fontSize: 12, color: '#4A5A78' }}>and {num(data.clearanceTotal - data.clearance.length)} more</span>}
                {first && <button type="button" style={secondaryBtn} onClick={() => onClearance(first.employeeId)}>Open clearance for {first.code}</button>}
              </>
            )}

            {usageStats && (
              <div style={{ marginTop: 18, paddingTop: 14, borderTop: '1px solid #E5EAF0', display: 'flex', flexDirection: 'column', gap: 10 }}>
                <SideTitle>Tracking Modes &amp; Most Used</SideTitle>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, 1fr)', gap: 6, fontSize: 11, textAlign: 'center' }}>
                  <div style={{ background: '#E6F4F1', color: '#0F5C5C', borderRadius: 8, padding: '6px 4px', fontWeight: 700 }}>
                    {num(usageStats.byMode.rfid)}<div style={{ fontWeight: 500, fontSize: 10 }}>RFID</div>
                  </div>
                  <div style={{ background: '#EFF6FF', color: '#1D4ED8', borderRadius: 8, padding: '6px 4px', fontWeight: 700 }}>
                    {num(usageStats.byMode.qr_barcode)}<div style={{ fontWeight: 500, fontSize: 10 }}>QR</div>
                  </div>
                  <div style={{ background: '#FEF3C7', color: '#92400E', borderRadius: 8, padding: '6px 4px', fontWeight: 700 }}>
                    {num(usageStats.byMode.tagless)}<div style={{ fontWeight: 500, fontSize: 10 }}>Tagless</div>
                  </div>
                </div>
                {usageStats.topUsed.length > 0 && (
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                    <div style={{ fontSize: 11, fontWeight: 700, color: '#5A7678', textTransform: 'uppercase' }}>Top Used Assets</div>
                    {usageStats.topUsed.slice(0, 5).map((u) => (
                      <Link key={u.assetId} to={`/assets/${u.assetId}/custody`} style={{ ...linkStyle, display: 'flex', justifyContent: 'space-between', fontSize: 12, padding: '4px 0', borderBottom: '1px solid #F1F5F9' }}>
                        <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap', maxWidth: 165 }}>
                          <strong>{u.assetCode}</strong> · {u.name}
                        </span>
                        <span style={{ fontWeight: 700, color: '#0F5C5C', flexShrink: 0 }}>{u.usageCount}×</span>
                      </Link>
                    ))}
                  </div>
                )}
              </div>
            )}
          </>
        }
      >
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input type="search" aria-label="Search check-outs" placeholder="Search asset or employee" value={filters.q} onChange={(e) => set({ q: e.target.value })} style={{ ...inputStyle, flex: '1 1 180px' }} />
          <select aria-label="Filter by status" value={filters.status} onChange={(e) => set({ status: e.target.value })} style={inputStyle}>
            {STATUSES.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
          </select>
          <select aria-label="Filter by branch" value={filters.branchId} onChange={(e) => set({ branchId: e.target.value })} style={inputStyle}>
            {canViewAll && <option value="">All branches</option>}
            {options.branches.filter((b) => b.inScope).map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
          </select>
          {canManage && (
            <>
              <button type="button" style={primaryBtn} onClick={() => setIssueOpen(true)}>+ Issue Asset (No RFID)</button>
              <button type="button" style={secondaryBtn} onClick={() => setChecklistOpen(true)}>Tagless Checklist</button>
            </>
          )}
          <button type="button" style={secondaryBtn} disabled={printingQr} onClick={() => void downloadQrSheet()}>
            {printingQr ? 'Generating…' : 'Print A4 QR Sheet'}
          </button>
        </div>

        {!data ? (
          <><CardSkeleton lines={2} /><TableSkeleton rows={6} columns={5} /></>
        ) : data.rows.length === 0 ? (
          <EmptyState module="operations" message="No check-out matches these filters. Use '+ Issue Asset (No RFID)' above or a handheld scanner." />
        ) : (
          <TableCard label="Check-outs">
            <thead>
              <tr>
                <th style={thStyle}>Asset</th>
                <th style={thStyle}>Employee</th>
                <th style={thStyle}>Checked out</th>
                <th style={thStyle}>Due</th>
                <th style={thStyle}>Status</th>
              </tr>
            </thead>
            <tbody>
              {data.rows.map((r) => (
                <tr key={r.id}>
                  <td style={tdStyle}><button type="button" style={linkBtn} onClick={() => setOpen(r)}>{r.assetCode}</button><span style={subStyle}>{r.assetName}</span></td>
                  <td style={tdStyle}>{r.employeeCode}<span style={subStyle}>{r.department ?? r.employeeName}</span></td>
                  <td style={tdStyle}>{shortDate(r.checkedOutAt)}<span style={subStyle}>{r.checkedOutBy}{r.signed ? ' · signed' : ''}</span></td>
                  <td style={tdStyle}>{shortDate(r.dueAt)}</td>
                  <td style={tdStyle}><Chip label={r.statusLabel} /></td>
                </tr>
              ))}
            </tbody>
          </TableCard>
        )}
        {data && <Pager page={page} pageSize={data.pageSize} total={data.total} onPage={setPage} label="Check-out pages" />}
      </Split>

      {open && (
        <CheckoutModal
          row={open}
          canManage={canManage}
          onClose={() => setOpen(null)}
          onClearance={() => { setOpen(null); onClearance(open.employeeId); }}
          onDone={(message) => { setOpen(null); onChanged(message); }}
        />
      )}

      {issueOpen && (
        <WebIssueModal
          branchId={filters.branchId || options.branches.find((b) => b.inScope)?.id || ''}
          onClose={() => setIssueOpen(false)}
          onDone={(message) => { setIssueOpen(false); onChanged(message); }}
        />
      )}
      {checklistOpen && (
        <TaglessChecklistModal
          branchId={filters.branchId || undefined}
          onClose={() => setChecklistOpen(false)}
          onDone={(message) => { setChecklistOpen(false); onChanged(message); }}
        />
      )}
    </>
  );
}

function WebIssueModal({ branchId, onClose, onDone }: { branchId: string; onClose: () => void; onDone: (msg: string) => void }) {
  const [empQ, setEmpQ] = useState('');
  const [emps, setEmps] = useState<Array<{ id: string; code: string; name: string }>>([]);
  const [emp, setEmp] = useState<{ id: string; code: string; name: string } | null>(null);
  const [selected, setSelected] = useState<Map<string, string>>(() => new Map());
  const [dueDate, setDueDate] = useState('');
  const [condition, setCondition] = useState<'excellent' | 'good' | 'fair' | 'poor'>('good');
  const [purpose, setPurpose] = useState('');
  const { busy, error, run } = useSubmit();

  const searchEmp = (v: string) => {
    setEmpQ(v);
    if (v.trim().length < 2) { setEmps([]); return; }
    void api<{ employees: Array<{ id: string; code: string; name: string }> }>(`/api/operations/employees?q=${encodeURIComponent(v.trim())}`)
      .then((r) => setEmps(r.employees))
      .catch(() => setEmps([]));
  };

  const submit = () =>
    void run(async () => {
      if (!emp || selected.size === 0) return;
      const assetIds = Array.from(selected.keys());
      await api('/api/operations/checkouts', 'POST', {
        employeeId: emp.id,
        assetIds,
        dueDate: dueDate || null,
        condition,
        purpose: purpose.trim() || null,
        channel: 'web',
      });
      onDone(`Issued ${plural(assetIds.length, 'asset')} to ${emp.name} (${emp.code}).`);
    });

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title="Issue Asset (Web / No RFID)"
      subtitle="Check out one or more assets to an employee without needing an RFID scanner"
      topOffset={50}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button type="button" style={disabledStyle(primaryBtn, busy || !emp || selected.size === 0)} disabled={busy || !emp || selected.size === 0} onClick={submit}>
            Issue {selected.size > 0 ? `(${selected.size})` : ''}
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <label style={labelStyle}>
          1. Select employee
          {emp ? (
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', padding: '8px 10px', border: '1px solid #0F5C5C', borderRadius: 8, background: '#E6F4F1', fontSize: 13 }}>
              <span><strong>{emp.name}</strong> ({emp.code})</span>
              <button type="button" style={smallBtn} onClick={() => setEmp(null)}>Change</button>
            </div>
          ) : (
            <>
              <input style={inputStyle} placeholder="Type employee name or code…" value={empQ} onChange={(e) => searchEmp(e.target.value)} />
              {emps.length > 0 && (
                <div style={{ border: '1px solid #D5E2E2', borderRadius: 8, maxHeight: 130, overflowY: 'auto', background: '#FFF' }}>
                  {emps.map((e) => (
                    <button key={e.id} type="button" onClick={() => { setEmp(e); setEmpQ(''); setEmps([]); }}
                      style={{ display: 'block', width: '100%', textAlign: 'left', padding: '7px 10px', border: 0, borderBottom: '1px solid #F0F4F4', background: 'transparent', cursor: 'pointer', fontSize: 13 }}>
                      <strong>{e.name}</strong> · {e.code}
                    </button>
                  ))}
                </div>
              )}
            </>
          )}
        </label>

        <div>
          <div style={{ fontSize: 12, fontWeight: 700, color: '#334155', marginBottom: 4 }}>2. Select asset(s) to issue</div>
          <AssetPicker branchId={branchId} selected={selected} onChange={setSelected} />
        </div>

        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10 }}>
          <label style={labelStyle}>Due date (optional)<input type="date" style={inputStyle} min={new Date().toISOString().slice(0, 10)} value={dueDate} onChange={(e) => setDueDate(e.target.value)} /></label>
          <label style={labelStyle}>Condition out
            <select style={inputStyle} value={condition} onChange={(e) => setCondition(e.target.value as 'excellent' | 'good' | 'fair' | 'poor')}>
              <option value="excellent">Excellent</option><option value="good">Good</option><option value="fair">Fair</option><option value="poor">Poor</option>
            </select>
          </label>
        </div>
        <label style={labelStyle}>Purpose / Project (optional)<input style={inputStyle} placeholder="e.g., Field deployment, Desk allocation" value={purpose} onChange={(e) => setPurpose(e.target.value)} /></label>
      </div>
    </ModalWindow>
  );
}

function CheckoutModal({ row, canManage, onClose, onClearance, onDone }: { row: CheckoutRow; canManage: boolean; onClose: () => void; onClearance: () => void; onDone: (message: string) => void }) {
  const [due, setDue] = useState('');
  const [note, setNote] = useState('');
  const { busy, error, run } = useSubmit();
  const post = (action: string, body: unknown, message: string) =>
    void run(async () => {
      await api(`/api/operations/checkouts/${row.id}/${action}`, 'POST', body);
      onDone(message);
    });

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title={`Check-out ${row.code}`}
      subtitle={`${row.assetCode} · ${row.assetName}`}
      topOffset={60}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Close</button>
          <button type="button" style={secondaryBtn} onClick={onClearance}>Open clearance for {row.employeeCode}</button>
          {canManage && <button type="button" style={disabledStyle(secondaryBtn, busy)} disabled={busy} onClick={() => post('remind', {}, `Reminder saved for ${row.employeeCode} and their manager.`)}>Send reminder</button>}
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <p style={{ margin: 0 }}>
          <strong>{row.employeeCode}</strong> · {row.employeeName}{row.department ? ` · ${row.department}` : ''}<br />
          Checked out {shortDate(row.checkedOutAt)} by {row.checkedOutBy} · due {shortDate(row.dueAt)} <Chip label={row.statusLabel} />
          {row.remindedAt && <><br />Last reminder {shortDate(row.remindedAt)}</>}
        </p>
        <Link to={`/assets/${row.assetCode}`} style={linkStyle}>Open asset record</Link>
        {canManage && (
          <>
            <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
              <label style={labelStyle}>
                New due date
                <input type="date" style={inputStyle} value={due} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setDue(e.target.value)} />
              </label>
              <button type="button" style={disabledStyle(smallBtn, busy || !due)} disabled={busy || !due} onClick={() => post('extend', { dueDate: due }, `${row.assetCode} is now due ${shortDate(due)}.`)}>Change due date</button>
            </div>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6, borderTop: '1px solid #EEF1F6', paddingTop: 12 }}>
              <label style={labelStyle}>
                Return without scan (note required)
                <input style={inputStyle} value={note} maxLength={500} placeholder="Why can it not be scanned?" onChange={(e) => setNote(e.target.value)} />
              </label>
              <span style={{ fontSize: 12, color: '#6B7A95' }}>Normally items are returned by scanning them in on a handheld.</span>
              <button type="button" style={{ ...disabledStyle(smallBtn, busy || note.trim().length < 3), alignSelf: 'flex-start' }} disabled={busy || note.trim().length < 3} onClick={() => post('close', { note: note.trim() }, `${row.assetCode} marked returned without scan.`)}>Mark returned</button>
            </div>
          </>
        )}
      </div>
    </ModalWindow>
  );
}
