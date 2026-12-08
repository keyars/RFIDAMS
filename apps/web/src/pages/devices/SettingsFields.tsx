import { inputStyle } from '../audits/auditsUi';
import type { SettingOptions, Settings } from './devicesApi';

const row = { display: 'flex', flexWrap: 'wrap', justifyContent: 'space-between', alignItems: 'center', gap: 8, padding: '10px 0', borderTop: '1px solid #EEF1F6' } as const;
const title = { display: 'block', fontSize: 13, fontWeight: 600 } as const;
const hint = { display: 'block', fontSize: 12, color: '#5B6B88' } as const;
const field = { ...inputStyle, flex: '0 1 200px', width: 200 };
const POWER = [10, 12, 15, 18, 20, 23, 26, 27, 30];
const SESSION_HINT: Record<string, string> = { S0: 'Tags answer again at once', S1: 'Suits audits of crowded shelves', S2: 'Each tag answers once for longer', S3: 'Like S2, on a separate flag' };
const hours = (h: number) => (h === 168 ? '7 days' : `${h} hours`);

export function SettingsFields({
  value, onChange, options, branches, ownBranchId, disabled,
}: {
  value: Settings;
  onChange: (next: Settings) => void;
  options: SettingOptions;
  branches: Array<{ id: string; name: string }>;
  /** The handheld's branch stays allowed. Empty for a profile. */
  ownBranchId?: string;
  disabled?: boolean;
}) {
  const set = (patch: Partial<Settings>) => onChange({ ...value, ...patch });
  const powers = POWER.includes(value.rfidPowerDbm) ? POWER : [...POWER, value.rfidPowerDbm].sort((a, b) => a - b);
  const limited = value.allowedBranchIds.length > 0;
  const toggle = (id: string, on: boolean) => set({ allowedBranchIds: on ? [...value.allowedBranchIds, id] : value.allowedBranchIds.filter((x) => x !== id) });

  const select = (label: string, help: string, current: string | number, items: Array<[string | number, string]>, apply: (v: string) => void) => (
    <label style={row}>
      <span>
        <span style={title}>{label}</span>
        <span style={hint}>{help}</span>
      </span>
      <select aria-label={label} style={field} value={current} disabled={disabled} onChange={(e) => apply(e.target.value)}>
        {items.map(([v, l]) => <option key={v} value={v}>{l}</option>)}
      </select>
    </label>
  );

  return (
    <div>
      {select('RFID read power', 'Lower power reads fewer tags from the next room', value.rfidPowerDbm, powers.map((p) => [p, `${p} dBm`]), (v) => set({ rfidPowerDbm: Number(v) }))}
      {select('Weak read limit (dBm)', 'Reads weaker than this fold as far-away during Scan v2 audits', value.weakReadDbm ?? -65, [-55, -60, -65, -70, -75, -80].map((d) => [d, `${d} dBm`]), (v) => set({ weakReadDbm: Number(v) }))}
      {select('Gen2 session', SESSION_HINT[value.gen2Session] ?? '', value.gen2Session, options.gen2Session.map((s) => [s, `Session ${s}`]), (v) => set({ gen2Session: v }))}
      {select('Default scan mode', 'Users can switch in the app', value.scanMode, options.scanMode.map((s) => [s, s === 'rfid' ? 'RFID' : 'Barcode']), (v) => set({ scanMode: v }))}
      {select('Auto-lock', 'Asks for the PIN again', value.autoLockMinutes, options.autoLockMinutes.map((m) => [m, `After ${m} minute${m === 1 ? '' : 's'}`]), (v) => set({ autoLockMinutes: Number(v) }))}
      {select('Offline limit', 'Must sync before more work after this', value.offlineLimitHours, options.offlineLimitHours.map((h) => [h, hours(h)]), (v) => set({ offlineLimitHours: Number(v) }))}
      <fieldset style={{ ...row, border: 0, borderTop: '1px solid #EEF1F6', margin: 0, paddingInline: 0, display: 'block' }} disabled={disabled}>
        <legend style={{ ...title, float: 'left', width: '100%', padding: 0 }}>Allowed branches</legend>
        <span style={hint}>Audits outside these are blocked</span>
        <label style={{ display: 'flex', gap: 8, alignItems: 'center', fontSize: 13, marginTop: 8 }}>
          <input type="checkbox" checked={!limited} onChange={(e) => set({ allowedBranchIds: e.target.checked ? [] : ownBranchId ? [ownBranchId] : branches.slice(0, 1).map((b) => b.id) })} />
          No limit
        </label>
        {limited && (
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px', marginTop: 8 }}>
            {branches.map((b) => (
              <label key={b.id} style={{ display: 'flex', gap: 6, alignItems: 'center', fontSize: 13 }}>
                <input type="checkbox" checked={value.allowedBranchIds.includes(b.id)} disabled={b.id === ownBranchId} onChange={(e) => toggle(b.id, e.target.checked)} />
                {b.name}
              </label>
            ))}
          </div>
        )}
      </fieldset>
    </div>
  );
}
