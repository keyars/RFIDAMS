import { useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { AssetPicker } from './AssetPicker';
import { api, type OpsOptions } from './operationsApi';
import { ORANGE, useSubmit } from './opsUi';

export function NewTransferModal({ options, onClose, onDone }: { options: OpsOptions; onClose: () => void; onDone: (message: string, id: string) => void }) {
  const mine = options.branches.filter((b) => b.inScope);
  const [from, setFrom] = useState(mine[0]?.id ?? '');
  const [to, setTo] = useState(''); // "branchId" or "branchId:locationId"
  const [reason, setReason] = useState(options.transferReasons[0]?.code ?? '');
  const [neededBy, setNeededBy] = useState('');
  const [notes, setNotes] = useState('');
  const [mode, setMode] = useState<'register' | 'on_handheld'>('register');
  const [picked, setPicked] = useState<Map<string, string>>(new Map());
  const { busy, error, run } = useSubmit();

  const [toBranchId, toLocationId] = to.split(':');
  const fromName = options.branches.find((b) => b.id === from)?.name ?? 'Sending';
  const blocked = busy || !from || !toBranchId || !reason || (mode === 'register' && picked.size === 0);

  const submit = () =>
    run(async () => {
      const r = await api<{ id: string; code: string }>('/api/operations/transfers', 'POST', {
        fromBranchId: from,
        toBranchId,
        toLocationId: toLocationId ?? null,
        reasonCode: reason,
        neededBy: neededBy || null,
        notes: notes.trim() || null,
        selectionMode: mode,
        assetIds: mode === 'register' ? [...picked.keys()] : [],
      });
      onDone(`${r.code} sent for approval.`, r.id);
    });

  const option = (value: 'register' | 'on_handheld', label: string) => (
    <label style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '10px 16px', borderRadius: 10, border: mode === value ? `2px solid ${ORANGE}` : '1px solid #D5DCE8', background: mode === value ? '#FFF8F3' : '#FFFFFF', fontSize: 14, cursor: 'pointer' }}>
      <input type="radio" name="asset-mode" checked={mode === value} onChange={() => setMode(value)} />
      {label}
    </label>
  );

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title="New transfer request"
      subtitle="Moves assets between branches"
      width={600}
      topOffset={60}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={() => void submit()}>Send for approval</button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
        {error && <Notice tone="error">{error}</Notice>}
        <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
          <label style={labelStyle}>
            From
            <select style={inputStyle} value={from} onChange={(e) => { setFrom(e.target.value); setPicked(new Map()); if (e.target.value === toBranchId) setTo(''); }}>
              {mine.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
            </select>
          </label>
          <label style={labelStyle}>
            To
            <select style={inputStyle} value={to} onChange={(e) => setTo(e.target.value)}>
              <option value="">Choose a destination</option>
              {options.branches.filter((b) => b.id !== from).map((b) => (
                <optgroup key={b.id} label={b.name}>
                  <option value={b.id}>{b.name} · location decided on arrival</option>
                  {options.locations.filter((l) => l.branchId === b.id).map((l) => <option key={l.id} value={`${b.id}:${l.id}`}>{l.label}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
          <label style={labelStyle}>
            Reason
            <select style={inputStyle} value={reason} onChange={(e) => setReason(e.target.value)}>
              {options.transferReasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </select>
          </label>
          <label style={labelStyle}>
            Needed by
            <input type="date" style={inputStyle} value={neededBy} min={new Date().toISOString().slice(0, 10)} onChange={(e) => setNeededBy(e.target.value)} />
          </label>
        </div>
        <fieldset style={{ border: 0, margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
          <legend style={{ fontSize: 12, fontWeight: 600, marginBottom: 6 }}>Assets</legend>
          {option('register', `Pick from the register (${picked.size} selected)`)}
          {mode === 'register' && from && <AssetPicker key={from} branchId={from} selected={picked} onChange={setPicked} />}
          {option('on_handheld', 'Decide when scanning out on the handheld')}
        </fieldset>
        <label style={labelStyle}>
          Note (optional)
          <input style={inputStyle} value={notes} maxLength={1000} onChange={(e) => setNotes(e.target.value)} />
        </label>
        <ol aria-label="Steps after sending" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', gap: 8, flexWrap: 'wrap', fontSize: 12, fontWeight: 600 }}>
          {['Request', `Approve (${fromName} ${options.transferChain.join(', then ') || 'approver'})`, 'Scan out', 'Scan in'].map((s, i) => (
            <li key={s} style={{ padding: '4px 10px', borderRadius: 999, background: i === 0 ? '#EBF1FF' : '#EEF1F6', color: i === 0 ? '#1F4FD8' : '#3B4A63' }}>{s}</li>
          ))}
        </ol>
      </div>
    </ModalWindow>
  );
}
