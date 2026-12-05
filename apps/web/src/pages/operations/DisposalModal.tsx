import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, linkBtn, Notice, primaryBtn, secondaryBtn, smallBtn } from '../audits/auditsUi';
import { api, download, isoToday, money, plural, shortDate, type DisposalDetail } from './operationsApi';
import { Chip, linkStyle, subStyle, useLoad, useSubmit } from './opsUi';

const DECISION: Record<string, string> = { pending: 'Waiting', approved: 'Approved', rejected: 'Rejected', skipped: 'Not needed' };
const box = { border: '1px solid #EEF1F6', borderRadius: 10, padding: 10 } as const;
const row = { display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'flex-end' } as const;

/** One disposal request: what leaves, who decided, and the next step for this person. */
export function DisposalModal({ id, onClose, onChanged }: { id: string; onClose: () => void; onChanged: (message: string) => void }) {
  const [tick, setTick] = useState(0);
  const { data: d, error: loadError } = useLoad(() => api<DisposalDetail>(`/api/operations/disposals/${id}`), id, tick);
  const [comment, setComment] = useState('');
  const [collectedBy, setCollectedBy] = useState('');
  const [collectedOn, setCollectedOn] = useState(isoToday());
  const [saleValue, setSaleValue] = useState('');
  const [pickup, setPickup] = useState('');
  const { busy, error, run } = useSubmit();
  const [working, setWorking] = useState(false);
  const blocked = busy && working;

  const act = (path: string, body: unknown, done: string) =>
    void run(async () => {
      setWorking(true);
      try {
        await api(`/api/operations/disposals/${id}/${path}`, 'POST', body);
        setComment('');
        setTick((n) => n + 1);
        onChanged(done);
      } finally {
        setWorking(false);
      }
    });

  const saleKnown = saleValue !== '' || (d?.saleValue ?? null) !== null;
  const canComplete = collectedBy.trim().length >= 2 && !!collectedOn && (d?.method !== 'sale' || saleKnown);
  const needsReason = d?.status === 'approved';

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title={d ? `Disposal ${d.code}` : 'Disposal request'}
      subtitle={d ? `${d.branch} · ${d.methodLabel}` : ''}
      width={640}
      topOffset={50}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Close</button>
          {d?.can.cancel && (
            <button type="button" style={disabledStyle(secondaryBtn, blocked || (needsReason && comment.trim().length < 3))} disabled={blocked || (needsReason && comment.trim().length < 3)} onClick={() => act('cancel', { reason: comment.trim() || undefined }, `${d.code} cancelled.`)}>
              Cancel request
            </button>
          )}
          {d?.can.decide && (
            <>
              <button type="button" style={disabledStyle({ ...secondaryBtn, color: '#A61B1B' }, blocked || !comment.trim())} disabled={blocked || !comment.trim()} onClick={() => act('decision', { decision: 'rejected', comment: comment.trim() }, `${d.code} rejected.`)}>
                Reject
              </button>
              <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={() => act('decision', { decision: 'approved', comment: comment.trim() || undefined }, `${d.code} approved.`)}>
                Approve
              </button>
            </>
          )}
          {d?.can.complete && (
            <button
              type="button"
              style={disabledStyle(primaryBtn, blocked || !canComplete)}
              disabled={blocked || !canComplete}
              onClick={() => act('complete', { collectedOn, collectedBy: collectedBy.trim(), saleValue: saleValue === '' ? null : Number(saleValue) }, `${d.code} marked disposed.`)}
            >
              Mark disposed
            </button>
          )}
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {(error || loadError) && <Notice tone="error">{error ?? loadError}</Notice>}
        {!d ? (
          !loadError && <span style={{ fontSize: 13, color: '#4A5A78' }}>Loading…</span>
        ) : (
          <>
            <div style={{ ...box, background: '#F7F9FC', display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', fontSize: 13 }}>
              <span>
                {d.reason ?? '—'}
                <span style={subStyle}>Requested by {d.requestedBy} ({d.requestedRole}) on {shortDate(d.requestedAt)}</span>
                {d.note && <span style={subStyle}>{d.note}</span>}
              </span>
              <span style={{ textAlign: 'right' }}>
                <Chip label={d.statusLabel} />
                {d.bookValue !== null && <span style={subStyle}>Book value {money(d.currency, d.bookValue)}</span>}
                {d.saleValue !== null && <span style={subStyle}>{d.status === 'completed' ? 'Sold for' : 'Expected sale'} {money(d.currency, d.saleValue)}</span>}
              </span>
            </div>
            {d.status === 'completed' && <Notice tone="success">Collected by {d.collectedBy ?? '—'} on {shortDate(d.collectionDate)}. Tags voided; the assets stay in the register as Disposed.</Notice>}
            {d.closedReason && (d.status === 'rejected' || d.status === 'cancelled') && <Notice tone="error">{d.closedReason}</Notice>}

            <span style={{ fontSize: 12, fontWeight: 600 }}>{plural(d.assets.length, 'asset')}</span>
            <ul aria-label="Assets" tabIndex={0} style={{ listStyle: 'none', margin: 0, padding: 0, maxHeight: 170, overflowY: 'auto', border: '1px solid #E3E8F0', borderRadius: 10 }}>
              {d.assets.map((a) => (
                <li key={a.id} style={{ display: 'flex', justifyContent: 'space-between', gap: 8, padding: '7px 10px', borderTop: '1px solid #EEF1F6', fontSize: 13 }}>
                  <span style={{ minWidth: 0 }}>
                    <Link to={`/assets/${a.code}`} style={linkStyle}>{a.code}</Link> {a.name}
                    <span style={subStyle}>{a.location}</span>
                  </span>
                  <span className="tabular-nums">{money(d.currency, a.bookValue)}</span>
                </li>
              ))}
            </ul>

            <ol aria-label="Approval steps" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              {d.steps.map((s) => (
                <li key={s.step} style={{ ...box, fontSize: 13 }}>
                  <strong>{s.step}. {s.role}</strong> · {DECISION[s.decision] ?? s.decision}
                  {s.by && <span style={subStyle}>{s.by} · {shortDate(s.decidedAt)}{s.comment ? ` · ${s.comment}` : ''}</span>}
                </li>
              ))}
            </ol>

            {d.files.length > 0 && (
              <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 13 }}>
                {d.files.map((f) => (
                  <button key={f.id} type="button" style={linkBtn} onClick={() => void download(`/api/operations/disposals/${d.id}/files/${f.id}`, f.name).catch(() => undefined)}>{f.name}</button>
                ))}
              </div>
            )}

            {d.can.decideBlocked && <p style={{ margin: 0, fontSize: 12, color: '#4A5A78' }}>{d.can.decideBlocked}</p>}

            {d.can.complete && (
              <fieldset style={{ ...box, margin: 0, display: 'flex', flexDirection: 'column', gap: 10, minWidth: 0 }}>
                <legend style={{ fontSize: 12, fontWeight: 600 }}>Collection</legend>
                <div style={row}>
                  <label style={labelStyle}>
                    Planned pickup {d.collectionDate ? `(now ${shortDate(d.collectionDate)})` : ''}
                    <input type="date" style={inputStyle} value={pickup} min={isoToday()} onChange={(e) => setPickup(e.target.value)} />
                  </label>
                  <button type="button" style={disabledStyle(smallBtn, blocked || !pickup)} disabled={blocked || !pickup} onClick={() => act('collection', { collectionDate: pickup }, `Pickup date saved for ${d.code}.`)}>Save pickup date</button>
                </div>
                <div style={row}>
                  <label style={labelStyle}>
                    Collected on
                    <input type="date" style={inputStyle} value={collectedOn} max={isoToday()} onChange={(e) => setCollectedOn(e.target.value)} />
                  </label>
                  <label style={{ ...labelStyle, flex: '1 1 200px' }}>
                    Collected by
                    <input style={inputStyle} value={collectedBy} maxLength={200} placeholder="Buyer, charity, recycler or vendor" onChange={(e) => setCollectedBy(e.target.value)} />
                  </label>
                  {d.method === 'sale' && (
                    <label style={labelStyle}>
                      Sale value
                      <input type="number" min={0} step="0.01" style={inputStyle} value={saleValue} placeholder={d.saleValue === null ? '' : String(d.saleValue)} onChange={(e) => setSaleValue(e.target.value)} />
                    </label>
                  )}
                </div>
              </fieldset>
            )}

            {(d.can.decide || d.can.cancel) && (
              <label style={labelStyle}>
                {d.can.decide ? 'Comment (needed to reject)' : needsReason ? 'Reason (needed to cancel)' : 'Reason for cancelling (optional)'}
                <input style={inputStyle} value={comment} maxLength={500} onChange={(e) => setComment(e.target.value)} />
              </label>
            )}
          </>
        )}
      </div>
    </ModalWindow>
  );
}
