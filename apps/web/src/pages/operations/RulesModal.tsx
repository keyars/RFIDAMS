import { useEffect, useState } from 'react';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { disabledStyle, inputStyle, labelStyle, linkBtn, Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { api } from './operationsApi';
import { useSubmit } from './opsUi';

type Days = 'defaultCheckoutDays' | 'dueSoonDays' | 'transferOverdueDays' | 'maintenanceDueSoonDays' | 'contractWarningDays' | 'liveRefreshSeconds';
interface Rules {
  settings: Record<Days, number>;
  transferRoleIds: string[];
  disposalRoleIds: string[];
  transferRoles: Array<{ id: string; name: string }>;
  disposalRoles: Array<{ id: string; name: string }>;
}

const FIELDS: Array<[Days, string]> = [
  ['defaultCheckoutDays', 'Default check-out length (days)'],
  ['dueSoonDays', 'Check-out “due soon” window (days)'],
  ['transferOverdueDays', 'Transfer is late after (days)'],
  ['maintenanceDueSoonDays', 'Maintenance due window (days)'],
  ['contractWarningDays', 'Warn before a contract ends (days)'],
  ['liveRefreshSeconds', 'Screens refresh every (seconds)'],
];

function Chain({ title, roles, value, onChange }: { title: string; roles: Rules['transferRoles']; value: string[]; onChange: (next: string[]) => void }) {
  return (
    <fieldset style={{ border: '1px solid #EEF1F6', borderRadius: 10, margin: 0, padding: 10, display: 'flex', flexDirection: 'column', gap: 8, minWidth: 0 }}>
      <legend style={{ fontSize: 12, fontWeight: 600 }}>{title}</legend>
      {value.map((id, i) => (
        <div key={i} style={{ display: 'flex', gap: 8, alignItems: 'center' }}>
          <span style={{ fontSize: 13, width: 52 }}>Step {i + 1}</span>
          <select aria-label={`${title}, step ${i + 1}`} style={{ ...inputStyle, flex: 1 }} value={id} onChange={(e) => onChange(value.map((v, n) => (n === i ? e.target.value : v)))}>
            <option value="">Choose a role</option>
            {roles.map((r) => <option key={r.id} value={r.id}>{r.name}</option>)}
          </select>
          {value.length > 1 && <button type="button" style={linkBtn} aria-label={`Remove step ${i + 1} from ${title}`} onClick={() => onChange(value.filter((_, n) => n !== i))}>Remove</button>}
        </div>
      ))}
      {value.length < Math.min(4, roles.length) && <button type="button" style={{ ...linkBtn, alignSelf: 'flex-start' }} onClick={() => onChange([...value, ''])}>+ Add step</button>}
    </fieldset>
  );
}

export function RulesModal({ onClose, onDone }: { onClose: () => void; onDone: (message: string) => void }) {
  const [rules, setRules] = useState<Rules | null>(null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [transfer, setTransfer] = useState<string[]>(['']);
  const [disposal, setDisposal] = useState<string[]>(['']);
  const [days, setDays] = useState<Record<string, string>>({});
  const { busy, error, run } = useSubmit();

  useEffect(() => {
    api<Rules>('/api/operations/rules')
      .then((r) => {
        setRules(r);
        setTransfer(r.transferRoleIds.length ? r.transferRoleIds : ['']);
        setDisposal(r.disposalRoleIds.length ? r.disposalRoleIds : ['']);
        setDays(Object.fromEntries(FIELDS.map(([k]) => [k, String(r.settings[k])])));
      })
      .catch((e: Error) => setLoadError(e.message));
  }, []);

  const blocked = busy || !rules || [...transfer, ...disposal].some((v) => !v) || FIELDS.some(([k]) => !days[k]);
  const save = () =>
    run(async () => {
      await api('/api/operations/rules', 'PUT', {
        transferRoleIds: transfer,
        disposalRoleIds: disposal,
        ...Object.fromEntries(FIELDS.map(([k]) => [k, Number(days[k])])),
      });
      onDone('Operations rules saved.');
    });

  return (
    <ModalWindow
      open
      onClose={onClose}
      module="operations"
      title="Operations rules"
      subtitle="Who approves, and the days used across the tabs"
      width={600}
      topOffset={50}
      footer={
        <>
          <button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button>
          <button type="button" style={disabledStyle(primaryBtn, blocked)} disabled={blocked} onClick={() => void save()}>Save rules</button>
        </>
      }
    >
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {(error || loadError) && <Notice tone="error">{error ?? loadError}</Notice>}
        {!rules ? (
          !loadError && <span style={{ fontSize: 13, color: '#4A5A78' }}>Loading…</span>
        ) : (
          <>
            <Chain title="Transfer approval" roles={rules.transferRoles} value={transfer} onChange={setTransfer} />
            <Chain title="Disposal approval" roles={rules.disposalRoles} value={disposal} onChange={setDisposal} />
            <p style={{ margin: 0, fontSize: 12, color: '#6B7A95' }}>Requests already waiting keep the steps they started with. Nobody approves their own request.</p>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(220px, 1fr))', gap: 12 }}>
              {FIELDS.map(([k, label]) => (
                <label key={k} style={labelStyle}>
                  {label}
                  <input type="number" min={1} style={inputStyle} value={days[k] ?? ''} onChange={(e) => setDays((d) => ({ ...d, [k]: e.target.value }))} />
                </label>
              ))}
            </div>
          </>
        )}
      </div>
    </ModalWindow>
  );
}
