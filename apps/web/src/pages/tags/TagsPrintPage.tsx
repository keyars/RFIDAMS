import { useCallback, useEffect, useMemo, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { SessionExpiredError } from '../../lib/apiClient';
import { tagsJson, type TagsLookups } from './tagsApi';
import { PrintTagsView } from './PrintTagsView';
import { BatchesView } from './BatchesView';
import { BatchDetailView } from './BatchDetailView';
import { TagTypesView } from './TagTypesView';
import { TaggingJobsView } from './TaggingJobsView';
import { TaggingJobDetailView } from './TaggingJobDetailView';

type TagsView = 'print' | 'batches' | 'batch' | 'jobs' | 'job' | 'types';

export function TagsPrintPage() {
  const location = useLocation();
  const navigate = useNavigate();
  const { id: batchCode } = useParams<{ id?: string }>();

  const view: TagsView = useMemo(() => {
    if (location.pathname.startsWith('/tags/types')) return 'types';
    if (location.pathname.startsWith('/tags/jobs')) return batchCode ? 'job' : 'jobs';
    if (location.pathname.startsWith('/tags/batches')) return batchCode ? 'batch' : 'batches';
    return 'print';
  }, [location.pathname, batchCode]);

  const [lookups, setLookups] = useState<TagsLookups | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [refreshKey, setRefreshKey] = useState(0);

  const loadLookups = useCallback(async () => {
    try {
      setLookups(await tagsJson<TagsLookups>('/api/tags/lookups'));
      setError(null);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    }
  }, []);

  useEffect(() => {
    void loadLookups();
  }, [loadLookups, refreshKey]);

  const onChanged = useCallback(() => setRefreshKey((k) => k + 1), []);

  const pageTitle =
    view === 'print'
      ? 'Print tags'
      : view === 'batches'
        ? 'Print batches'
        : view === 'batch'
          ? `Print batch ${batchCode}`
          : view === 'jobs'
            ? 'Tagging jobs'
            : view === 'job'
              ? 'Tagging job'
              : 'Tag types';

  return (
    <AppShell activeModule="tags">
      <PageHeader module="tags" breadcrumbs={[{ label: 'RFID' }, { label: 'Tags & Printing' }]} title={pageTitle} hideSampleLabel />

      <div role="tablist" aria-label="Tags and printing" style={{ display: 'flex', flexWrap: 'wrap', gap: 4, borderBottom: '1px solid #E3E8F0' }}>
        {(
          [
            { key: 'print', label: 'Print tags', to: '/tags/print' },
            { key: 'batches', label: 'Print batches', to: '/tags/batches' },
            { key: 'jobs', label: 'Tagging jobs', to: '/tags/jobs' },
            { key: 'types', label: 'Tag types', to: '/tags/types' },
          ] as const
        ).map((t) => {
          const active = view === t.key || (t.key === 'batches' && view === 'batch') || (t.key === 'jobs' && view === 'job');
          return (
            <button
              key={t.key}
              type="button"
              role="tab"
              aria-selected={active}
              onClick={() => navigate(t.to)}
              style={{
                height: 40,
                padding: '0 14px',
                border: 0,
                borderBottom: `2px solid ${active ? '#7C3AED' : 'transparent'}`,
                background: 'transparent',
                font: '600 14px Inter, sans-serif',
                color: active ? '#5B21B6' : '#4A5A78',
                cursor: 'pointer',
              }}
            >
              {t.label}
            </button>
          );
        })}
        <Link
          to="/tags/templates"
          role="tab"
          aria-selected={false}
          style={{
            height: 40,
            padding: '0 14px',
            display: 'flex',
            alignItems: 'center',
            borderBottom: '2px solid transparent',
            font: '600 14px Inter, sans-serif',
            color: '#4A5A78',
            textDecoration: 'none',
          }}
        >
          ZPL templates
        </Link>
      </div>

      {error && <ErrorBanner message={error} onRetry={() => void loadLookups()} />}

      {view === 'print' && <PrintTagsView lookups={lookups} onChanged={onChanged} />}
      {view === 'batches' && <BatchesView refreshKey={refreshKey} />}
      {view === 'batch' && batchCode && <BatchDetailView key={batchCode} code={batchCode} onChanged={onChanged} />}
      {view === 'jobs' && <TaggingJobsView refreshKey={refreshKey} />}
      {view === 'job' && batchCode && <TaggingJobDetailView key={batchCode} id={batchCode} canPrint={lookups?.canPrint ?? false} onChanged={onChanged} />}
      {view === 'types' && <TagTypesView lookups={lookups} onChanged={onChanged} />}
    </AppShell>
  );
}
