import { useEffect, useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { api, shortDate } from './operationsApi';
import { inputStyle, Notice, primaryBtn, secondaryBtn, tdStyle, thStyle } from '../audits/auditsUi';

interface ChecklistRow {
  id: string;
  assetCode: string;
  name: string;
  status: string;
  condition: string | null;
  trackingMode: string;
  branchName: string;
  locationName: string;
  custodianName: string | null;
  lastVerifiedAt: string | null;
  lastOutcome: string | null;
  lastSource: string | null;
}

type Outcome = 'present' | 'in_use' | 'damaged' | 'missing';

export function TaglessChecklistModal({
  branchId,
  onClose,
  onDone,
}: {
  branchId?: string;
  onClose: () => void;
  onDone: (message: string) => void;
}) {
  const [rows, setRows] = useState<ChecklistRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [err, setErr] = useState<string | null>(null);
  const [mode, setMode] = useState<'non_rfid' | 'all'>('non_rfid');
  const [q, setQ] = useState('');
  const [marks, setMarks] = useState<Record<string, Outcome>>({});
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    let alive = true;
    setLoading(true);
    setErr(null);
    const params = new URLSearchParams({ trackingMode: mode });
    if (branchId) params.set('branchId', branchId);
    if (q.trim()) params.set('q', q.trim());
    api<{ rows: ChecklistRow[] }>(`/api/hybrid/checklist?${params.toString()}`)
      .then((res) => { if (alive) { setRows(res.rows); setLoading(false); } })
      .catch((e: Error) => { if (alive) { setErr(e.message); setLoading(false); } });
    return () => { alive = false; };
  }, [branchId, mode, q]);

  const markedCount = Object.keys(marks).length;

  const submit = async () => {
    const items = Object.entries(marks).map(([assetId, outcome]) => ({ assetId, outcome }));
    if (items.length === 0) return;
    setSaving(true);
    setErr(null);
    try {
      const res = await api<{ verified: number }>('/api/hybrid/checklist/verify', 'POST', { items });
      onDone(`Verified ${res.verified} asset(s) via Tagless Checklist.`);
    } catch (e) {
      setErr(e instanceof Error ? e.message : 'Could not save checklist verification.');
    } finally {
      setSaving(false);
    }
  };

  return (
    <ModalWindow open module="operations" title="Tagless Checklist Verification (No RFID Scanner)" onClose={onClose} width={760}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {err && <Notice tone="error">{err}</Notice>}
        <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', alignItems: 'center' }}>
          <input
            type="search"
            placeholder="Filter by code or name…"
            value={q}
            onChange={(e) => setQ(e.target.value)}
            style={{ ...inputStyle, flex: '1 1 200px' }}
          />
          <select value={mode} onChange={(e) => setMode(e.target.value as 'non_rfid' | 'all')} style={inputStyle}>
            <option value="non_rfid">Non-RFID (QR &amp; Tagless)</option>
            <option value="all">All Assets in Branch</option>
          </select>
        </div>

        <div style={{ maxHeight: 380, overflowY: 'auto', border: '1px solid #E2E8F0', borderRadius: 10 }}>
          {loading ? (
            <div style={{ padding: 20, fontSize: 13, color: '#64748B' }}>Loading assets…</div>
          ) : rows.length === 0 ? (
            <div style={{ padding: 20, fontSize: 13, color: '#64748B' }}>
              No matching assets found. Switch filter to <strong>All Assets in Branch</strong> or set an asset&apos;s Tracking Mode to QR / Tagless.
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12.5 }}>
              <thead>
                <tr>
                  <th style={thStyle}>Asset</th>
                  <th style={thStyle}>Location / Custodian</th>
                  <th style={thStyle}>Last Verified</th>
                  <th style={thStyle}>Tap to Verify</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const chosen = marks[r.id];
                  return (
                    <tr key={r.id}>
                      <td style={tdStyle}>
                        <strong>{r.assetCode}</strong>
                        <div style={{ fontSize: 11.5, color: '#475569' }}>{r.name}</div>
                      </td>
                      <td style={tdStyle}>
                        {r.locationName}
                        {r.custodianName && <div style={{ fontSize: 11, color: '#0F766E' }}>{r.custodianName}</div>}
                      </td>
                      <td style={tdStyle}>
                        {r.lastVerifiedAt ? (
                          <span>{shortDate(r.lastVerifiedAt)} <span style={{ color: '#64748B' }}>({r.lastOutcome})</span></span>
                        ) : (
                          <span style={{ color: '#94A3B8' }}>Never</span>
                        )}
                      </td>
                      <td style={tdStyle}>
                        <div style={{ display: 'flex', gap: 4, flexWrap: 'wrap' }}>
                          {([
                            ['present', 'Present', '#065F46', '#ECFDF5'],
                            ['in_use', 'In Use', '#1D4ED8', '#EFF6FF'],
                            ['damaged', 'Damaged', '#92400E', '#FEF3C7'],
                            ['missing', 'Missing', '#991B1B', '#FEF2F2'],
                          ] as const).map(([val, lbl, col, bg]) => {
                            const active = chosen === val;
                            return (
                              <button
                                key={val}
                                type="button"
                                onClick={() => setMarks((m) => ({ ...m, [r.id]: val }))}
                                style={{
                                  border: active ? `1.5px solid ${col}` : '1px solid #CBD5E1',
                                  background: active ? bg : '#FFFFFF',
                                  color: active ? col : '#475569',
                                  borderRadius: 999, padding: '3px 8px', fontSize: 11, fontWeight: 700, cursor: 'pointer',
                                }}
                              >
                                {lbl}
                              </button>
                            );
                          })}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          )}
        </div>

        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
          <span style={{ fontSize: 12.5, color: '#475569' }}>
            {markedCount} asset{markedCount === 1 ? '' : 's'} marked for verification
          </span>
          <div style={{ display: 'flex', gap: 8 }}>
            <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
            <button type="button" style={primaryBtn} disabled={saving || markedCount === 0} onClick={() => void submit()}>
              {saving ? 'Saving…' : `Save Verification (${markedCount})`}
            </button>
          </div>
        </div>
      </div>
    </ModalWindow>
  );
}
