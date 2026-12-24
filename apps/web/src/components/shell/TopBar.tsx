import { useEffect, useRef, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useBranch } from '../../context/BranchContext';
import { useJobs } from '../../context/JobsContext';
import { NotificationsBell } from './NotificationsBell';
import { SearchBox } from './SearchBox';
import { UiIcon } from '../icons/Icons';
import { IconButton, LinkButton } from '../primitives/Button';
import { DropdownMenu } from '../primitives/DropdownMenu';
import { ProgressBar } from '../charts/ProgressBar';
import styles from './AppShell.module.css';

export function TopBar() {
  const { user, signOut } = useAuth();
  const { selectedBranch, branches, setBranchId } = useBranch();
  const { jobs } = useJobs();
  const navigate = useNavigate();

  const [jobsOpen, setJobsOpen] = useState(false);

  const jobsRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (jobsRef.current && !jobsRef.current.contains(e.target as Node)) {
        setJobsOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setJobsOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  return (
    <header className={styles.topbar}>
      <SearchBox />

      {user?.companyName && (
        <div
          title={user.industryConfig?.tagline || user.companyName}
          style={{
            display: 'inline-flex',
            alignItems: 'center',
            gap: 8,
            padding: '5px 11px',
            borderRadius: 999,
            background: 'var(--c-subtle)',
            border: '1px solid var(--c-border)',
            fontSize: 12.5,
            fontWeight: 600,
            color: 'var(--c-text)',
            whiteSpace: 'nowrap',
            maxWidth: 320,
            overflow: 'hidden',
            textOverflow: 'ellipsis',
          }}
        >
          <span
            style={{
              width: 8,
              height: 8,
              borderRadius: '50%',
              background: user.industryConfig?.colour || 'var(--c-primary)',
              flexShrink: 0,
            }}
          />
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis' }}>{user.companyName}</span>
          {user.industryConfig?.shortLabel && (
            <span
              style={{
                padding: '2px 7px',
                borderRadius: 999,
                background: `${user.industryConfig.colour || '#006A71'}18`,
                color: user.industryConfig.colour || 'var(--c-primary)',
                fontSize: 11,
                fontWeight: 700,
                flexShrink: 0,
              }}
            >
              {user.industryConfig.shortLabel}
            </span>
          )}
        </div>
      )}

      <DropdownMenu
        trigger={({ toggle, ...aria }) => (
          <button
            type="button"
            className={styles.branchBtn}
            onClick={toggle}
            {...aria}
          >
            {selectedBranch.name} ▾
          </button>
        )}
        items={branches.map((b) => ({
          id: b.id,
          label: b.id === selectedBranch.id ? `✓ ${b.name}` : b.name,
          onSelect: () => setBranchId(b.id),
        }))}
      />

      <div ref={jobsRef} style={{ position: 'relative' }}>
        <IconButton
          aria-label="Background jobs"
          aria-expanded={jobsOpen}
          onClick={() => {
            setJobsOpen((v) => !v);
              }}
        >
          <UiIcon name="jobs" size={18} color="var(--c-text)" />
        </IconButton>
        {jobsOpen && (
          <div className={styles.popover} role="dialog" aria-label="Background jobs">
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
              <span className={styles.popoverTitle}>Background jobs</span>
              <LinkButton to="/reports/exports" onClick={() => setJobsOpen(false)}>
                View exports
              </LinkButton>
            </div>
            {jobs.length === 0 && (
              <span style={{ fontSize: 13, color: 'var(--c-text-muted)' }}>No background jobs in this session.</span>
            )}
            {jobs.map((job) => (
              <div key={job.id} className={styles.jobItem}>
                <span className={styles.jobItemTitle}>{job.title}</span>
                <span style={{ color: 'var(--c-text-muted)' }}>{job.detail}</span>
                {job.status === 'running' && (
                  <ProgressBar value={job.progress} module="reports" />
                )}
                {job.status === 'failed' && (
                  <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-danger-fg)' }}>Failed</span>
                )}
                {job.status === 'ready' && job.onDownload && (
                  <button
                    type="button"
                    onClick={() => void job.onDownload!().catch(() => {})}
                    style={{
                      alignSelf: 'flex-start',
                      border: 0,
                      background: 'transparent',
                      padding: 0,
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--c-primary)',
                      cursor: 'pointer',
                      marginTop: 2,
                    }}
                  >
                    Download {job.format ?? 'file'} ↓
                  </button>
                )}
                {job.linkTo && (
                  <LinkButton to={job.linkTo} onClick={() => setJobsOpen(false)}>
                    {job.linkLabel ?? 'Open'}
                  </LinkButton>
                )}
                {job.status === 'ready' && !job.onDownload && job.downloadUrl && (
                  <a
                    href={job.downloadUrl}
                    download={job.fileName ?? true}
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--c-primary)',
                      textDecoration: 'none',
                      marginTop: 2,
                    }}
                  >
                    Download {job.format ?? 'file'} ↓
                  </a>
                )}
              </div>
            ))}
          </div>
        )}
      </div>

      <NotificationsBell />

      <DropdownMenu
        trigger={({ toggle, ...aria }) => (
          <button
            type="button"
            className={styles.userChip}
            onClick={toggle}
            {...aria}
          >
            <span className={styles.avatar}>{user?.initials ?? 'U'}</span>
            <span>{user?.name ?? 'Signed in'}</span>
          </button>
        )}
        items={[
          {
            id: 'settings',
            label: 'Settings',
            onSelect: () => navigate('/settings/company'),
          },
          {
            id: 'my-security',
            label: 'My security',
            onSelect: () => navigate('/my-security'),
          },
          {
            id: 'notifications',
            label: 'Notifications',
            onSelect: () => navigate('/notifications'),
          },
          {
            id: 'activity',
            label: 'Activity log',
            onSelect: () => navigate('/activity'),
          },
          {
            id: 'signout',
            label: 'Sign out',
            danger: true,
            dividerBefore: true,
            onSelect: async () => {
              await signOut();
              navigate('/login', { replace: true });
            },
          },
        ]}
      />
    </header>
  );
}
