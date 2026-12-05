import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, linkBtn, Notice, primaryBtn, secondaryBtn, smallBtn } from '../audits/auditsUi';
import { api, shortDate, type Clearance, type ClearanceItem } from './operationsApi';
import { Chip, linkStyle, subStyle, useLoad, useSubmit } from './opsUi';

const HOW: Record<ClearanceItem['how'], string> = { checked_out: 'Checked out', custodian: 'Custodian', missing: 'Missing since', returned: 'Checked out' };

/** The assets a person still holds. Without an employee it starts with a search. */
export function ClearanceModal({ employeeId, onClose, onChanged }: { employeeId: string | null; onClose: () => void; onChanged: (message: string) => void }) {
  const [id, setId] = useState(employeeId);
  const [q, setQ] = useState('');
  const [tick, setTick] = useState(0);
  const [message, setMessage] = useState<string | null>(null);
  const [closing, setClosing] = useState<{ checkoutId: string; code: string } | null>(null);
  const [note, setNote] = useState('');
  const { busy, error, run } = useSubmit();
  const [working, setWorking] = useState(false);

  const search = q.trim();
  const found = useLoad(
    () => (search.length < 2 ? Promise.resolve({ employees: [] }) : api<{ employees: Array<{ id: string; code: string; name: string }> }>(`/api/operations/employees?q=${encodeURIComponent(search)}`)),
    search,
    0,
  );
  const { data, error: loadError } = useLoad(() => (id ? api<Clearance>(`/api/operations/clearances/${id}`) : Promise.resolve(null)), id ?? '', tick);

  /** Actions that keep the window open and reload it. */
  const act = (url: string, body: unknown, done: string) =>
    void run(async () => {
      setWorking(true);
      try {
        await api(url, 'POST', body);
        setMessage(done);
        setClosing(null);
        setNote('');
        setTick((n) => n + 1);
        onChanged(done);
      } finally {
        setWorking(false);
      }
    });
  const blocked = busy && working;
  const e = data?.employee;

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title="Employee clearance"
      subtitle={e ? `Assets held by ${e.code}` : 'Choose an employee'}
      width={600}
      topOffset={60}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Close</button>
          {data?.can.manage && data.held > 0 && (
            <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={() => act(`/api/operations/clearances/${data.employee.id}/remind`, {}, `Reminder saved for ${data.employee.code} and their manager.`)}>
              Remind employee and manager
            </button>
          )}
          {data?.can.signOff && !data.clearedAt && (
            <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={() => act(`/api/operations/clearances/${data.employee.id}/sign-off`, {}, `Clearance signed off for ${data.employee.code}.`)}>
              Sign off clearance
            </button>
          )}
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {(error || loadError) && <Notice tone="error">{error ?? loadError}</Notice>}
        {message && <Notice tone="success">{message}</Notice>}
        {!id ? (
          <>
            <label style={labelStyle}>
              Employee code or name
              <input type="search" style={inputStyle} value={q} onChange={(ev) => setQ(ev.target.value)} placeholder="Type at least two characters" />
            </label>
            {found.data?.employees.map((x) => (
              <button key={x.id} type="button" style={{ ...linkBtn, textAlign: 'left' }} onClick={() => setId(x.id)}>{x.code} · {x.name}</button>
            ))}
            {search.length >= 2 && found.data?.employees.length === 0 && <span style={{ fontSize: 13, color: '#4A5A78' }}>No employee matches.</span>}
          </>
        ) : !data || !e ? (
          !loadError && <span style={{ fontSize: 13, color: '#4A5A78' }}>Loading…</span>
        ) : (
          <>
            <div style={{ display: 'flex', justifyContent: 'space-between', gap: 8, flexWrap: 'wrap', alignItems: 'center', padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', fontSize: 13 }}>
              <span><strong>{e.code}</strong> · {[e.name, e.jobTitle, e.branch].filter(Boolean).join(' · ')}</span>
              {e.leftOn && <span style={{ padding: '3px 8px', borderRadius: 999, background: '#FDECEC', color: '#A61B1B', fontSize: 12, fontWeight: 600 }}>Last day {shortDate(e.leftOn)}</span>}
            </div>
            <span style={{ fontSize: 12, color: '#4A5A78' }}>{data.held === 0 ? 'Nothing is held.' : `${data.held.toLocaleString('en-US')} still held`}</span>
            {data.clearedAt && <Notice tone="success">Signed off {shortDate(data.clearedAt)}{data.clearedBy ? ` by ${data.clearedBy}` : ''}.</Notice>}
            <ul aria-label="Assets" style={{ listStyle: 'none', margin: 0, padding: 0, display: 'flex', flexDirection: 'column', gap: 8, maxHeight: 300, overflowY: 'auto' }} tabIndex={0}>
              {data.items.length === 0 && <li style={{ fontSize: 13, color: '#4A5A78' }}>No asset is linked to this employee.</li>}
              {data.items.map((i) => (
                <li key={i.assetId} style={{ border: '1px solid #EEF1F6', borderRadius: 10, padding: 10, display: 'flex', justifyContent: 'space-between', gap: 8, alignItems: 'center', flexWrap: 'wrap' }}>
                  <span style={{ fontSize: 13, minWidth: 0 }}>
                    <Link to={`/assets/${i.assetCode}`} style={linkStyle}>{i.assetCode}</Link> · {i.name}
                    <span style={subStyle}>{i.how === 'custodian' ? 'Custodian · reassign on the asset record' : `${HOW[i.how]} ${shortDate(i.since)}`}</span>
                  </span>
                  <span style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
                    {data.can.manage && i.checkoutId && (
                      <button type="button" style={smallBtn} onClick={() => setClosing({ checkoutId: i.checkoutId!, code: i.assetCode })}>Return without scan</button>
                    )}
                    <Chip label={i.how === 'returned' ? 'Returned' : 'Still held'} />
                  </span>
                </li>
              ))}
            </ul>
            {closing && (
              <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end', flexWrap: 'wrap' }}>
                <label style={{ ...labelStyle, flex: '1 1 220px' }}>
                  Why can {closing.code} not be scanned?
                  <input style={inputStyle} value={note} maxLength={500} onChange={(ev) => setNote(ev.target.value)} />
                </label>
                <button type="button" style={disabledStyle(smallBtn, blocked || note.trim().length < 3)} disabled={blocked || note.trim().length < 3} onClick={() => act(`/api/operations/checkouts/${closing.checkoutId}/close`, { note: note.trim() }, `${closing.code} marked returned without scan.`)}>
                  Mark returned
                </button>
              </div>
            )}
            <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>
              Items are returned by scanning them in on a handheld. The report can be signed off once everything is returned or written off.
              {data.remindedAt ? ` Last reminder ${shortDate(data.remindedAt)}.` : ''}
            </p>
          </>
        )}
      </div>
    </ModalWindow>
  );
}
