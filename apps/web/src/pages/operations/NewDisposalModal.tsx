import { useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, linkBtn, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { AssetPicker } from './AssetPicker';
import { api, uploadFile, type OpsOptions } from './operationsApi';
import { useSubmit } from './opsUi';

const METHODS = [['donate', 'Donate'], ['scrap', 'Scrap / e-waste'], ['sale', 'Sale'], ['return_to_vendor', 'Return to vendor']] as const;
const grid = { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 } as const;

/** `asset` is set when the request starts from one asset's record; the assets are then fixed. */
export function NewDisposalModal({ options, asset, onClose, onDone }: { options: OpsOptions; asset?: { id: string; code: string; name: string }; onClose: () => void; onDone: (message: string) => void }) {
  const mine = options.branches.filter((b) => b.inScope);
  const [branch, setBranch] = useState(mine[0]?.id ?? '');
  const [picked, setPicked] = useState<Map<string, string>>(new Map(asset ? [[asset.id, asset.code]] : []));
  const [method, setMethod] = useState('');
  const [reason, setReason] = useState(options.disposalReasons[0]?.code ?? '');
  const [saleValue, setSaleValue] = useState('');
  const [note, setNote] = useState('');
  const [files, setFiles] = useState<File[]>([]);
  const { busy, error, run } = useSubmit();
  const blocked = busy || picked.size === 0 || !method || !reason;

  const submit = () =>
    run(async () => {
      const fileIds: string[] = [];
      for (const f of files) fileIds.push((await uploadFile(f)).id);
      const r = await api<{ code: string }>('/api/operations/disposals', 'POST', {
        assetIds: [...picked.keys()],
        method,
        reasonCode: reason,
        note: note.trim() || null,
        saleValue: method === 'sale' && saleValue !== '' ? Number(saleValue) : null,
        fileIds,
      });
      onDone(`${r.code} sent for approval.`);
    });

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title="New disposal request"
      subtitle={asset ? `${asset.code} · ${asset.name}` : 'One request per branch'}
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
        {!asset && (
          <>
            <label style={labelStyle}>
              Branch
              <select style={inputStyle} value={branch} onChange={(e) => { setBranch(e.target.value); setPicked(new Map()); }}>
                {mine.map((b) => <option key={b.id} value={b.id}>{b.name}</option>)}
              </select>
            </label>
            {branch && <AssetPicker key={branch} branchId={branch} selected={picked} onChange={setPicked} />}
          </>
        )}
        <div style={grid}>
          <label style={labelStyle}>
            Method
            <select style={inputStyle} value={method} onChange={(e) => setMethod(e.target.value)}>
              <option value="">Choose how the assets leave</option>
              {METHODS.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </label>
          <label style={labelStyle}>
            Reason
            <select style={inputStyle} value={reason} onChange={(e) => setReason(e.target.value)}>
              {options.disposalReasons.map((r) => <option key={r.code} value={r.code}>{r.label}</option>)}
            </select>
          </label>
          {method === 'sale' && (
            <label style={labelStyle}>
              Expected sale value (optional)
              <input type="number" min={0} step="0.01" style={inputStyle} value={saleValue} onChange={(e) => setSaleValue(e.target.value)} />
            </label>
          )}
        </div>
        <label style={labelStyle}>
          Note for the approvers (optional)
          <input style={inputStyle} value={note} maxLength={1000} onChange={(e) => setNote(e.target.value)} />
        </label>
        <label style={labelStyle}>
          Photos or reports (optional · PDF, PNG or JPEG, 10 MB each, up to 5)
          <input type="file" multiple accept=".pdf,.png,.jpg,.jpeg" onChange={(e) => setFiles([...(e.target.files ?? [])].slice(0, 5))} />
        </label>
        {files.length > 0 && <button type="button" style={{ ...linkBtn, alignSelf: 'flex-start' }} onClick={() => setFiles([])}>{files.length} chosen · clear</button>}
      </div>
    </ModalWindow>
  );
}
