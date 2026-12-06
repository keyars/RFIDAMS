import { useState } from 'react';
import { Link } from 'react-router-dom';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { cardStyle, dangerOutlineBtn, disabledStyle, h2Style, inputStyle, labelStyle, Notice, primaryBtn, secondaryBtn, smallBtn } from '../audits/auditsUi';
import { dangerBtn, noteStyle } from '../devices/devicesUi';
import { useLoad, useSubmit } from '../operations/opsUi';
import { SecretWindow } from './SecretWindow';
import { useFresh } from '../../components/auth/StepUp';
import { secApi } from '../../lib/securityApi';
import {
  ago, api, plural, SCOPE_LABEL, SIGNS_LABEL, when,
  type SignsIn, type UserActivity, type UserDetail, type UserImpact, type UserOptions, type UserSession, type UsersSummary,
} from './usersApi';
import { Avatar, RoleChip, Row, StatePill } from './usersUi';

type Window = 'edit' | 'reset' | 'deactivate' | null;

export function UserDetailView({ id, summary, tick, onChanged }: { id: string; summary: UsersSummary; tick: number; onChanged: (m: string) => void }) {
  const detail = useLoad(() => api<UserDetail>(`/api/users/${id}`), `u:${id}`, tick);
  const sessions = useLoad(() => api<{ sessions: UserSession[] }>(`/api/users/${id}/sessions`), `s:${id}`, tick);
  const activity = useLoad(() => api<{ items: UserActivity[] }>(`/api/users/${id}/activity`), `a:${id}`, tick);
  const [win, setWin] = useState<Window>(null);
  const [secret, setSecret] = useState<{ title: string; intro: string; rows: Array<{ label: string; value: string }>; warning: string } | null>(null);
  const act = useSubmit();
  const u = detail.data;
  const can = summary.can.manage;

  if (detail.error) return <ErrorBanner message={detail.error} onRetry={() => void detail.reload()} />;
  if (!u) return <CardSkeleton lines={6} />;

  const quick = (path: string, done: string) =>
    void act.run(async () => {
      await api(`/api/users/${id}/${path}`, 'POST', {});
      act.reset();
      onChanged(done);
    });

  return (
    <>
      <Link to="/users" style={{ fontSize: 13, fontWeight: 600, color: '#1F5EFF', textDecoration: 'none' }}>← All users</Link>
      <div style={{ ...cardStyle, flexDirection: 'row', flexWrap: 'wrap', alignItems: 'center', gap: 16 }}>
        <Avatar name={u.name} colour={u.roleColour} size={56} />
        <div style={{ flex: '1 1 240px' }}>
          <h2 style={{ ...h2Style, fontSize: 20 }}>{u.name}{u.isSelf && <span style={{ fontSize: 12, fontWeight: 600, color: '#5B6B88' }}> (you)</span>}</h2>
          <span style={{ fontSize: 13, color: '#5B6B88' }}>{u.email ?? 'No email'}{u.loginId && ` · User ID ${u.loginId}`}</span>
          <div style={{ marginTop: 6, display: 'flex', gap: 10, alignItems: 'center' }}><StatePill state={u.state} /><RoleChip name={u.role} colour={u.roleColour} /></div>
        </div>
        {can && (
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {(u.state === 'locked' || (u.state !== 'disabled' && u.handheldFailedToday >= u.attemptLimit)) && <button type="button" style={secondaryBtn} onClick={() => quick('unlock', `${u.name} unlocked.`)}>Unlock</button>}
            {u.state !== 'disabled' && <button type="button" style={secondaryBtn} onClick={() => setWin('reset')}>Reset sign-in</button>}
            <button type="button" style={secondaryBtn} onClick={() => setWin('edit')}>Edit access</button>
            {u.state === 'disabled' ? (
              <button type="button" style={primaryBtn} onClick={() => quick('reactivate', `${u.name} reactivated.`)}>Reactivate</button>
            ) : (
              !u.isSelf && <button type="button" style={dangerOutlineBtn} onClick={() => setWin('deactivate')}>Deactivate</button>
            )}
          </div>
        )}
      </div>
      {act.error && <Notice tone="error">{act.error}</Notice>}
      {u.state === 'disabled' && <Notice tone="warning">Deactivated. {u.deactivatedReason ?? ''} This person cannot sign in on the web or on a handheld.</Notice>}
      {u.state === 'locked' && <Notice tone="warning">Locked after too many wrong tries{u.lockedUntil ? `. It ends ${when(u.lockedUntil)}.` : '. An administrator must unlock it.'}</Notice>}

      <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 16 }}>
        <section style={cardStyle} aria-label="Role and access">
          <h2 style={h2Style}>Role and access</h2>
          <Row label="Role"><RoleChip name={u.role} colour={u.roleColour} /></Row>
          <Row label="Data scope">{SCOPE_LABEL[u.dataScope] ?? u.dataScope}</Row>
          <Row label="Branches">{u.allBranches ? 'All branches' : u.branches?.length ? u.branches.map((b) => b.name).join(', ') : <span style={{ color: '#B42318' }}>No branch. This person sees no data.</span>}</Row>
          <Row label="Linked employee">{u.employee ? `${u.employee.name} (${u.employee.code})` : 'None'}</Row>
          <Row label="Added">{when(u.addedAt)}{u.addedBy && ` by ${u.addedBy}`}</Row>
        </section>

        <section style={cardStyle} aria-label="Sign-in and security">
          <h2 style={h2Style}>Sign-in and security</h2>
          <Row label="Signs in on">{SIGNS_LABEL[u.signsIn]}</Row>
          {u.signsIn !== 'handheld' && (
            <>
              <Row label="Password">{u.hasPassword ? `Set ${ago(u.passwordChangedAt)}` : 'Not set yet'}</Row>
              <Row label="Two-step">{u.twoStep ? `On since ${when(u.twoStepEnrolledAt)}${u.twoStepLastUsedAt ? ` · last used ${ago(u.twoStepLastUsedAt)}` : ''}` : 'Not set up. They will be asked at next sign-in.'}</Row>
              {u.twoStep && <Row label="Recovery codes">{u.recoveryCodesLeft} unused</Row>}
              {u.twoStepLockedUntil && (
                <Row label="Two-step lock">
                  <span style={{ color: '#8A4B00' }}>Locked until {when(u.twoStepLockedUntil)} after wrong codes. </span>
                  {can && <button type="button" style={smallBtn} onClick={() => quick('unlock-mfa', `Two-step unlocked for ${u.name}.`)}>Unlock</button>}
                </Row>
              )}
              <Row label="Wrong passwords">{u.webFailedAttempts} of {u.attemptLimit}</Row>
            </>
          )}
          {u.signsIn !== 'web' && (
            <>
              <Row label="PIN">{u.pinSet ? `Set ${ago(u.pinSetAt)}${u.pinMustChange ? ' · must be changed at next sign-in' : ''}` : 'Not set'}</Row>
              <Row label="Wrong PINs today">{u.handheldFailedToday} of {u.attemptLimit}</Row>
            </>
          )}
          <Row label="Last sign-in">{when(u.lastSignInAt)}</Row>
        </section>
      </div>

      <section style={cardStyle} aria-label="Active sessions">
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <h2 style={h2Style}>Active sessions</h2>
          {can && (sessions.data?.sessions.length ?? 0) > 0 && <button type="button" style={smallBtn} onClick={() => quick('sessions/revoke-all', 'All sessions ended.')}>Sign out everywhere</button>}
        </div>
        {!sessions.data ? <p style={{ margin: 0, fontSize: 13 }}>Loading…</p> : sessions.data.sessions.length === 0 ? (
          <p style={{ margin: 0, fontSize: 13, color: '#5B6B88' }}>Not signed in anywhere right now.</p>
        ) : sessions.data.sessions.map((s) => (
          <div key={s.id} style={{ display: 'flex', gap: 12, alignItems: 'center', padding: '8px 0', borderTop: '1px solid #EEF1F6', fontSize: 13 }}>
            <div style={{ flex: 1 }}>
              <strong>{s.client === 'handheld' ? `Handheld ${s.device ?? ''}` : s.browser ?? 'Web browser'}</strong>{s.current && ' (this session)'}
              <div style={{ color: '#5B6B88', fontSize: 12 }}>Since {when(s.since)} · seen {ago(s.lastSeenAt)}{s.ip && ` · ${s.ip}`}{s.branch && ` · ${s.branch}`}</div>
            </div>
            {can && !s.current && (
              <button type="button" style={smallBtn} onClick={() => void act.run(async () => { await api(`/api/users/${id}/sessions/${s.id}/revoke`, 'POST', {}); act.reset(); onChanged('Session ended.'); })}>End</button>
            )}
          </div>
        ))}
      </section>

      <section style={cardStyle} aria-label="Activity">
        <h2 style={h2Style}>Activity</h2>
        {!activity.data ? <p style={{ margin: 0, fontSize: 13 }}>Loading…</p> : activity.data.items.length === 0 ? <p style={{ margin: 0, fontSize: 13, color: '#5B6B88' }}>No activity yet.</p> : activity.data.items.map((a) => (
          <div key={a.id} style={{ padding: '8px 0', borderTop: '1px solid #EEF1F6', fontSize: 13 }}>
            {a.text}
            <div style={{ color: '#5B6B88', fontSize: 12 }}>{when(a.at)}{a.by && ` · ${a.by}`}</div>
          </div>
        ))}
      </section>

      {win === 'edit' && <EditWindow user={u} onClose={() => setWin(null)} onSaved={(m) => { setWin(null); onChanged(m); }} />}
      {win === 'reset' && <ResetWindow user={u} onClose={() => setWin(null)} onSecret={(s) => { setWin(null); setSecret(s); }} onDone={(m) => { setWin(null); onChanged(m); }} />}
      {win === 'deactivate' && <DeactivateWindow user={u} onClose={() => setWin(null)} onDone={(m) => { setWin(null); onChanged(m); }} />}
      {secret && <SecretWindow {...secret} onClose={() => { setSecret(null); onChanged('Done.'); }} />}
    </>
  );
}

function EditWindow({ user, onClose, onSaved }: { user: UserDetail; onClose: () => void; onSaved: (m: string) => void }) {
  const options = useLoad(() => api<UserOptions>('/api/users/options'), 'options', 0);
  const [form, setForm] = useState({ fullName: user.name, roleId: user.roleId, signsIn: user.signsIn as SignsIn, branchIds: user.branchIds, loginId: user.loginId ?? '' });
  const save = useSubmit();
  const o = options.data;
  const role = o?.roles.find((r) => r.id === form.roleId);
  const needsBranches = role ? role.dataScope !== 'all_branches' : true;
  const toggle = (b: string) => setForm((f) => ({ ...f, branchIds: f.branchIds.includes(b) ? f.branchIds.filter((x) => x !== b) : [...f.branchIds, b] }));
  const submit = () =>
    void save.run(async () => {
      await api(`/api/users/${user.id}`, 'PATCH', {
        fullName: form.fullName.trim(), roleId: form.roleId, signsIn: form.signsIn, branchIds: needsBranches ? form.branchIds : [],
        ...(form.loginId.trim() && form.loginId.trim() !== user.loginId && { loginId: form.loginId.trim() }),
      });
      onSaved(`${form.fullName.trim()} updated.`);
    });
  return (
    <ModalWindow open onClose={onClose} module="users" title="Edit access" subtitle={user.name}
      footer={<><button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button><button type="button" style={disabledStyle(primaryBtn, save.busy || !o)} disabled={save.busy || !o} onClick={submit}>{save.busy ? 'Saving…' : 'Save'}</button></>}>
      {!o ? <p>Loading…</p> : (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          {save.error && <Notice tone="error">{save.error}</Notice>}
          <label style={labelStyle}>Full name<input value={form.fullName} maxLength={100} onChange={(e) => setForm({ ...form, fullName: e.target.value })} style={inputStyle} /></label>
          <label style={labelStyle}>Role
            <select value={form.roleId} onChange={(e) => setForm({ ...form, roleId: e.target.value })} style={inputStyle}>
              {o.roles.map((r) => <option key={r.id} value={r.id} disabled={!r.assignable && r.id !== user.roleId}>{r.name}</option>)}
            </select>
          </label>
          <label style={labelStyle}>Signs in on
            <select value={form.signsIn} onChange={(e) => setForm({ ...form, signsIn: e.target.value as SignsIn })} style={inputStyle}>
              <option value="web">Web</option><option value="both">Web and handheld</option><option value="handheld">Handheld only</option>
            </select>
          </label>
          {form.signsIn !== 'web' && <label style={labelStyle}>Handheld user ID<input value={form.loginId} maxLength={30} onChange={(e) => setForm({ ...form, loginId: e.target.value })} style={inputStyle} /></label>}
          {needsBranches ? (
            <fieldset style={{ border: '1px solid #E3E8F0', borderRadius: 10, padding: 10, margin: 0 }}>
              <legend style={{ fontSize: 12, fontWeight: 600, padding: '0 4px' }}>Branches</legend>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: '6px 16px' }}>
                {o.branches.map((b) => <label key={b.id} style={{ display: 'flex', gap: 6, fontSize: 13 }}><input type="checkbox" checked={form.branchIds.includes(b.id)} onChange={() => toggle(b.id)} />{b.name}</label>)}
              </div>
            </fieldset>
          ) : <p style={noteStyle}>This role works across all branches.</p>}
          {form.roleId !== user.roleId && <p style={noteStyle} role="note">A new role takes effect straight away. Their open sessions keep working but only with the new permissions.</p>}
        </div>
      )}
    </ModalWindow>
  );
}

function ResetWindow({ user, onClose, onSecret, onDone }: { user: UserDetail; onClose: () => void; onSecret: (s: { title: string; intro: string; rows: Array<{ label: string; value: string }>; warning: string }) => void; onDone: (m: string) => void }) {
  const web = user.signsIn !== 'handheld';
  const hand = user.signsIn !== 'web';
  const [what, setWhat] = useState<'mfa' | 'pin' | 'password'>(web ? 'password' : 'pin');
  const go = useSubmit();
  const fresh = useFresh();
  const submit = () =>
    void go.run(async () => {
      if (what === 'mfa') {
        // Removing someone's second lock needs the administrator's own fresh code
        await fresh.run(() => secApi(`/api/users/${user.id}/reset-mfa`, 'POST', {}));
        onDone(`Two-step reset for ${user.name}. They set it up again at next sign-in.`);
      } else if (what === 'pin') {
        const r = await api<{ pin: string; loginId: string }>(`/api/users/${user.id}/reset-pin`, 'POST', {});
        onSecret({ title: 'New one-time PIN', intro: `Give this to ${user.name}. They must choose their own PIN when they next sign in on a handheld.`, rows: [{ label: 'User ID', value: r.loginId }, { label: 'One-time PIN', value: r.pin }], warning: 'Shown once. Their handheld sessions were ended.' });
      } else {
        const r = await api<{ link: string; expiresAt: string }>(`/api/users/${user.id}/reset-password-link`, 'POST', {});
        onSecret({ title: 'Password reset link', intro: `Send this to ${user.name}. It works once, until ${when(r.expiresAt)}.`, rows: [{ label: 'Reset link', value: r.link }], warning: 'No email is sent from here. Their current web sessions end when they use the link.' });
      }
    });
  const opt = (v: typeof what, title: string, text: string) => (
    <label style={{ display: 'flex', gap: 10, padding: 10, border: `1px solid ${what === v ? '#4338CA' : '#E3E8F0'}`, borderRadius: 10, cursor: 'pointer' }}>
      <input type="radio" name="reset" checked={what === v} onChange={() => setWhat(v)} />
      <span><strong style={{ fontSize: 13 }}>{title}</strong><span style={{ display: 'block', fontSize: 12, color: '#5B6B88' }}>{text}</span></span>
    </label>
  );
  return (
    <ModalWindow open onClose={onClose} module="users" title="Reset sign-in" subtitle={user.name}
      footer={<><button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button><button type="button" style={disabledStyle(primaryBtn, go.busy)} disabled={go.busy} onClick={submit}>{go.busy ? 'Working…' : 'Reset'}</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
        {go.error && go.error !== 'Cancelled.' && <Notice tone="error">{go.error}</Notice>}
        {fresh.modal}
        {web && opt('password', 'Password reset link', 'Makes a one-use link, valid 30 minutes, for them to choose a new password.')}
        {web && opt('mfa', 'Two-step verification', 'Removes their authenticator so they set it up again at next sign-in.')}
        {hand && opt('pin', 'Handheld PIN', 'Makes a new one-time PIN and clears wrong-PIN counts.')}
      </div>
    </ModalWindow>
  );
}

function DeactivateWindow({ user, onClose, onDone }: { user: UserDetail; onClose: () => void; onDone: (m: string) => void }) {
  const impact = useLoad(() => api<UserImpact>(`/api/users/${user.id}/impact`), `i:${user.id}`, 0);
  const [reason, setReason] = useState('');
  const go = useSubmit();
  const i = impact.data;
  const submit = () => void go.run(async () => { await api(`/api/users/${user.id}/deactivate`, 'POST', { reason: reason.trim() }); onDone(`${user.name} deactivated.`); });
  return (
    <ModalWindow open destructive onClose={onClose} module="users" title="Deactivate user" subtitle={user.name}
      footer={<><button type="button" style={secondaryBtn} onClick={onClose}>Cancel</button><button type="button" style={disabledStyle(dangerBtn, reason.trim().length < 3 || go.busy)} disabled={reason.trim().length < 3 || go.busy} onClick={submit}>{go.busy ? 'Working…' : 'Deactivate'}</button></>}>
      <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
        {go.error && <Notice tone="error">{go.error}</Notice>}
        <p style={{ margin: 0, fontSize: 14 }}>They are signed out of the web and every handheld straight away, and cannot sign in again until reactivated. Their history stays.</p>
        {i && (
          <ul style={{ margin: 0, paddingLeft: 18, fontSize: 13 }}>
            <li>{plural(i.sessions, 'open session')} will end</li>
            {i.checkedOut > 0 && <li>{plural(i.checkedOut, 'asset')} checked out to their linked employee record</li>}
            {i.auditTasks > 0 && <li>{plural(i.auditTasks, 'audit task')} assigned to them</li>}
          </ul>
        )}
        <label style={labelStyle}>Reason<input value={reason} maxLength={300} onChange={(e) => setReason(e.target.value)} style={inputStyle} placeholder="For example: left the company" /></label>
      </div>
    </ModalWindow>
  );
}
