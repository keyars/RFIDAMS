import { useMemo, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { MODULES, type ModuleKey } from '../../config/modules';
import { useActivity } from '../../context/ActivityContext';

type UsersView = 'users' | 'user' | 'roles' | 'role' | 'inv';
type UsersModal = null | 'invite' | 'reset' | 'deact';

const USER_STATUS_STYLE: Record<string, [string, string]> = {
  Active: ['#E7F6EC', '#126B34'],
  Invited: ['#FEF6E0', '#8A4B00'],
  Locked: ['#FDEEEE', '#A61B1B'],
  Deactivated: ['#EEF1F6', '#3B4A63'],
};

const AVATARS = ['#0284C7', '#0D9488', '#7C3AED', '#EA580C', '#DB2777', '#4338CA', '#CA8A04', '#475569'];

const USERS = [
  { id: 'ravi-menon', name: 'Ravi Menon', email: 'ravi.menon@company.example', ini: 'RM', av: AVATARS[0], role: 'Auditor', branch: 'Dubai HQ, Sharjah DC', where: 'Handheld', mfa: 'PIN set', status: 'Active', last: 'Now · CW-C72-014' },
  { id: 'aisha-khan', name: 'Aisha Khan', email: 'aisha.khan@company.example', ini: 'AK', av: AVATARS[1], role: 'Auditor', branch: 'Abu Dhabi', where: 'Handheld', mfa: 'PIN set', status: 'Active', last: 'Now · CW-C72-003' },
  { id: 'sara-thomas', name: 'Sara Thomas', email: 'sara.thomas@company.example', ini: 'ST', av: AVATARS[2], role: 'Company Admin', branch: 'All branches', where: 'Web + handheld', mfa: 'On', status: 'Active', last: '12 min ago' },
  { id: 'omar-haddad', name: 'Omar Haddad', email: 'omar.haddad@company.example', ini: 'OH', av: AVATARS[3], role: 'Branch Manager', branch: 'Dubai HQ', where: 'Web + handheld', mfa: 'On', status: 'Active', last: '1 h ago' },
  { id: 'leena-george', name: 'Leena George', email: 'leena.george@company.example', ini: 'LG', av: AVATARS[4], role: 'Finance', branch: 'All branches', where: 'Web', mfa: 'On', status: 'Active', last: 'Yesterday' },
  { id: 'joseph-dsouza', name: "Joseph D'Souza", email: 'joseph.dsouza@company.example', ini: 'JD', av: AVATARS[5], role: 'Store Keeper', branch: 'Sharjah DC', where: 'Handheld', mfa: 'PIN set', status: 'Locked', last: '5 wrong PINs · today 08:12' },
  { id: 'meera-iyer', name: 'Meera Iyer', email: 'meera.iyer@company.example', ini: 'MI', av: AVATARS[6], role: 'Auditor', branch: 'Al Ain', where: 'Handheld', mfa: 'Not set', status: 'Invited', last: '—' },
  { id: 'khalid-rahman', name: 'Khalid Rahman', email: 'khalid.rahman@company.example', ini: 'KR', av: AVATARS[7], role: 'Regional Auditor', branch: 'Al Ain, Fujairah Site', where: 'Handheld', mfa: 'PIN set', status: 'Deactivated', last: '30 Nov' },
];

const USER_BRANCHES = [
  { name: 'Dubai HQ', on: true },
  { name: 'Sharjah DC', on: true },
  { name: 'Abu Dhabi', on: false },
  { name: 'Al Ain', on: false },
  { name: 'Jebel Ali Yard', on: false },
  { name: 'Fujairah Site', on: false },
];

const USER_SEC = [
  { k: 'Handheld PIN', v: 'Set · last changed 2 Aug' },
  { k: 'Web two-step', v: 'Not needed (handheld only)' },
  { k: 'Wrong PIN attempts', v: '0 of 5 today' },
  { k: 'Last sign-in', v: 'Today 08:41 on CW-C72-014' },
];

const USER_SESSIONS = [
  { d: 'CW-C72-014 · Chainway C72', m: 'Dubai HQ · since today 08:41' },
  { d: 'CW-C72-009 · Chainway C72', m: 'Al Ain · since yesterday 16:02 · idle' },
];

const ROLES = [
  { id: 'company-admin', name: 'Company Admin', kind: 'Built-in', d: 'Everything, including users, roles and settings', n: 2 },
  { id: 'branch-manager', name: 'Branch Manager', kind: 'Built-in', d: 'Runs their branches: plans audits, approves results and transfers', n: 6 },
  { id: 'auditor', name: 'Auditor', kind: 'Built-in', d: 'Scans and audits on the handheld in their branches', n: 48 },
  { id: 'store-keeper', name: 'Store Keeper', kind: 'Built-in', d: 'Check-outs, returns and tag replacement on the handheld', n: 18 },
  { id: 'finance', name: 'Finance', kind: 'Built-in', d: 'Reports, depreciation and write-off approval; read-only assets', n: 5 },
  { id: 'regional-auditor', name: 'Regional Auditor', kind: 'Custom', d: 'Auditor plus audit planning across a region', n: 7 },
];

const MATRIX_COLS = ['Company Admin', 'Branch Manager', 'Auditor', 'Store Keeper', 'Finance', 'Regional Auditor'];
const MATRIX_SYM: Record<string, { s: string; c: string; label: string }> = {
  F: { s: '●', c: '#16A34A', label: 'Full' },
  B: { s: '◐', c: '#CA8A04', label: 'Own branches only' },
  N: { s: '—', c: '#B5BFD0', label: 'None' },
};

const MATRIX_ROWS: Array<{ moduleKey: ModuleKey; name: string; pattern: string }> = [
  { moduleKey: 'assets', name: 'View assets', pattern: 'FBBBFB' },
  { moduleKey: 'assets', name: 'Add, edit, import assets', pattern: 'FBNNNN' },
  { moduleKey: 'tags', name: 'Print tags (ZPL)', pattern: 'FBNBNN' },
  { moduleKey: 'tags', name: 'Assign tags (handheld)', pattern: 'FBBBNB' },
  { moduleKey: 'audits', name: 'Plan audits', pattern: 'FBNNNB' },
  { moduleKey: 'audits', name: 'Run audits (handheld)', pattern: 'FBBNNB' },
  { moduleKey: 'audits', name: 'Approve audit results', pattern: 'FBNNNN' },
  { moduleKey: 'missing', name: 'Approve write-offs', pattern: 'FNNNFN' },
  { moduleKey: 'operations', name: 'Transfers and check-outs', pattern: 'FBNBNN' },
  { moduleKey: 'reports', name: 'Reports and exports', pattern: 'FBNNFB' },
  { moduleKey: 'devices', name: 'Enrol and wipe handhelds', pattern: 'FBNNNN' },
  { moduleKey: 'users', name: 'Users, roles and settings', pattern: 'FNNNNN' },
];

const ROLE_GROUPS: Array<{ moduleKey: ModuleKey; name: string; perms: Array<{ t: string; on: boolean }> }> = [
  { moduleKey: 'assets', name: 'Assets', perms: [{ t: 'View assets', on: true }, { t: 'Add and edit assets', on: false }, { t: 'Import from Excel', on: false }] },
  { moduleKey: 'tags', name: 'Tags', perms: [{ t: 'Assign tags on the handheld', on: true }, { t: 'Print tags', on: false }, { t: 'Replace damaged tags', on: true }] },
  { moduleKey: 'audits', name: 'Audits', perms: [{ t: 'Plan and assign audits', on: true }, { t: 'Run audits on the handheld', on: true }, { t: 'Approve audit results', on: false }] },
  { moduleKey: 'missing', name: 'Missing', perms: [{ t: 'Search for missing assets', on: true }, { t: 'Mark as recovered', on: true }, { t: 'Request write-off', on: true }] },
  { moduleKey: 'operations', name: 'Operations', perms: [{ t: 'Create transfers', on: false }, { t: 'Receive transfers', on: true }, { t: 'Check out to employees', on: false }] },
  { moduleKey: 'reports', name: 'Reports', perms: [{ t: 'View reports', on: true }, { t: 'Export reports', on: true }, { t: 'Schedule emails', on: false }] },
];

const INVITES = [
  { email: 'meera.iyer@company.example', role: 'Auditor', by: 'Sara Thomas · today', status: 'Sent' },
  { email: 'ahmed.saleh@company.example', role: 'Store Keeper', by: 'Omar Haddad · yesterday', status: 'Sent' },
  { email: 'nikhil.rao@company.example', role: 'Auditor', by: 'Omar Haddad · 1 Dec', status: 'Sent' },
  { email: 'priya.s@company.example', role: 'Finance', by: 'Sara Thomas · 1 Dec', status: 'Sent' },
  { email: 'john.mathew@company.example', role: 'Auditor', by: 'Sara Thomas · 25 Nov', status: 'Expired' },
];

const INVITE_BRANCHES = [
  { name: 'Dubai HQ', on: false },
  { name: 'Abu Dhabi', on: false },
  { name: 'Al Ain', on: true },
  { name: 'Sharjah DC', on: false },
  { name: 'Jebel Ali Yard', on: false },
  { name: 'Fujairah Site', on: false },
];

export function UsersPage() {
  const { id } = useParams<{ id?: string }>();
  const location = useLocation();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const { recordActivity } = useActivity();

  const viewState = searchParams.get('state');
  const view: UsersView = useMemo(() => {
    if (location.pathname === '/users/invites') return 'inv';
    if (location.pathname.startsWith('/users/') && id) return 'user';
    if (location.pathname.startsWith('/roles/') && id) return 'role';
    if (location.pathname === '/roles') return 'roles';
    return 'users';
  }, [location.pathname, id]);

  const [modal, setModal] = useState<UsersModal>(null);
  const [resetTwoStep, setResetTwoStep] = useState(true);
  const [resetPin, setResetPin] = useState(false);
  const [deactReason, setDeactReason] = useState('');
  const [feedback, setFeedback] = useState<string | null>(null);

  const pageTitle =
    view === 'users'
      ? 'Users'
      : view === 'user'
      ? 'Ravi Menon'
      : view === 'roles'
      ? 'Roles and permissions'
      : view === 'role'
      ? 'Edit role · Regional Auditor'
      : 'Invites';

  const handleModalSubmit = () => {
    if (modal === 'invite') {
      recordActivity({
        who: 'Company Admin',
        module: 'users',
        summary: 'Sent 72-hour single-use invite to meera.iyer@company.example (Auditor · Al Ain)',
        from: 'Web admin',
        isSecurity: true,
        relatedPath: '/users/invites',
        relatedLabel: 'Invites',
      });
      setFeedback('Invite sent to meera.iyer@company.example (link works once, expires in 72 hours).');
    } else if (modal === 'reset') {
      recordActivity({
        who: 'Company Admin',
        module: 'users',
        summary: 'Reset sign-in credentials for Ravi Menon and signed out active sessions',
        from: 'Web admin',
        isSecurity: true,
        relatedPath: '/users/ravi-menon',
        relatedLabel: 'Ravi Menon',
      });
      setFeedback('Reset requested for Ravi Menon; all active sessions signed out.');
    } else if (modal === 'deact') {
      recordActivity({
        who: 'Company Admin',
        module: 'users',
        summary: 'Deactivated Ravi Menon (3 checked-out assets flagged for Operations clearance)',
        from: 'Web admin',
        isSecurity: true,
        reason: deactReason.trim() || 'Admin action',
        relatedPath: '/users/ravi-menon',
        relatedLabel: 'Ravi Menon',
      });
      setFeedback('Ravi Menon deactivated. Start an employee clearance in Operations for 3 checked-out assets.');
    }
    setModal(null);
  };

  const modalTitle =
    modal === 'invite'
      ? 'Invite a user'
      : modal === 'reset'
      ? 'Reset sign-in'
      : 'Deactivate Ravi Menon?';
  const modalSub =
    modal === 'invite'
      ? 'They get a one-time sign-up link'
      : modal === 'reset'
      ? 'Ravi Menon · Auditor'
      : 'Auditor · Dubai HQ, Sharjah DC';
  const modalBtn = modal === 'invite' ? 'Send invite' : modal === 'reset' ? 'Reset' : 'Deactivate';
  const modalBtnBg = modal === 'invite' ? '#1F5EFF' : modal === 'reset' ? '#A21CAF' : '#B42318';

  return (
    <AppShell activeModule="users">
      <PageHeader
        module="users"
        breadcrumbs={[{ label: 'Users & Roles' }]}
        title={pageTitle}
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <button
              type="button"
              onClick={() => navigate('/roles/regional-auditor')}
              style={{
                height: 40,
                padding: '0 14px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                background: '#FFFFFF',
                font: '600 14px Inter, sans-serif',
                color: '#0B1B3F',
                cursor: 'pointer',
              }}
            >
              + New role
            </button>
            <button
              type="button"
              onClick={() => setModal('invite')}
              style={{
                height: 40,
                padding: '0 16px',
                border: 0,
                borderRadius: 10,
                background: '#1F5EFF',
                font: '600 14px Inter, sans-serif',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              + Invite user
            </button>
          </div>
        }
      />

      {/* Tabs */}
      <div
        role="tablist"
        aria-label="Users and roles"
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 4,
          borderBottom: '1px solid #E3E8F0',
        }}
      >
        {(
          [
            { key: 'users', name: 'Users', to: '/users', activeFor: ['users', 'user'] },
            { key: 'roles', name: 'Roles and permissions', to: '/roles', activeFor: ['roles', 'role'] },
            { key: 'inv', name: 'Invites', to: '/users/invites', activeFor: ['inv'] },
          ] as const
        ).map((t) => {
          const on = (t.activeFor as readonly string[]).includes(view);
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={on}
              onClick={() => navigate(t.to)}
              style={{
                height: 40,
                padding: '0 14px',
                border: 0,
                borderBottom: `2px solid ${on ? '#A21CAF' : 'transparent'}`,
                background: 'transparent',
                font: '600 14px Inter, sans-serif',
                color: on ? '#7E1690' : '#4A5A78',
                cursor: 'pointer',
              }}
            >
              {t.name}
            </button>
          );
        })}
      </div>

      {feedback && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: '#F8EBFA',
            color: '#7E1690',
            fontSize: 13,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
          }}
        >
          <span>{feedback}</span>
          <button
            type="button"
            aria-label="Dismiss notice"
            onClick={() => setFeedback(null)}
            style={{ border: 0, background: 'transparent', color: '#7E1690', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {viewState === 'error' ? (
        <ErrorBanner
          message="Could not load user directory. Retry to reload accounts and roles."
          onRetry={() => navigate(location.pathname)}
        />
      ) : viewState === 'loading' ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={3} />
          <TableSkeleton rows={6} columns={6} />
        </div>
      ) : (
        <>
          {/* USERS LIST TAB */}
          {view === 'users' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
                {['Role: All', 'Branch: All', 'Status: All', 'Signs in on: All'].map((f) => (
                  <button
                    key={f}
                    type="button"
                    style={{
                      height: 34,
                      padding: '0 12px',
                      border: '1px solid #EBC3F0',
                      borderRadius: 9,
                      background: '#F8EBFA',
                      font: '600 13px Inter, sans-serif',
                      color: '#7E1690',
                      cursor: 'pointer',
                    }}
                  >
                    {f} ▾
                  </button>
                ))}
                <span style={{ marginLeft: 'auto', fontSize: 13, color: '#4A5A78' }}>
                  86 users · 79 active · 4 invited · 3 deactivated
                </span>
              </div>

              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  overflow: 'hidden',
                }}
              >
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 960, borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>User</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Role</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Branch access</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Signs in on</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Two-step</th>
                        <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Status</th>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Last active</th>
                      </tr>
                    </thead>
                    <tbody>
                      {USERS.map((u) => {
                        const [bg, fg] = USER_STATUS_STYLE[u.status] ?? ['#EEF1F6', '#3B4A63'];
                        return (
                          <tr key={u.id} style={{ borderTop: '1px solid #EEF1F6' }}>
                            <td style={{ padding: '10px 16px' }}>
                              <button
                                type="button"
                                onClick={() => navigate(`/users/${u.id}`)}
                                style={{
                                  border: 0,
                                  background: 'transparent',
                                  padding: 0,
                                  display: 'flex',
                                  alignItems: 'center',
                                  gap: 10,
                                  textAlign: 'left',
                                  cursor: 'pointer',
                                }}
                              >
                                <span
                                  style={{
                                    width: 32,
                                    height: 32,
                                    borderRadius: 999,
                                    background: u.av,
                                    color: '#FFFFFF',
                                    font: '700 12px Inter, sans-serif',
                                    display: 'flex',
                                    alignItems: 'center',
                                    justifyContent: 'center',
                                    flex: 'none',
                                  }}
                                >
                                  {u.ini}
                                </span>
                                <span style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                                  <span style={{ font: '700 13px Inter, sans-serif', color: '#1F5EFF' }}>{u.name}</span>
                                  <span style={{ font: '400 12px Inter, sans-serif', color: '#6B7A95' }}>{u.email}</span>
                                </span>
                              </button>
                            </td>
                            <td style={{ padding: '10px 12px' }}>
                              <span
                                style={{
                                  padding: '3px 8px',
                                  borderRadius: 999,
                                  background: '#F8EBFA',
                                  color: '#7E1690',
                                  fontSize: 12,
                                  fontWeight: 600,
                                }}
                              >
                                {u.role}
                              </span>
                            </td>
                            <td style={{ padding: '10px 12px', color: '#33415C' }}>{u.branch}</td>
                            <td style={{ padding: '10px 12px', color: '#33415C' }}>{u.where}</td>
                            <td style={{ padding: '10px 12px', color: u.mfa === 'Not set' ? '#A61B1B' : '#126B34', fontWeight: 600 }}>
                              {u.mfa}
                            </td>
                            <td style={{ padding: '10px 12px' }}>
                              <span
                                style={{
                                  padding: '3px 8px',
                                  borderRadius: 999,
                                  background: bg,
                                  color: fg,
                                  fontSize: 12,
                                  fontWeight: 600,
                                }}
                              >
                                {u.status}
                              </span>
                            </td>
                            <td style={{ padding: '10px 16px', color: '#33415C' }}>{u.last}</td>
                          </tr>
                        );
                      })}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* USER DETAIL VIEW */}
          {view === 'user' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <button
                type="button"
                onClick={() => navigate('/users')}
                style={{
                  alignSelf: 'flex-start',
                  border: 0,
                  background: 'transparent',
                  padding: 0,
                  font: '600 13px Inter, sans-serif',
                  color: '#1F5EFF',
                  cursor: 'pointer',
                }}
              >
                ← All users
              </button>

              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  padding: 18,
                  display: 'flex',
                  flexWrap: 'wrap',
                  gap: 16,
                  alignItems: 'center',
                }}
              >
                <span
                  style={{
                    width: 56,
                    height: 56,
                    borderRadius: 999,
                    background: '#0284C7',
                    color: '#FFFFFF',
                    font: "800 18px 'Plus Jakarta Sans', sans-serif",
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  RM
                </span>
                <div style={{ flex: '1 1 280px', display: 'flex', flexDirection: 'column', gap: 4 }}>
                  <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                    <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 20, fontWeight: 800 }}>
                      Ravi Menon
                    </h2>
                    <span
                      style={{
                        padding: '3px 8px',
                        borderRadius: 999,
                        background: '#E7F6EC',
                        color: '#126B34',
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      Active
                    </span>
                  </div>
                  <span style={{ fontSize: 13, color: '#4A5A78' }}>
                    ravi.menon@company.example · Employee ID E-1042 · Added 2 Aug 2026 by Company Admin
                  </span>
                </div>
                <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
                  <button
                    type="button"
                    onClick={() => setModal('reset')}
                    style={{
                      height: 38,
                      padding: '0 12px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      background: '#FFFFFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#0B1B3F',
                      cursor: 'pointer',
                    }}
                  >
                    Reset two-step or PIN
                  </button>
                  <button
                    type="button"
                    onClick={() => setModal('deact')}
                    style={{
                      height: 38,
                      padding: '0 12px',
                      border: '1px solid #F3C1C1',
                      borderRadius: 10,
                      background: '#FFFFFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#B42318',
                      cursor: 'pointer',
                    }}
                  >
                    Deactivate
                  </button>
                </div>
              </section>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(420px, 1fr))', gap: 16 }}>
                <section
                  style={{
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                    Role and access
                  </h2>
                  <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                      Role
                      <select
                        style={{
                          height: 40,
                          padding: '0 8px',
                          border: '1px solid #D5DCE8',
                          borderRadius: 10,
                          font: '400 14px Inter, sans-serif',
                          background: '#FFFFFF',
                          color: '#0B1B3F',
                        }}
                      >
                        <option>Auditor</option>
                        <option>Branch Manager</option>
                        <option>Store Keeper</option>
                      </select>
                    </label>
                    <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                      Signs in on
                      <select
                        style={{
                          height: 40,
                          padding: '0 8px',
                          border: '1px solid #D5DCE8',
                          borderRadius: 10,
                          font: '400 14px Inter, sans-serif',
                          background: '#FFFFFF',
                          color: '#0B1B3F',
                        }}
                      >
                        <option>Handheld app only</option>
                        <option>Web admin and handheld</option>
                        <option>Web admin only</option>
                      </select>
                    </label>
                  </div>
                  <span style={{ fontSize: 13, fontWeight: 600 }}>Branch access</span>
                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                    {USER_BRANCHES.map((b) => (
                      <span
                        key={b.name}
                        style={{
                          padding: '6px 10px',
                          borderRadius: 999,
                          border: `1px solid ${b.on ? '#EBC3F0' : '#D5DCE8'}`,
                          background: b.on ? '#F8EBFA' : '#FFFFFF',
                          color: b.on ? '#7E1690' : '#4A5A78',
                          fontSize: 13,
                          fontWeight: 600,
                        }}
                      >
                        {b.on ? '✓' : '+'} {b.name}
                      </span>
                    ))}
                  </div>
                  <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', color: '#4A5A78', fontSize: 13 }}>
                    Ravi sees and audits only Dubai HQ and Sharjah DC. Data from other branches is blocked by the database, not just hidden on screen.
                  </div>
                  <button
                    type="button"
                    onClick={() => setFeedback('Saved role and branch access for Ravi Menon.')}
                    style={{
                      alignSelf: 'flex-end',
                      height: 38,
                      padding: '0 14px',
                      border: 0,
                      borderRadius: 10,
                      background: '#1F5EFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    Save changes
                  </button>
                </section>

                <section
                  style={{
                    background: '#FFFFFF',
                    border: '1px solid #E3E8F0',
                    borderRadius: 14,
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 10,
                  }}
                >
                  <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                    Sign-in and security
                  </h2>
                  {USER_SEC.map((x) => (
                    <div
                      key={x.k}
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        gap: 12,
                        padding: '8px 0',
                        borderTop: '1px solid #EEF1F6',
                        fontSize: 13,
                      }}
                    >
                      <span style={{ color: '#4A5A78' }}>{x.k}</span>
                      <span style={{ fontWeight: 600, textAlign: 'right' }}>{x.v}</span>
                    </div>
                  ))}
                  <h3 style={{ margin: '8px 0 0', fontSize: 14, fontWeight: 700 }}>Active sessions</h3>
                  {USER_SESSIONS.map((x) => (
                    <div
                      key={x.d}
                      style={{
                        display: 'flex',
                        alignItems: 'center',
                        gap: 10,
                        padding: '8px 10px',
                        border: '1px solid #EEF1F6',
                        borderRadius: 10,
                        fontSize: 13,
                      }}
                    >
                      <span style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 2 }}>
                        <span style={{ fontWeight: 600 }}>{x.d}</span>
                        <span style={{ fontSize: 12, color: '#6B7A95' }}>{x.m}</span>
                      </span>
                      <button
                        type="button"
                        onClick={() => setFeedback(`Signed out ${x.d}.`)}
                        style={{
                          border: 0,
                          background: 'transparent',
                          padding: 0,
                          font: '600 13px Inter, sans-serif',
                          color: '#B42318',
                          cursor: 'pointer',
                        }}
                      >
                        Sign out
                      </button>
                    </div>
                  ))}
                </section>
              </div>
            </div>
          )}

          {/* ROLES AND PERMISSIONS TAB */}
          {view === 'roles' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fill, minmax(230px, 1fr))', gap: 12 }}>
                {ROLES.map((r) => {
                  const custom = r.kind === 'Custom';
                  return (
                    <button
                      key={r.id}
                      type="button"
                      onClick={() => navigate(`/roles/${r.id}`)}
                      style={{
                        textAlign: 'left',
                        background: '#FFFFFF',
                        border: '1px solid #E3E8F0',
                        borderRadius: 14,
                        padding: '14px 16px',
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 6,
                        fontFamily: 'Inter, sans-serif',
                        color: '#0B1B3F',
                        cursor: 'pointer',
                      }}
                    >
                      <span style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', width: '100%' }}>
                        <span style={{ font: "700 15px 'Plus Jakarta Sans', sans-serif" }}>{r.name}</span>
                        <span
                          style={{
                            padding: '2px 8px',
                            borderRadius: 999,
                            background: custom ? '#F8EBFA' : '#EEF1F6',
                            color: custom ? '#7E1690' : '#3B4A63',
                            fontSize: 11,
                            fontWeight: 600,
                          }}
                        >
                          {r.kind}
                        </span>
                      </span>
                      <span style={{ fontSize: 12, color: '#4A5A78' }}>{r.d}</span>
                      <span style={{ fontSize: 12, fontWeight: 600, color: '#7E1690' }}>{r.n} users</span>
                    </button>
                  );
                })}
              </div>

              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    padding: '14px 16px 6px',
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    flexWrap: 'wrap',
                    gap: 8,
                  }}
                >
                  <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 16, fontWeight: 700 }}>
                    Who can do what
                  </h2>
                  <span style={{ fontSize: 12, color: '#6B7A95' }}>● Full · ◐ Own branches only · — None</span>
                </div>
                <div style={{ overflowX: 'auto' }}>
                  <table style={{ width: '100%', minWidth: 900, borderCollapse: 'collapse', fontSize: 13 }}>
                    <thead>
                      <tr style={{ background: '#F7F9FC', color: '#4A5A78' }}>
                        <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600, textAlign: 'left' }}>Permission</th>
                        {MATRIX_COLS.map((c) => (
                          <th key={c} style={{ padding: '10px 8px', fontSize: 12, fontWeight: 600, textAlign: 'center' }}>
                            {c}
                          </th>
                        ))}
                      </tr>
                    </thead>
                    <tbody>
                      {MATRIX_ROWS.map((m) => (
                        <tr key={m.name} style={{ borderTop: '1px solid #EEF1F6' }}>
                          <td style={{ padding: '9px 16px' }}>
                            <span style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                              <span
                                style={{
                                  width: 8,
                                  height: 8,
                                  borderRadius: 3,
                                  background: MODULES[m.moduleKey].colorVar,
                                }}
                              />
                              {m.name}
                            </span>
                          </td>
                          {m.pattern.split('').map((ch, idx) => {
                            const sym = MATRIX_SYM[ch];
                            return (
                              <td
                                key={idx}
                                style={{ padding: '9px 8px', textAlign: 'center', color: sym.c, fontSize: 14 }}
                                title={sym.label}
                              >
                                <span aria-hidden="true">{sym.s}</span>
                                <span style={{ position: 'absolute', width: 1, height: 1, overflow: 'hidden' }}>
                                  {sym.label}
                                </span>
                              </td>
                            );
                          })}
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </section>
            </div>
          )}

          {/* ROLE EDITOR VIEW */}
          {view === 'role' && (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
              <button
                type="button"
                onClick={() => navigate('/roles')}
                style={{
                  alignSelf: 'flex-start',
                  border: 0,
                  background: 'transparent',
                  padding: 0,
                  font: '600 13px Inter, sans-serif',
                  color: '#1F5EFF',
                  cursor: 'pointer',
                }}
              >
                ← All roles
              </button>

              <section
                style={{
                  background: '#FFFFFF',
                  border: '1px solid #E3E8F0',
                  borderRadius: 14,
                  padding: 18,
                  display: 'grid',
                  gridTemplateColumns: 'repeat(auto-fit, minmax(260px, 1fr))',
                  gap: 12,
                }}
              >
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Role name
                  <input
                    type="text"
                    defaultValue="Regional Auditor"
                    style={{
                      height: 40,
                      padding: '0 10px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      font: '400 14px Inter, sans-serif',
                      color: '#0B1B3F',
                    }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Start from
                  <select
                    style={{
                      height: 40,
                      padding: '0 8px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      font: '400 14px Inter, sans-serif',
                      background: '#FFFFFF',
                      color: '#0B1B3F',
                    }}
                  >
                    <option>Auditor</option>
                    <option>Branch Manager</option>
                    <option>Blank</option>
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Data scope
                  <select
                    style={{
                      height: 40,
                      padding: '0 8px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      font: '400 14px Inter, sans-serif',
                      background: '#FFFFFF',
                      color: '#0B1B3F',
                    }}
                  >
                    <option>Branches given to each user</option>
                    <option>All branches</option>
                  </select>
                </label>
              </section>

              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(340px, 1fr))', gap: 14 }}>
                {ROLE_GROUPS.map((g) => (
                  <section
                    key={g.name}
                    style={{
                      background: '#FFFFFF',
                      border: '1px solid #E3E8F0',
                      borderRadius: 14,
                      padding: 16,
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 8,
                    }}
                  >
                    <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                      <span
                        style={{
                          width: 10,
                          height: 10,
                          borderRadius: 3,
                          background: MODULES[g.moduleKey].colorVar,
                        }}
                      />
                      <h2 style={{ margin: 0, fontFamily: "'Plus Jakarta Sans', sans-serif", fontSize: 15, fontWeight: 700 }}>
                        {g.name}
                      </h2>
                    </div>
                    {g.perms.map((p) => (
                      <label key={p.t} style={{ display: 'flex', alignItems: 'center', gap: 10, fontSize: 13 }}>
                        <input type="checkbox" defaultChecked={p.on} />
                        {p.t}
                      </label>
                    ))}
                  </section>
                ))}
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  padding: '12px 14px',
                  background: '#FEF6E0',
                  borderRadius: 12,
                  color: '#8A4B00',
                  fontSize: 13,
                }}
              >
                <span>
                  Approving write-offs and wiping handhelds need a second person. Nobody can approve their own request.
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    onClick={() => navigate('/roles')}
                    style={{
                      height: 38,
                      padding: '0 12px',
                      border: '1px solid #D5DCE8',
                      borderRadius: 10,
                      background: '#FFFFFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#0B1B3F',
                      cursor: 'pointer',
                    }}
                  >
                    Cancel
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      recordActivity({
                        who: 'Company Admin',
                        module: 'users',
                        summary: 'Updated permissions for custom role Regional Auditor',
                        from: 'Web admin',
                        isSecurity: true,
                        relatedPath: '/roles',
                        relatedLabel: 'Regional Auditor',
                      });
                      navigate('/roles');
                    }}
                    style={{
                      height: 38,
                      padding: '0 14px',
                      border: 0,
                      borderRadius: 10,
                      background: '#1F5EFF',
                      font: '600 13px Inter, sans-serif',
                      color: '#FFFFFF',
                      cursor: 'pointer',
                    }}
                  >
                    Save role
                  </button>
                </div>
              </div>
            </div>
          )}

          {/* INVITES TAB */}
          {view === 'inv' && (
            <section
              style={{
                background: '#FFFFFF',
                border: '1px solid #E3E8F0',
                borderRadius: 14,
                overflow: 'hidden',
              }}
            >
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: '#F7F9FC', textAlign: 'left', color: '#4A5A78' }}>
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Invited</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Role</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Invited by</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Status</th>
                    <th style={{ padding: '10px 16px' }} />
                  </tr>
                </thead>
                <tbody>
                  {INVITES.map((i) => {
                    const sent = i.status === 'Sent';
                    return (
                      <tr key={i.email} style={{ borderTop: '1px solid #EEF1F6' }}>
                        <td style={{ padding: '11px 16px', fontWeight: 600 }}>{i.email}</td>
                        <td style={{ padding: '11px 12px' }}>{i.role}</td>
                        <td style={{ padding: '11px 12px', color: '#33415C' }}>{i.by}</td>
                        <td style={{ padding: '11px 12px' }}>
                          <span
                            style={{
                              padding: '3px 8px',
                              borderRadius: 999,
                              background: sent ? '#FEF6E0' : '#EEF1F6',
                              color: sent ? '#8A4B00' : '#3B4A63',
                              fontSize: 12,
                              fontWeight: 600,
                            }}
                          >
                            {i.status}
                          </span>
                        </td>
                        <td style={{ padding: '11px 16px', textAlign: 'right', whiteSpace: 'nowrap' }}>
                          <button
                            type="button"
                            onClick={() => setFeedback(`Resent one-time invite link to ${i.email}.`)}
                            style={{
                              border: 0,
                              background: 'transparent',
                              padding: '0 10px 0 0',
                              font: '600 13px Inter, sans-serif',
                              color: '#1F5EFF',
                              cursor: 'pointer',
                            }}
                          >
                            Resend
                          </button>
                          <button
                            type="button"
                            onClick={() => setFeedback(`Revoked invite for ${i.email}.`)}
                            style={{
                              border: 0,
                              background: 'transparent',
                              padding: 0,
                              font: '600 13px Inter, sans-serif',
                              color: '#B42318',
                              cursor: 'pointer',
                            }}
                          >
                            Revoke
                          </button>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              <p style={{ margin: 0, padding: '12px 16px', fontSize: 12, color: '#6B7A95', borderTop: '1px solid #EEF1F6' }}>
                Invite links work once and expire after 72 hours. New users set a password and two-step verification on first sign-in.
              </p>
            </section>
          )}
        </>
      )}

      {/* Modals: Invite user, Reset sign-in, Deactivate */}
      <ModalWindow
        open={modal !== null}
        onClose={() => setModal(null)}
        module="users"
        destructive={modal === 'deact'}
        title={modalTitle}
        subtitle={modalSub}
        width={560}
        topOffset={120}
        footer={
          <>
            <button
              type="button"
              onClick={() => setModal(null)}
              style={{
                height: 42,
                padding: '0 16px',
                border: '1px solid #D5DCE8',
                borderRadius: 10,
                background: '#FFFFFF',
                font: '600 14px Inter, sans-serif',
                color: '#0B1B3F',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              onClick={handleModalSubmit}
              style={{
                height: 42,
                padding: '0 18px',
                border: 0,
                borderRadius: 10,
                background: modalBtnBg,
                font: '600 14px Inter, sans-serif',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              {modalBtn}
            </button>
          </>
        }
      >
        {modal === 'invite' && (
          <>
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Full name
                <input
                  type="text"
                  defaultValue="Meera Iyer"
                  style={{
                    height: 40,
                    padding: '0 10px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    color: '#0B1B3F',
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Work email
                <input
                  type="email"
                  defaultValue="meera.iyer@company.example"
                  style={{
                    height: 40,
                    padding: '0 10px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    color: '#0B1B3F',
                  }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Role
                <select
                  style={{
                    height: 40,
                    padding: '0 8px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    background: '#FFFFFF',
                    color: '#0B1B3F',
                  }}
                >
                  <option>Auditor</option>
                  <option>Branch Manager</option>
                  <option>Store Keeper</option>
                  <option>Finance</option>
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Signs in on
                <select
                  style={{
                    height: 40,
                    padding: '0 8px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 10,
                    font: '400 14px Inter, sans-serif',
                    background: '#FFFFFF',
                    color: '#0B1B3F',
                  }}
                >
                  <option>Handheld app only</option>
                  <option>Web admin and handheld</option>
                </select>
              </label>
            </div>
            <span style={{ fontSize: 13, fontWeight: 600 }}>Branch access</span>
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
              {INVITE_BRANCHES.map((b) => (
                <label
                  key={b.name}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 6,
                    padding: '6px 10px',
                    border: '1px solid #D5DCE8',
                    borderRadius: 999,
                    fontSize: 13,
                  }}
                >
                  <input type="checkbox" defaultChecked={b.on} />
                  {b.name}
                </label>
              ))}
            </div>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#F7F9FC', color: '#4A5A78', fontSize: 13 }}>
              We email a one-time link. Handheld users also set a 6-digit PIN the first time they sign in on an approved handheld.
            </div>
          </>
        )}

        {modal === 'reset' && (
          <>
            <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>
                What should Ravi set up again?
              </legend>
              <label
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'flex-start',
                  padding: 12,
                  border: resetTwoStep ? '2px solid #A21CAF' : '1px solid #D5DCE8',
                  borderRadius: 10,
                  background: resetTwoStep ? '#FCF5FD' : '#FFFFFF',
                  fontSize: 14,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={resetTwoStep}
                  onChange={(e) => setResetTwoStep(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <strong>Two-step verification</strong>
                  <span style={{ fontSize: 13, color: '#4A5A78' }}>
                    Removes the authenticator app and recovery codes. Asked again at next web sign-in.
                  </span>
                </span>
              </label>
              <label
                style={{
                  display: 'flex',
                  gap: 10,
                  alignItems: 'flex-start',
                  padding: 12,
                  border: resetPin ? '2px solid #A21CAF' : '1px solid #D5DCE8',
                  borderRadius: 10,
                  background: resetPin ? '#FCF5FD' : '#FFFFFF',
                  fontSize: 14,
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={resetPin}
                  onChange={(e) => setResetPin(e.target.checked)}
                  style={{ marginTop: 3 }}
                />
                <span style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <strong>Handheld PIN</strong>
                  <span style={{ fontSize: 13, color: '#4A5A78' }}>
                    Clears the PIN on all handhelds. Ravi sets a new one at next sign-in.
                  </span>
                </span>
              </label>
            </fieldset>
            <div style={{ padding: '10px 12px', borderRadius: 10, background: '#FEF6E0', color: '#8A4B00', fontSize: 13 }}>
              All of Ravi&apos;s sessions are signed out. Confirm who asked for this, for example by phone, before resetting.
            </div>
          </>
        )}

        {modal === 'deact' && (
          <>
            <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 14, color: '#33415C' }}>
              <span>Ravi can&apos;t sign in on the web or any handheld. History, audits and activity stay as they are.</span>
              <span style={{ padding: '10px 12px', borderRadius: 10, background: '#FEF6E0', color: '#8A4B00', fontSize: 13 }}>
                Ravi still holds 3 checked-out assets. Start an employee clearance in Operations to get them back.
              </span>
            </div>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Reason (kept in the activity log)
              <input
                type="text"
                value={deactReason}
                onChange={(e) => setDeactReason(e.target.value)}
                placeholder="For example: left the company on 30 Nov"
                style={{
                  height: 40,
                  padding: '0 10px',
                  border: '1px solid #D5DCE8',
                  borderRadius: 10,
                  font: '400 14px Inter, sans-serif',
                  color: '#0B1B3F',
                }}
              />
            </label>
          </>
        )}
      </ModalWindow>
    </AppShell>
  );
}
