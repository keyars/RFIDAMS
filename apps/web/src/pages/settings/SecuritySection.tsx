import { inputStyle } from '../audits/auditsUi';
import { noteStyle } from '../devices/devicesUi';
import { api, type SecuritySettings, type SettingsAll } from './settingsApi';
import { Card, Check, Field, grid, HistoryCard, NumberInput, SaveBar, useDraft, useReportDirty, useSave } from './settingsUi';

export function SecuritySection({ all, tick, onSaved, onDirty }: { all: SettingsAll; tick: number; onSaved: (text: string) => void; onDirty: (d: boolean) => void }) {
  const { draft, replace, reset, dirty } = useDraft<SecuritySettings>(all.security, all.security.version);
  useReportDirty(dirty, onDirty);
  const save = useSave();
  const can = all.can.manage;
  const w = draft.web;
  const h = draft.handheld;
  const setWeb = (patch: Partial<SecuritySettings['web']>) => replace({ ...draft, web: { ...w, ...patch } });
  const setHand = (patch: Partial<SecuritySettings['handheld']>) => replace({ ...draft, handheld: { ...h, ...patch } });
  const ips = draft.network.allowedIps;
  const text = ips.join('\n');
  const yours = ips.length > 0 && !ips.some((e) => e === all.yourIp);
  const valid = w.sessionIdleMinutes >= 5 && w.passwordMinLength >= 8 && w.lockoutAttempts >= 3 && w.lockoutMinutes >= 1 && w.mfaLockoutAttempts >= 3 && w.mfaLockoutMinutes >= 1 && h.pinLength >= 4 && h.offlineLimitHours >= 1 && h.weakReadDbm >= -100 && h.weakReadDbm <= -30;
  return (
    <>
      <Card title="Web sign-in" help="Applies to everyone who signs in on the web.">
        <div style={grid}>
          <Field label="Password length (at least)" hint="Applies to new and changed passwords. Existing passwords keep working.">
            <NumberInput label="Minimum password length" value={w.passwordMinLength} min={8} max={64} disabled={!can} onChange={(n) => setWeb({ passwordMinLength: n })} />
          </Field>
          <Field label="Lock after wrong passwords"><NumberInput label="Lock after wrong passwords" value={w.lockoutAttempts} min={3} max={10} disabled={!can} onChange={(n) => setWeb({ lockoutAttempts: n })} /></Field>
          <Field label="Locked for (minutes)" hint="An administrator can unlock sooner."><NumberInput label="Locked for minutes" value={w.lockoutMinutes} min={1} max={1440} disabled={!can} onChange={(n) => setWeb({ lockoutMinutes: n })} /></Field>
          <Field label="Sign out when idle (minutes)" hint="Applies to the next request of each person."><NumberInput label="Sign out when idle minutes" value={w.sessionIdleMinutes} min={5} max={480} disabled={!can} onChange={(n) => setWeb({ sessionIdleMinutes: n })} /></Field>
        </div>
      </Card>
      <Card title="Two-step verification" help="A 6-digit code from an authenticator app on the person's phone, asked for after the password.">
        <div style={grid}>
          <Field label="Who must use it" hint="“Administrators only” means roles that can manage users, roles or settings. “Nobody” lets people turn it on themselves.">
            <select style={inputStyle} value={w.mfa} disabled={!can} onChange={(e) => setWeb({ mfa: e.target.value as SecuritySettings['web']['mfa'] })}>
              <option value="required_all">Required for everyone</option>
              <option value="required_admins">Required for administrators only</option>
              <option value="optional">Not required: people may turn it on</option>
            </select>
          </Field>
          <Field label="Grace days for new people" hint="0 asks at their first sign-in. Counted from the day they were added."><NumberInput label="Grace days" value={w.mfaGraceDays} min={0} max={14} disabled={!can} onChange={(n) => setWeb({ mfaGraceDays: n })} /></Field>
          <Field label="Lock after wrong codes" hint="Default 5."><NumberInput label="Lock after wrong codes" value={w.mfaLockoutAttempts} min={3} max={10} disabled={!can} onChange={(n) => setWeb({ mfaLockoutAttempts: n })} /></Field>
          <Field label="Code lock (minutes)" hint="Default 15. An administrator can unlock sooner."><NumberInput label="Code lock minutes" value={w.mfaLockoutMinutes} min={1} max={1440} disabled={!can} onChange={(n) => setWeb({ mfaLockoutMinutes: n })} /></Field>
          <Field label="Clock allowance (30-second steps)" hint="How far a phone's clock may differ, each way. Default 1."><NumberInput label="Clock allowance" value={w.mfaWindowSteps} min={0} max={2} disabled={!can} onChange={(n) => setWeb({ mfaWindowSteps: n })} /></Field>
          <Field label="Name shown in the phone app" hint="Leave empty to use the company name."><input aria-label="Name shown in the phone app" style={inputStyle} value={w.mfaIssuer} maxLength={60} disabled={!can} onChange={(e) => setWeb({ mfaIssuer: e.target.value })} /></Field>
        </div>
        <Check checked={w.mfaRecoveryEnabled} disabled={!can} onChange={(v) => setWeb({ mfaRecoveryEnabled: v })} label="Allow recovery codes (single-use codes for a lost phone)" />
        <p style={noteStyle}>Each code works once. Changing the name only affects phones set up from now on.</p>
      </Card>
      <Card title="Handheld sign-in" help="Applies to the handheld app.">
        <div style={grid}>
          <Field label="PIN length" hint="Applies to new and reset PINs."><NumberInput label="PIN length" value={h.pinLength} min={4} max={8} disabled={!can} onChange={(n) => setHand({ pinLength: n })} /></Field>
          <Field label="Work offline up to (hours)" hint="Handhelds are told this limit when they sync."><NumberInput label="Offline limit hours" value={h.offlineLimitHours} min={1} max={720} disabled={!can} onChange={(n) => setHand({ offlineLimitHours: n })} /></Field>
          <Field label="Weak tag read limit (dBm)" hint="Default −70. Reads weaker than this flag a weak read during tagging."><NumberInput label="Weak tag read limit dBm" value={h.weakReadDbm ?? -70} min={-100} max={-30} disabled={!can} onChange={(n) => setHand({ weakReadDbm: n })} /></Field>
        </div>
        <Check checked={h.badgeSignIn} disabled={!can} onChange={(v) => setHand({ badgeSignIn: v })} label="Allow signing in by scanning a badge" />
        <p style={noteStyle}>Wrong-PIN limits follow the “Lock after wrong passwords” numbers above.</p>
      </Card>
      <Card title="Allowed addresses" help="Leave empty to allow any address. Otherwise only these can sign in or use the web app.">
        <Field label="One address or range per line" hint={`Examples: 203.0.113.7 or 203.0.113.0/24. Your address now: ${all.yourIp}.`}>
          <textarea style={{ ...inputStyle, height: 110, padding: 10, fontFamily: 'ui-monospace, Menlo, monospace' }} value={text} disabled={!can} onChange={(e) => replace({ ...draft, network: { allowedIps: e.target.value.split('\n').map((s) => s.trim()).filter(Boolean) } })} />
        </Field>
        {yours && <p role="alert" style={{ ...noteStyle, background: '#FFF4E0', color: '#8A4B00' }}>Your own address ({all.yourIp}) may not be covered by this list. Saving is refused if it is not, so you cannot lock yourself out.</p>}
        <SaveBar dirty={dirty && valid} busy={save.busy} error={save.error} canManage={can} onSave={() => void save.run(() => api('/api/settings/security', 'PUT', draft), () => onSaved('Security settings saved.'))} onDiscard={() => { reset(); save.clear(); }} />
      </Card>
      <HistoryCard sections={['security']} tick={tick} />
    </>
  );
}
