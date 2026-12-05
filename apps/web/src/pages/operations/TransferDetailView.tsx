import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { cardStyle, disabledStyle, h2Style, inputStyle, labelStyle, Notice, Pager, primaryBtn, secondaryBtn, tdStyle, thStyle } from '../audits/auditsUi';
import { api, download, num, plural, shortDate, type TransferDetail } from './operationsApi';
import { Chip, linkStyle, Split, subStyle, TableCard, useLoad, useSubmit } from './opsUi';

type Window = null | 'approve' | 'reject' | 'cancel' | 'resolve';
const PAGE = 50;

function steps(t: TransferDetail) {
  type Step = { name: string; state: 'done' | 'warn' | 'waiting'; text: string };
  const at = (iso: string | null, ...rest: Array<string | null>) => [shortDate(iso), ...rest.filter(Boolean)].join(' · ');
  const rejected = t.statusLabel === 'Rejected';
  const cancelled = t.status === 'cancelled' && !rejected;
  const out: Step[] = [{ name: 'Requested', state: 'done', text: at(t.requestedAt, t.requestedBy) }];
  out.push(
    t.approvedAt ? { name: 'Approved', state: 'done', text: at(t.approvedAt, t.approvedBy) }
      : rejected ? { name: 'Rejected', state: 'warn', text: t.closedReason ?? '' }
        : cancelled ? { name: 'Cancelled', state: 'warn', text: t.closedReason ?? '' }
          : { name: 'Approved', state: 'waiting', text: `${t.from} manager` },
  );
  out.push(
    t.dispatchedAt ? { name: 'Scanned out', state: 'done', text: at(t.dispatchedAt, plural(t.dispatchedCount, 'asset'), t.dispatchDevice) }
      : t.approvedAt && cancelled ? { name: 'Cancelled', state: 'warn', text: t.closedReason ?? '' }
        : { name: 'Scanned out', state: 'waiting', text: `Handheld at ${t.from}` },
  );
  out.push(
    t.receivedAt ? { name: 'Arrived', state: 'done', text: at(t.receivedAt, t.to) }
      : { name: 'Arrived', state: t.overdue ? 'warn' : 'waiting', text: t.overdue ? 'Taking longer than expected' : t.dispatchedAt ? 'On the way' : t.to },
  );
  out.push(
    t.receivedAt ? { name: 'Scanned in', state: t.notReceivedCount ? 'warn' : 'done', text: at(t.receivedAt, `${num(t.receivedCount)} of ${num(t.dispatchedCount)}`, t.receiveDevice) }
      : { name: 'Scanned in', state: 'waiting', text: `Handheld at ${t.to}` },
  );
  return out;
}

const STEP_LOOK = {
  done: { mark: '✓', bg: '#F7FCF9', line: '#CDEBD8', fg: '#126B34' },
  warn: { mark: '!', bg: '#FDF6F6', line: '#F3C1C1', fg: '#A61B1B' },
  waiting: { mark: '○', bg: '#FFFFFF', line: '#E3E8F0', fg: '#4A5A78' },
};

function discrepancyText(t: TransferDetail) {
  const bad = t.items.filter((i) => i.result === 'missing' || i.result === 'extra' || i.result === 'damaged');
  if (bad.length === 0) return null;
  const count = (r: string) => bad.filter((i) => i.result === r).length;
  const parts = [
    count('missing') && `${count('missing')} not scanned in`,
    count('extra') && `${count('extra')} not on the list`,
    count('damaged') && `${count('damaged')} damaged`,
  ].filter(Boolean);
  const tail = t.unresolvedCount === 0 ? 'all resolved' : count('missing') ? `${t.unresolvedCount} open; not-received assets are on the Transfer discrepancies watchlist` : `${t.unresolvedCount} to review`;
  return `${parts.join(', ')} — ${tail}`;
}

export function TransferDetailView({ id, tick, onChanged }: { id: string; tick: number; onChanged: (message: string) => void }) {
  const { data: t, error, reload } = useLoad(() => api<TransferDetail>(`/api/operations/transfers/${id}`), id, tick);
  const [open, setOpen] = useState<Window>(null);
  const [page, setPage] = useState(1);
  const [actionError, setActionError] = useState<string | null>(null);

  if (error) return <ErrorBanner message={error} onRetry={() => void reload()} />;
  if (!t) return <><CardSkeleton lines={3} /><TableSkeleton rows={5} columns={4} /></>;

  const done = (message: string) => {
    setOpen(null);
    onChanged(message);
    void reload();
  };
  const printable = !['requested', 'cancelled'].includes(t.status);
  const shown = t.items.slice((page - 1) * PAGE, page * PAGE);
  const scanned = [t.dispatchDevice && `Scanned out by ${t.dispatchDevice}`, t.receiveDevice && `scanned in by ${t.receiveDevice}`].filter(Boolean).join(' · ');
  const facts: Array<[string, string | null]> = [
    ['Reason', t.reason],
    ['Requested by', `${t.requestedBy} · ${t.requestedRole}`],
    ['Approved by', t.approvedBy ? `${t.approvedBy} · ${shortDate(t.approvedAt)}` : '—'],
    ['Needed by', t.neededBy ? shortDate(t.neededBy) : null],
    ['Arrival location', t.toLocation],
    ['Note', t.notes],
    ['Carrier note', t.carrierNote],
    [t.statusLabel === 'Rejected' ? 'Rejection' : 'Cancelled because', t.closedReason],
    ['Discrepancy', discrepancyText(t)],
  ];

  return (
    <>
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-end', gap: 12, flexWrap: 'wrap' }}>
        <div>
          <Link to="/operations/transfers" style={{ ...linkStyle, fontSize: 13 }}>← All transfers</Link>
          <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
            <h2 style={{ ...h2Style, fontSize: 22 }}>{t.code} · {t.from} → {t.to}</h2>
            <Chip label={t.statusLabel} />
          </div>
        </div>
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
          {t.can.cancel && <button type="button" style={secondaryBtn} onClick={() => setOpen('cancel')}>Cancel transfer</button>}
          {printable && (
            <button type="button" style={secondaryBtn} onClick={() => { setActionError(null); download(`/api/operations/transfers/${t.id}/delivery-note`, `${t.code}.pdf`).catch((e: Error) => setActionError(e.message)); }}>
              Print delivery note
            </button>
          )}
          {t.can.decide && <button type="button" style={secondaryBtn} onClick={() => setOpen('reject')}>Reject</button>}
          {t.can.decide && <button type="button" style={primaryBtn} onClick={() => setOpen('approve')}>Approve</button>}
          {t.can.resolve && <button type="button" style={primaryBtn} onClick={() => setOpen('resolve')}>Resolve discrepancy</button>}
        </div>
      </div>

      {actionError && <Notice tone="error" onDismiss={() => setActionError(null)}>{actionError}</Notice>}
      {t.status === 'requested' && !t.can.decide && t.can.decideBlocked && <Notice tone="warning">{t.can.decideBlocked}</Notice>}

      <ol aria-label="Transfer progress" style={{ margin: 0, padding: 0, listStyle: 'none', display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(160px, 1fr))', gap: 8 }}>
        {steps(t).map((s, i) => {
          const look = STEP_LOOK[s.state];
          return (
            <li key={`${s.name}-${i}`} style={{ padding: 12, borderRadius: 12, background: look.bg, border: `1px solid ${look.line}`, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <span style={{ fontSize: 13, fontWeight: 700, color: look.fg }}>{look.mark} {s.name}</span>
              <span style={{ fontSize: 12, color: '#4A5A78' }}>{s.text}</span>
            </li>
          );
        })}
      </ol>

      <Split
        side={
          <>
            <h3 style={h2Style}>Details</h3>
            <dl style={{ margin: 0, display: 'flex', flexDirection: 'column', gap: 10 }}>
              {facts.filter(([, v]) => v).map(([k, v]) => (
                <div key={k}>
                  <dt style={{ fontSize: 11, fontWeight: 600, textTransform: 'uppercase', letterSpacing: '0.04em', color: '#6B7A95' }}>{k}</dt>
                  <dd style={{ margin: 0, fontSize: 13 }}>{v}</dd>
                </div>
              ))}
            </dl>
          </>
        }
      >
        <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'baseline' }}>
          <h3 style={h2Style}>{plural(t.assetCount, 'asset')}</h3>
          <span style={{ fontSize: 12, color: '#6B7A95' }}>{scanned}</span>
        </div>
        {t.items.length === 0 ? (
          <p style={{ ...cardStyle, margin: 0, fontSize: 13, color: '#4A5A78' }}>
            {t.selectionMode === 'on_handheld' && !t.dispatchedAt ? 'Assets are chosen when scanning out on the handheld.' : 'No assets on this transfer.'}
          </p>
        ) : (
          <TableCard label="Assets on this transfer" minWidth={560}>
            <thead>
              <tr>
                <th style={thStyle}>Asset</th>
                <th style={thStyle}>Dispatched</th>
                <th style={thStyle}>Received</th>
                <th style={thStyle}>Result</th>
              </tr>
            </thead>
            <tbody>
              {shown.map((i) => (
                <tr key={i.id}>
                  <td style={tdStyle}><Link to={`/assets/${i.code}`} style={linkStyle}>{i.code}</Link><span style={subStyle}>{i.name}</span></td>
                  <td style={tdStyle}>{i.dispatched ? [shortDate(i.dispatchedAt), t.dispatchDevice].filter(Boolean).join(' · ') : '—'}</td>
                  <td style={tdStyle}>{i.received ? [shortDate(i.receivedAt), t.receiveDevice].filter(Boolean).join(' · ') : '—'}</td>
                  <td style={tdStyle}>
                    <Chip label={i.resultLabel} />
                    {i.resolution && <span style={subStyle}>{i.resolution} · {i.resolutionNote}{i.resolvedBy ? ` (${i.resolvedBy})` : ''}</span>}
                  </td>
                </tr>
              ))}
            </tbody>
          </TableCard>
        )}
        <Pager page={page} pageSize={PAGE} total={t.items.length} onPage={setPage} label="Item pages" />
      </Split>

      {(open === 'approve' || open === 'reject') && <DecisionModal transfer={t} decision={open === 'approve' ? 'approved' : 'rejected'} onClose={() => setOpen(null)} onDone={done} />}
      {open === 'cancel' && <CancelModal transfer={t} onClose={() => setOpen(null)} onDone={done} />}
      {open === 'resolve' && <ResolveModal transfer={t} onClose={() => setOpen(null)} onDone={done} />}
    </>
  );
}

interface ActionProps {
  transfer: TransferDetail;
  onClose: () => void;
  onDone: (message: string) => void;
}

function DecisionModal({ transfer: t, decision, onClose, onDone }: ActionProps & { decision: 'approved' | 'rejected' }) {
  const [comment, setComment] = useState('');
  const { busy, error, run } = useSubmit();
  const reject = decision === 'rejected';
  const blocked = busy || (reject && !comment.trim());
  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title={`${reject ? 'Reject' : 'Approve'} ${t.code}`}
      subtitle={`${t.from} → ${t.to} · ${t.assetCount ? plural(t.assetCount, 'asset') : 'assets chosen at scan out'}`}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Close</button>
          <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={() => void run(async () => {
            await api(`/api/operations/transfers/${t.id}/decision`, 'POST', { decision, comment: comment.trim() || undefined });
            onDone(reject ? `${t.code} rejected.` : `${t.code} approved. Scan it out on a handheld at ${t.from}.`);
          })}>
            {reject ? 'Reject transfer' : 'Approve transfer'}
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <label style={labelStyle}>
          {reject ? 'Why is it rejected?' : 'Comment (optional)'}
          <input style={inputStyle} value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} />
        </label>
      </div>
    </ModalWindow>
  );
}

function CancelModal({ transfer: t, onClose, onDone }: ActionProps) {
  const [reason, setReason] = useState('');
  const { busy, error, run } = useSubmit();
  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title={`Cancel ${t.code}`}
      subtitle="Its assets become free for other work"
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Keep transfer</button>
          <button type="button" style={disabledStyle(primaryBtn, busy)} disabled={busy} onClick={() => void run(async () => {
            await api(`/api/operations/transfers/${t.id}/cancel`, 'POST', { reason: reason.trim() || undefined });
            onDone(`${t.code} cancelled.`);
          })}>
            Cancel transfer
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <label style={labelStyle}>
          Reason (optional)
          <input style={inputStyle} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        </label>
      </div>
    </ModalWindow>
  );
}

const RESOLUTIONS = [
  ['found_at_destination', 'Found at the destination', 'The record is corrected to the receiving branch.'],
  ['returned_to_sender', 'Returned to the sender', 'The asset stays registered at the sending branch.'],
  ['declared_missing', 'Declare missing', 'Opens a Missing case for each selected asset.'],
] as const;

function ResolveModal({ transfer: t, onClose, onDone }: ActionProps) {
  const open = t.items.filter((i) => i.needsResolution);
  const [selected, setSelected] = useState<Set<string>>(new Set(open.filter((i) => i.result === 'missing').map((i) => i.id)));
  const [resolution, setResolution] = useState<string>('found_at_destination');
  const [note, setNote] = useState('');
  const { busy, error, run } = useSubmit();
  const onlyLost = open.filter((i) => selected.has(i.id)).every((i) => i.result === 'missing');
  const blocked = busy || selected.size === 0 || note.trim().length < 3 || (!onlyLost && resolution !== 'found_at_destination');

  const toggle = (itemId: string) => {
    const next = new Set(selected);
    if (!next.delete(itemId)) next.add(itemId);
    setSelected(next);
  };

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title="Resolve discrepancy"
      subtitle={`${t.code} · ${plural(open.length, 'item')} open`}
      width={580}
      topOffset={60}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Close</button>
          <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={() => void run(async () => {
            const r = await api<{ resolved: number }>(`/api/operations/transfers/${t.id}/resolve`, 'POST', { itemIds: [...selected], resolution, note: note.trim() });
            onDone(`${plural(r.resolved, 'item')} on ${t.code} resolved.`);
          })}>
            Save resolution
          </button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <div style={{ maxHeight: 180, overflowY: 'auto', border: '1px solid #E3E8F0', borderRadius: 10 }} tabIndex={0} role="group" aria-label="Open items">
          {open.map((i) => (
            <label key={i.id} style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '7px 10px', borderTop: '1px solid #EEF1F6', fontSize: 13 }}>
              <input type="checkbox" checked={selected.has(i.id)} onChange={() => toggle(i.id)} />
              <span style={{ flex: 1, minWidth: 0 }}><strong>{i.code}</strong> {i.name}</span>
              <Chip label={i.resultLabel} />
            </label>
          ))}
        </div>
        <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
          <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>What happened</legend>
          {RESOLUTIONS.map(([value, label, help]) => (
            <label key={value} style={{ display: 'flex', gap: 10, fontSize: 13, opacity: !onlyLost && value !== 'found_at_destination' ? 0.5 : 1 }}>
              <input type="radio" name="resolution" checked={resolution === value} disabled={!onlyLost && value !== 'found_at_destination'} onChange={() => setResolution(value)} />
              <span>{label}<span style={subStyle}>{help}</span></span>
            </label>
          ))}
        </fieldset>
        <label style={labelStyle}>
          Note (required)
          <input style={inputStyle} value={note} maxLength={500} onChange={(e) => setNote(e.target.value)} />
        </label>
      </div>
    </ModalWindow>
  );
}
