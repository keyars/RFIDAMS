import { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { printLabel, saveText } from '../../lib/labelPrint';
import { Notice, inputStyle, labelStyle, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { api } from '../missing/missingApi';
import { useLoad } from '../operations/opsUi';
import { LabelPreview } from '../tags/tagsUi';

interface LabelData {
  asset: { id: string; code: string; name: string; tagState: string; epc: string | null };
  tagTypes: Array<{ id: string; name: string; widthMm: number; heightMm: number; encodesEpc: boolean; hasTemplate: boolean }>;
  selectedTagTypeId: string;
  label: { name: string; code: string; qrValue: string; location: string; epc: string | null; widthMm: number; heightMm: number; encodesEpc: boolean; templateName: string | null; zpl: string | null; zplNote: string | null };
  qrIsLink: boolean;
  canPrint: boolean;
}

/** The asset's label in the format of a chosen tag type, to look at, print from the browser, or save as ZPL. */
export function AssetLabelCard({ assetId, assetCode }: { assetId: string; assetCode: string }) {
  const [typeId, setTypeId] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [msg, setMsg] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [cachedData, setCachedData] = useState<LabelData | null>(null);
  const encodedId = encodeURIComponent(assetId);
  const { data: liveData, error } = useLoad(
    () => api<LabelData>(`/api/assets/${encodedId}/label${typeId ? `?tagTypeId=${encodeURIComponent(typeId)}` : ''}`),
    `asset-label-${assetId}-${typeId}`,
    0,
  );
  useEffect(() => {
    if (liveData) setCachedData(liveData);
  }, [liveData]);
  const data = liveData ?? cachedData;
  const note = async (method: 'browser' | 'zpl') => {
    await api(`/api/assets/${encodedId}/label/printed`, 'POST', { method, tagTypeId: typeId || undefined }).catch(() => undefined);
  };

  if (error) return <Notice tone="warning">{error}</Notice>;
  if (!data) return <span style={{ fontSize: 13, color: '#6B7A95' }}>Loading the label…</span>;
  const l = data.label;
  const printable = { name: l.name, code: l.code, qrValue: l.qrValue, location: l.location, epc: l.epc, widthMm: l.widthMm, heightMm: l.heightMm, encodesEpc: l.encodesEpc };

  const doPrint = async () => {
    setBusy('print'); setMsg(null);
    try { await printLabel(printable); await note('browser'); setMsg({ tone: 'success', text: 'The print window was opened. Choose your label printer and the label size.' }); }
    catch { setMsg({ tone: 'error', text: 'The print window could not be opened.' }); }
    finally { setBusy(null); }
  };
  const doZpl = async () => {
    if (!l.zpl) return;
    setBusy('zpl'); setMsg(null);
    try {
      saveText(`${assetCode}.zpl`, l.zpl);
      await note('zpl');
      setMsg({ tone: 'success', text: `${assetCode}.zpl was saved. Send it to a Zebra-type printer.` });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }} data-testid="asset-label-card">
      <label style={{ ...labelStyle, maxWidth: 320 }}>Tag format
        <select style={inputStyle} value={data.selectedTagTypeId} onChange={(e) => setTypeId(e.target.value)} aria-label="Tag format">
          {data.tagTypes.map((t) => <option key={t.id} value={t.id}>{t.name} · {t.widthMm} × {t.heightMm} mm{t.hasTemplate ? '' : ' (no template)'}</option>)}
        </select>
      </label>
      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 20, alignItems: 'flex-start' }}>
        <LabelPreview name={l.name} code={l.code} qrValue={l.qrValue} location={l.encodesEpc ? undefined : l.location} encodesEpc={l.encodesEpc} widthMm={l.widthMm} heightMm={l.heightMm} />
        <div style={{ flex: '1 1 240px', minWidth: 0, display: 'flex', flexDirection: 'column', gap: 8, fontSize: 13 }}>
          <span><strong>Format:</strong> {l.widthMm} × {l.heightMm} mm{l.templateName ? ` · ${l.templateName}` : ''}{l.encodesEpc ? ' · writes the RFID number' : ''}</span>
          <span><strong>RFID number:</strong> <span className="mono">{l.epc ?? 'none yet'}</span></span>
          <span style={{ overflowWrap: 'anywhere' }}><strong>QR holds:</strong> <span className="mono">{l.qrValue}</span></span>
          <span style={{ color: '#6B7A95' }}>{data.qrIsLink ? 'The QR is a public link, so any phone camera opens this asset’s profile page.' : 'Public links are off, so the QR holds only the plain tag value.'}</span>
          {data.canPrint && (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap', marginTop: 4 }}>
              <button type="button" style={primaryBtn} disabled={busy !== null} onClick={() => void doPrint()}>{busy === 'print' ? 'Opening…' : 'Print label'}</button>
              <button type="button" style={secondaryBtn} disabled={busy !== null || !l.zpl} onClick={() => void doZpl()} title={l.zplNote ?? undefined}>Download ZPL</button>
            </div>
          )}
          {l.zplNote && <span style={{ color: '#8A5A00' }}>{l.zplNote}</span>}
          {!data.canPrint && <span style={{ color: '#6B7A95' }}>You can view the label but not print it.</span>}
          {data.asset.tagState === 'not_tagged' && data.canPrint && <span>To reserve RFID numbers for new labels in bulk, use <Link to={`/tags/print?asset=${encodeURIComponent(assetCode)}`} style={{ fontWeight: 600 }}>Print tags</Link>.</span>}
        </div>
      </div>
      {msg && <Notice tone={msg.tone} onDismiss={() => setMsg(null)}>{msg.text}</Notice>}
    </div>
  );
}
