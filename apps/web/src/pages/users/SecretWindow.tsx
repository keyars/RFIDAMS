import { useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { secretBox } from './usersUi';

/** Shows a link or PIN once. It is not kept, so it cannot be shown again. */
export function SecretWindow({ title, intro, rows, warning, onClose }: { title: string; intro: string; rows: Array<{ label: string; value: string }>; warning: string; onClose: () => void }) {
  const [copied, setCopied] = useState<string | null>(null);
  const copy = (value: string, label: string) => {
    void navigator.clipboard?.writeText(value).then(() => setCopied(label));
  };
  return (
    <ModalWindow open onClose={onClose} title={title} module="users" footer={<button type="button" style={primaryBtn} onClick={onClose}>Done</button>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        <p style={{ margin: 0, fontSize: 14 }}>{intro}</p>
        {rows.map((r) => (
          <div key={r.label} style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
            <span style={{ fontSize: 12, fontWeight: 600 }}>{r.label}</span>
            <div style={secretBox}>
              <span style={{ flex: 1 }}>{r.value}</span>
              <button type="button" style={secondaryBtn} onClick={() => copy(r.value, r.label)}>{copied === r.label ? 'Copied' : 'Copy'}</button>
            </div>
          </div>
        ))}
        <p style={noteStyle} role="note">{warning}</p>
      </div>
    </ModalWindow>
  );
}
