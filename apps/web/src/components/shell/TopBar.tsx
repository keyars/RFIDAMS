import React, { useEffect, useRef, useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useBranch } from '../../context/BranchContext';
import { useJobs } from '../../context/JobsContext';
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

  const [searchQuery, setSearchQuery] = useState('');
  const [jobsOpen, setJobsOpen] = useState(false);
  const [notifOpen, setNotifOpen] = useState(false);

  const jobsRef = useRef<HTMLDivElement>(null);
  const notifRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    function onDocClick(e: MouseEvent) {
      if (jobsRef.current && !jobsRef.current.contains(e.target as Node)) {
        setJobsOpen(false);
      }
      if (notifRef.current && !notifRef.current.contains(e.target as Node)) {
        setNotifOpen(false);
      }
    }
    function onKey(e: KeyboardEvent) {
      if (e.key === 'Escape') {
        setJobsOpen(false);
        setNotifOpen(false);
      }
    }
    document.addEventListener('mousedown', onDocClick);
    document.addEventListener('keydown', onKey);
    return () => {
      document.removeEventListener('mousedown', onDocClick);
      document.removeEventListener('keydown', onKey);
    };
  }, []);

  function onSearchSubmit(e: React.FormEvent) {
    e.preventDefault();
    const q = searchQuery.trim();
    if (q) {
      navigate(`/assets?q=${encodeURIComponent(q)}`);
    } else {
      navigate('/assets');
    }
  }

  return (
    <header className={styles.topbar}>
      <form className={styles.searchWrap} onSubmit={onSearchSubmit} role="search">
        <UiIcon name="search" size={18} />
        <label htmlFor="global-asset-search" className="sr-only">
          Search
        </label>
        <input
          id="global-asset-search"
          type="search"
          value={searchQuery}
          onChange={(e) => setSearchQuery(e.target.value)}
          placeholder="Search assets by code, name, serial or EPC"
          className={styles.searchInput}
        />
      </form>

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
            setNotifOpen(false);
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

      <div ref={notifRef} style={{ position: 'relative' }}>
        <IconButton
          aria-label="Notifications, 4 unread"
          aria-expanded={notifOpen}
          onClick={() => {
            setNotifOpen((v) => !v);
            setJobsOpen(false);
          }}
        >
          <UiIcon name="bell" size={18} color="var(--c-text)" />
        </IconButton>
        {notifOpen && (
          <div className={styles.popover} role="dialog" aria-label="Notifications">
            <span className={styles.popoverTitle}>Notifications (4)</span>
            <div className={styles.jobItem}>
              <span className={styles.jobItemTitle}>Audit waiting for approval</span>
              <Link to="/audits/sessions/AUD-2041" onClick={() => setNotifOpen(false)}>
                Floor 2 · Finance · 3 missing
              </Link>
            </div>
            <div className={styles.jobItem}>
              <span className={styles.jobItemTitle}>Watchlist hit · Live</span>
              <Link to="/missing/workbench" onClick={() => setNotifOpen(false)}>
                AST-009812 spotted by HH-07 at Dubai HQ
              </Link>
            </div>
          </div>
        )}
      </div>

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
            id: 'activity',
            label: 'Activity log',
            onSelect: () => navigate('/activity'),
          },
          {
            id: 'dev',
            label: 'Components showcase',
            dividerBefore: true,
            onSelect: () => navigate('/dev/components'),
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
