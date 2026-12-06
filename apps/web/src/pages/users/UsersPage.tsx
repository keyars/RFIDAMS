import { useCallback, useEffect, useState } from 'react';
import { useLocation, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { CardSkeleton, TableSkeleton } from '../../components/feedback/Skeleton';
import { Tabs } from '../../components/navigation/Tabs';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { useBranchFilter } from '../../context/BranchContext';
import { Notice, primaryBtn, secondaryBtn } from '../audits/auditsUi';
import { useLoad } from '../operations/opsUi';
import { api, download, num, type UserOptions, type UsersSummary } from './usersApi';
import { InviteModal } from './InviteModal';
import { InvitesView } from './InvitesView';
import { RoleEditor } from './RoleEditor';
import { RolesView } from './RolesView';
import { UserDetailView } from './UserDetailView';
import { UsersView, userParams, type UserFilters } from './UsersView';

type Tab = 'users' | 'roles' | 'invites';
const TITLES: Record<Tab, string> = { users: 'Users', roles: 'Roles', invites: 'Invites' };
const REFRESH_SECONDS = 30;

export function UsersPage() {
  const params = useParams<{ id?: string }>();
  const { pathname } = useLocation();
  const navigate = useNavigate();
  const [search, setSearch] = useSearchParams();
  const { branchId } = useBranchFilter();
  const tab: Tab = pathname.startsWith('/roles') ? 'roles' : pathname.startsWith('/users/invites') ? 'invites' : 'users';
  const userId = tab === 'users' ? params.id : undefined;
  const roleId = tab === 'roles' ? params.id : undefined;

  const [tick, setTick] = useState(0);
  const [notice, setNotice] = useState<{ tone: 'success' | 'error'; text: string } | null>(null);
  const [modal, setModal] = useState<'invite' | 'pin' | null>(null);
  const [filters, setFilters] = useState<UserFilters>({ state: '', roleId: '', signsIn: '', twoStep: '', q: '' });
  const summary = useLoad(() => api<UsersSummary>(`/api/users/summary${branchId ? `?branchId=${branchId}` : ''}`), `summary:${branchId}`, tick);
  const s = summary.data;
  const options = useLoad(() => (s?.can.manage ? api<UserOptions>('/api/users/options') : Promise.resolve(null)), `options:${s?.can.manage}`, tick);

  useEffect(() => {
    const t = setInterval(() => {
      if (document.visibilityState === 'visible') setTick((n) => n + 1);
    }, REFRESH_SECONDS * 1000);
    return () => clearInterval(t);
  }, []);

  const wanted = search.get('modal');
  useEffect(() => {
    if (wanted !== 'invite' || !s) return;
    if (s.can.manage) setModal('invite');
    setSearch({}, { replace: true });
  }, [wanted, s, setSearch]);

  const changed = useCallback((text: string) => {
    setNotice({ tone: 'success', text });
    setTick((n) => n + 1);
  }, []);

  const exportCsv = () => {
    download(`/api/users/export?${new URLSearchParams(userParams(filters, branchId))}`, 'users.csv').catch((e: Error) => setNotice({ tone: 'error', text: e.message }));
  };

  return (
    <AppShell activeModule="users">
      <PageHeader
        module="users"
        breadcrumbs={[{ label: 'Users & Roles' }]}
        title={userId ? 'User' : roleId ? (roleId === 'new' ? 'New role' : 'Role') : TITLES[tab]}
        hideSampleLabel
        actions={
          s && (
            <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
              {tab === 'users' && !userId && <button type="button" style={secondaryBtn} onClick={exportCsv}>Export</button>}
              {s.can.roles && tab === 'roles' && !roleId && <button type="button" style={primaryBtn} onClick={() => navigate('/roles/new')}>+ New role</button>}
              {s.can.manage && tab !== 'roles' && <button type="button" style={secondaryBtn} onClick={() => setModal('pin')}>Create with a PIN</button>}
              {s.can.manage && tab !== 'roles' && <button type="button" style={primaryBtn} onClick={() => setModal('invite')}>+ Invite a user</button>}
            </div>
          )
        }
      />

      <Tabs
        ariaLabel="Users and roles"
        module="users"
        activeId={tab}
        onChange={(id) => navigate(id === 'users' ? '/users' : id === 'roles' ? '/roles' : '/users/invites')}
        tabs={[
          { id: 'users', label: 'Users', ...(s ? { count: num(s.total) } : {}) },
          { id: 'roles', label: 'Roles' },
          ...(s?.can.manage ? [{ id: 'invites', label: 'Invites', ...(s.invites ? { count: num(s.invites), countTone: 'warning' as const } : {}) }] : []),
        ]}
      />

      {notice && <Notice tone={notice.tone} onDismiss={() => setNotice(null)}>{notice.text}</Notice>}

      {summary.error ? (
        <ErrorBanner message={summary.error} onRetry={() => void summary.reload()} />
      ) : !s ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 16 }}>
          <CardSkeleton lines={3} />
          <TableSkeleton rows={6} columns={6} />
        </div>
      ) : tab === 'roles' ? (
        roleId ? <RoleEditor key={roleId + search.get('from')} id={roleId} canManage={s.can.roles} tick={tick} onChanged={changed} /> : <RolesView tick={tick} />
      ) : tab === 'invites' ? (
        <InvitesView canManage={s.can.manage} tick={tick} onChanged={changed} />
      ) : userId ? (
        <UserDetailView key={userId} id={userId} summary={s} tick={tick} onChanged={changed} />
      ) : (
        <UsersView key={branchId} summary={s} filters={filters} onFilters={setFilters} tick={tick} />
      )}

      {s && options.data && modal && <InviteModal options={options.data} defaultBranchId={branchId} mode={modal} onClose={() => setModal(null)} onChanged={changed} />}
    </AppShell>
  );
}
