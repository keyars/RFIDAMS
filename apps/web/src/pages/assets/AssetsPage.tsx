import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useBranch } from '../../context/BranchContext';
import { useJobs } from '../../context/JobsContext';
import { useActivity } from '../../context/ActivityContext';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { Button } from '../../components/primitives/Button';
import { Tabs } from '../../components/navigation/Tabs';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import {
  formatMoney,
  formatShortDate,
  statusBadgeStyle,
  tagBadgeStyle,
  type AssetListItem,
  type AssetsListResponse,
  type AssetsLookupsResponse,
} from './assetsApi';

type ViewId = 'all' | 'untagged' | 'missing' | 'checked-out' | 'deleted';

export function AssetsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { user, hasPermission } = useAuth();
  const { selectedBranch } = useBranch();
  const { enqueueJob } = useJobs();
  const { recordActivity } = useActivity();

  const canCreate = hasPermission('edit_assets') || hasPermission('asset.create');
  const canUpdate = hasPermission('edit_assets') || hasPermission('asset.update');
  const canImport = hasPermission('edit_assets') || hasPermission('asset.import');
  const canExport = hasPermission('view_assets') || hasPermission('asset.export');

  const rawView = searchParams.get('view');
  const activeView: ViewId =
    rawView === 'untagged' || rawView === 'missing' || rawView === 'checked-out' || rawView === 'deleted'
      ? rawView
      : 'all';

  const [searchInput, setSearchInput] = useState(searchParams.get('q') ?? '');
  const [debouncedQ, setDebouncedQ] = useState(searchParams.get('q') ?? '');
  const [categoryId, setCategoryId] = useState('');
  const [tagState, setTagState] = useState('all');
  const [statusFilter, setStatusFilter] = useState('all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [lookups, setLookups] = useState<AssetsLookupsResponse | null>(null);
  const [data, setData] = useState<AssetsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [previewOffsetY, setPreviewOffsetY] = useState(0);

  const listLayoutRef = useRef<HTMLDivElement | null>(null);
  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const previewRailRef = useRef<HTMLDivElement | null>(null);
  const previewCardRef = useRef<HTMLElement | null>(null);
  const rowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});

  // Soft delete modal state
  const [deleteTarget, setDeleteTarget] = useState<{ mode: 'single'; item: AssetListItem } | { mode: 'bulk'; count: number } | null>(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [mutating, setMutating] = useState(false);

  // Export modal state
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<'csv' | 'pdf'>('csv');
  const [exportSelectedOnly, setExportSelectedOnly] = useState(false);
  const [exporting, setExporting] = useState(false);

  const seqRef = useRef(0);

  // Debounce search input
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQ(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // Load lookup dropdowns once
  useEffect(() => {
    let active = true;
    apiFetch('/api/assets/lookups')
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as AssetsLookupsResponse;
        if (active) setLookups(json);
      })
      .catch(() => {});
    return () => {
      active = false;
    };
  }, []);

  const loadAssets = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++seqRef.current;
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams();
        qs.set('page', String(page));
        qs.set('pageSize', String(pageSize));
        qs.set('view', activeView);
        if (selectedBranch.id !== 'all') qs.set('branch', selectedBranch.id);
        if (categoryId) qs.set('categoryId', categoryId);
        if (tagState !== 'all') qs.set('tagState', tagState);
        if (statusFilter !== 'all') qs.set('status', statusFilter);
        if (debouncedQ) qs.set('q', debouncedQ);

        const res = await apiFetch(`/api/assets?${qs.toString()}`, { signal });
        if (!res.ok) {
          const body = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(body.error || 'Failed to load assets from PostgreSQL.');
        }
        const json = (await res.json()) as AssetsListResponse;
        if (seq === seqRef.current) {
          setData(json);
          setSelectedIds(new Set());
          setFocusedId((prev) =>
            prev && json.items.some((i) => i.id === prev)
              ? prev
              : json.items[0]?.id ?? null,
          );
        }
      } catch (err) {
        if (err instanceof SessionExpiredError) return;
        if ((err as DOMException)?.name === 'AbortError') return;
        if (seq === seqRef.current) {
          setError((err as Error).message || 'Could not load assets.');
        }
      } finally {
        if (seq === seqRef.current) setLoading(false);
      }
    },
    [page, pageSize, activeView, selectedBranch.id, categoryId, tagState, statusFilter, debouncedQ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAssets(controller.signal);
    return () => controller.abort();
  }, [loadAssets]);

  function showToast(msg: string) {
    setToast(msg);
    window.setTimeout(() => setToast(null), 4500);
  }

  function setView(viewId: string) {
    const next = new URLSearchParams(searchParams);
    if (viewId === 'all') next.delete('view');
    else next.set('view', viewId);
    setSearchParams(next);
    setPage(1);
    setSelectedIds(new Set());
  }

  function toggleRow(id: string) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const items = data?.items ?? [];
  const allOnPageChecked = items.length > 0 && items.every((r) => selectedIds.has(r.id));
  const focusedAsset = items.find((i) => i.id === focusedId) ?? null;

  // Keep the right-side preview card vertically aligned adjacent to the active row
  const alignPreviewToRow = useCallback((assetId: string | null) => {
    if (!assetId) {
      setPreviewOffsetY(0);
      return;
    }
    const layoutEl = listLayoutRef.current;
    const tableEl = tableContainerRef.current;
    const railEl = previewRailRef.current;
    const cardEl = previewCardRef.current;
    const rowEl = rowRefs.current[assetId];
    if (!layoutEl || !tableEl || !railEl || !cardEl || !rowEl) {
      setPreviewOffsetY(0);
      return;
    }

    const layoutRect = layoutEl.getBoundingClientRect();
    const tableRect = tableEl.getBoundingClientRect();
    const railRect = railEl.getBoundingClientRect();

    // If preview wrapped below the table on narrow viewports, keep offset at 0
    if (railRect.left <= tableRect.left + 100) {
      setPreviewOffsetY(0);
      return;
    }

    const rowRect = rowEl.getBoundingClientRect();
    const cardHeight = cardEl.offsetHeight;
    const rawOffset = rowRect.top - layoutRect.top;
    const maxOffset = Math.max(0, tableEl.offsetHeight - cardHeight);
    setPreviewOffsetY(Math.max(0, Math.min(Math.round(rawOffset), maxOffset)));
  }, []);

  useEffect(() => {
    const raf = window.requestAnimationFrame(() => alignPreviewToRow(focusedId));
    const onResize = () => alignPreviewToRow(focusedId);
    window.addEventListener('resize', onResize);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', onResize);
    };
  }, [focusedId, items, alignPreviewToRow]);

  function toggleAllOnPage(checked: boolean) {
    setSelectedIds(checked ? new Set(items.map((r) => r.id)) : new Set());
  }

  async function confirmSoftDelete() {
    if (!deleteTarget || mutating) return;
    const reason = deleteReason.trim();
    if (!reason) return;
    setMutating(true);
    try {
      if (deleteTarget.mode === 'single') {
        const res = await apiFetch(`/api/assets/${deleteTarget.item.id}/soft-delete`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ reason }),
        });
        if (!res.ok) {
          const b = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(b.error || 'Failed to soft delete asset.');
        }
        recordActivity({
          who: user?.name ?? 'Admin',
          module: 'assets',
          summary: `Soft deleted ${deleteTarget.item.assetCode} (${deleteTarget.item.name})`,
          from: '127.0.0.1',
          reason,
        });
        showToast(`Soft deleted ${deleteTarget.item.assetCode}. You can recover it from the Deleted tab.`);
      } else {
        const ids = Array.from(selectedIds);
        const res = await apiFetch('/api/assets/bulk-soft-delete', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ ids, reason }),
        });
        if (!res.ok) throw new Error('Bulk soft delete failed.');
        const body = (await res.json()) as { affected: number };
        showToast(`Soft deleted ${body.affected} asset(s). Recoverable from the Deleted tab.`);
      }
      setDeleteTarget(null);
      setDeleteReason('');
      await loadAssets();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleRecoverSingle(item: AssetListItem) {
    if (mutating) return;
    setMutating(true);
    try {
      const res = await apiFetch(`/api/assets/${item.id}/recover`, { method: 'POST' });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to recover asset.');
      }
      recordActivity({
        who: user?.name ?? 'Admin',
        module: 'assets',
        summary: `Recovered soft-deleted asset ${item.assetCode} (${item.name})`,
        from: '127.0.0.1',
      });
      showToast(`Recovered ${item.assetCode} back to the active Asset Register.`);
      await loadAssets();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleRecoverBulk() {
    if (mutating || selectedIds.size === 0) return;
    setMutating(true);
    try {
      const res = await apiFetch('/api/assets/bulk-recover', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ ids: Array.from(selectedIds) }),
      });
      if (!res.ok) throw new Error('Bulk recover failed.');
      const body = (await res.json()) as { affected: number };
      showToast(`Recovered ${body.affected} asset(s) back to the active register.`);
      await loadAssets();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleExportSubmit() {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await apiFetch('/api/assets/export', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          format: exportFormat,
          view: activeView,
          branch: selectedBranch.id,
          categoryId: categoryId || undefined,
          tagState,
          status: statusFilter,
          q: debouncedQ || undefined,
          ids: exportSelectedOnly && selectedIds.size > 0 ? Array.from(selectedIds) : undefined,
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Asset export failed.');
      }
      const created = (await res.json()) as {
        fileName: string;
        rowCount: number;
        fileSizeBytes: number;
        downloadUrl: string;
      };

      const dlRes = await apiFetch(created.downloadUrl);
      if (!dlRes.ok) throw new Error('Export created, but file download failed.');
      const blob = await dlRes.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = created.fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);

      const kb = Math.max(1, Math.round(created.fileSizeBytes / 1024));
      enqueueJob({
        title: `Asset register · ${created.rowCount.toLocaleString('en-US')} rows`,
        kind: 'export',
        status: 'ready',
        progress: 100,
        detail: `${exportFormat.toUpperCase()} · ${kb} KB · ${created.fileName}`,
        format: exportFormat === 'pdf' ? 'PDF' : 'CSV',
        downloadUrl: created.downloadUrl,
        fileName: created.fileName,
      });
      setExportOpen(false);
      showToast(`Exported ${created.rowCount.toLocaleString('en-US')} assets (${created.fileName}).`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setExporting(false);
    }
  }

  const counts = data?.counts ?? { all: 0, untagged: 0, missing: 0, checkedOut: 0, deleted: 0 };

  return (
    <AppShell activeModule="assets">
      <PageHeader
        module="assets"
        breadcrumbs={[{ label: 'Assets' }]}
        title="Assets"
        hideSampleLabel
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            {canImport && (
              <Button to="/assets/import" variant="secondary">
                Import
              </Button>
            )}
            {canExport && (
              <Button
                variant="secondary"
                onClick={() => {
                  setExportSelectedOnly(selectedIds.size > 0);
                  setExportOpen(true);
                }}
              >
                Export
              </Button>
            )}
            {canCreate && (
              <Button to="/assets/new" variant="primary">
                + Add asset
              </Button>
            )}
          </div>
        }
      />

      {toast && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 'var(--r-md)',
            background: 'var(--c-success-bg)',
            color: 'var(--c-success-fg)',
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          {toast}
        </div>
      )}

      {error && <ErrorBanner message={error} onRetry={() => void loadAssets()} />}

      <Tabs
        module="assets"
        ariaLabel="Asset views"
        activeId={activeView}
        onChange={setView}
        tabs={[
          { id: 'all', label: 'All assets', count: counts.all.toLocaleString('en-US') },
          { id: 'untagged', label: 'Not tagged', count: counts.untagged.toLocaleString('en-US') },
          { id: 'missing', label: 'Missing', count: counts.missing.toLocaleString('en-US') },
          { id: 'checked-out', label: 'Checked out', count: counts.checkedOut.toLocaleString('en-US') },
          { id: 'deleted', label: 'Deleted', count: counts.deleted.toLocaleString('en-US') },
        ]}
      />

      {/* Live DB Filters */}
      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 10,
          alignItems: 'center',
          padding: 12,
          borderRadius: 'var(--r-card)',
          background: 'var(--c-card)',
          border: '1px solid var(--c-border)',
        }}
      >
        <input
          type="search"
          aria-label="Search assets"
          value={searchInput}
          onChange={(e) => setSearchInput(e.target.value)}
          placeholder="Search code, name, serial, or EPC…"
          style={{
            flex: '1 1 240px',
            height: 38,
            padding: '0 12px',
            border: '1px solid var(--c-border-input)',
            borderRadius: 'var(--r-md)',
            fontSize: 13,
            color: 'var(--c-text)',
            background: 'var(--c-card)',
          }}
        />
        <select
          aria-label="Filter by category"
          value={categoryId}
          onChange={(e) => {
            setCategoryId(e.target.value);
            setPage(1);
          }}
          style={{
            height: 38,
            padding: '0 10px',
            border: '1px solid var(--c-border-input)',
            borderRadius: 'var(--r-md)',
            fontSize: 13,
            background: 'var(--c-card)',
            color: 'var(--c-text)',
          }}
        >
          <option value="">All categories</option>
          {(lookups?.categories ?? []).map((c) => (
            <option key={c.id} value={c.id}>
              {c.name}
            </option>
          ))}
        </select>
        {activeView !== 'deleted' && (
          <>
            <select
              aria-label="Filter by tag state"
              value={tagState}
              onChange={(e) => {
                setTagState(e.target.value);
                setPage(1);
              }}
              style={{
                height: 38,
                padding: '0 10px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                fontSize: 13,
                background: 'var(--c-card)',
                color: 'var(--c-text)',
              }}
            >
              <option value="all">All tag states</option>
              <option value="verified">Verified</option>
              <option value="tagged">Tagged</option>
              <option value="printed">Tag printed</option>
              <option value="not_tagged">Not tagged</option>
            </select>
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value);
                setPage(1);
              }}
              style={{
                height: 38,
                padding: '0 10px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                fontSize: 13,
                background: 'var(--c-card)',
                color: 'var(--c-text)',
              }}
            >
              <option value="all">All statuses</option>
              <option value="in_use">In use</option>
              <option value="in_store">In store</option>
              <option value="checked_out">Checked out</option>
              <option value="missing">Missing</option>
              <option value="under_maintenance">Under maintenance</option>
              <option value="disposed">Disposed</option>
            </select>
          </>
        )}
        {(searchInput || categoryId || tagState !== 'all' || statusFilter !== 'all') && (
          <Button
            variant="secondary"
            onClick={() => {
              setSearchInput('');
              setDebouncedQ('');
              setCategoryId('');
              setTagState('all');
              setStatusFilter('all');
              setPage(1);
            }}
          >
            Clear filters
          </Button>
        )}
      </div>

      {/* Bulk action bar */}
      {selectedIds.size > 0 && (
        <div
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 10,
            padding: '10px 14px',
            borderRadius: 'var(--r-md)',
            background: 'var(--c-primary-tint)',
            border: '1px solid var(--c-border)',
            fontSize: 13,
            fontWeight: 600,
          }}
        >
          <span>{selectedIds.size} selected</span>
          <span style={{ flex: 1 }} />
          {activeView === 'deleted' ? (
            canUpdate && (
              <Button variant="primary" disabled={mutating} onClick={() => void handleRecoverBulk()}>
                Recover selected ({selectedIds.size})
              </Button>
            )
          ) : (
            <>
              {canExport && (
                <Button
                  variant="secondary"
                  onClick={() => {
                    setExportSelectedOnly(true);
                    setExportOpen(true);
                  }}
                >
                  Export selected
                </Button>
              )}
              {canUpdate && (
                <Button
                  variant="destructive"
                  onClick={() => {
                    setDeleteReason('');
                    setDeleteTarget({ mode: 'bulk', count: selectedIds.size });
                  }}
                >
                  Soft delete selected
                </Button>
              )}
            </>
          )}
        </div>
      )}

      {loading && !data ? (
        <TableSkeleton rows={8} columns={7} />
      ) : items.length === 0 ? (
        <EmptyState
          module="assets"
          message={
            activeView === 'deleted'
              ? 'No soft-deleted assets. Assets removed with Soft Delete appear here so you can recover them anytime.'
              : 'No matching assets. Try adjusting your search query, category, or branch filter.'
          }
          action={
            activeView !== 'deleted' && canCreate ? (
              <Button to="/assets/new" variant="primary">
                + Add asset
              </Button>
            ) : undefined
          }
        />
      ) : (
        <div
          ref={listLayoutRef}
          style={{ display: 'flex', gap: 16, alignItems: 'stretch', flexWrap: 'wrap' }}
        >
          {/* Main Table */}
          <div
            ref={tableContainerRef}
            style={{
              flex: '1 1 700px',
              minWidth: 0,
              background: 'var(--c-card)',
              border: '1px solid var(--c-border)',
              borderRadius: 'var(--r-card)',
              overflow: 'hidden',
            }}
          >
            <div style={{ overflowX: 'auto' }}>
              <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                <thead>
                  <tr style={{ background: 'var(--c-subtle)', borderBottom: '1px solid var(--c-border)', textAlign: 'left' }}>
                    <th style={{ padding: '10px 12px', width: 34 }}>
                      <input
                        type="checkbox"
                        aria-label="Select all assets on page"
                        checked={allOnPageChecked}
                        onChange={(e) => toggleAllOnPage(e.target.checked)}
                      />
                    </th>
                    <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)' }}>Asset</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)' }}>Category</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)' }}>Branch &amp; Location</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)' }}>Tag</th>
                    <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)' }}>
                      {activeView === 'deleted' ? 'Deleted info' : 'Status'}
                    </th>
                    {data?.canViewFinancial && (
                      <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)', textAlign: 'right' }}>
                        Cost
                      </th>
                    )}
                    <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)', textAlign: 'right' }}>
                      Actions
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {items.map((row) => {
                    const checked = selectedIds.has(row.id);
                    const focused = row.id === focusedId;
                    const tStyle = tagBadgeStyle(row.tagState);
                    const sStyle = statusBadgeStyle(row.status);
                    return (
                      <tr
                        key={row.id}
                        ref={(el) => {
                          rowRefs.current[row.id] = el;
                        }}
                        tabIndex={0}
                        onClick={() => setFocusedId(row.id)}
                        onFocus={() => setFocusedId(row.id)}
                        style={{
                          borderBottom: '1px solid var(--c-row-divider)',
                          background: focused ? 'var(--c-primary-tint)' : 'transparent',
                          boxShadow: focused ? 'inset 3px 0 0 var(--c-primary)' : undefined,
                          cursor: 'pointer',
                        }}
                      >
                        <td
                          style={{ padding: '10px 12px' }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <input
                            type="checkbox"
                            aria-label={`Select ${row.assetCode}`}
                            checked={checked}
                            onChange={() => toggleRow(row.id)}
                          />
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <Link
                              to={`/assets/${row.id}`}
                              onClick={(e) => e.stopPropagation()}
                              style={{ fontWeight: 700, color: 'var(--c-primary)', textDecoration: 'none' }}
                            >
                              {row.assetCode}
                            </Link>
                            <span style={{ fontWeight: 600, color: 'var(--c-text)' }}>{row.name}</span>
                            {row.serialNumber && (
                              <span style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
                                SN: {row.serialNumber}
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <span style={{ fontWeight: 500 }}>{row.category.name}</span>
                            {row.category.subCategory && (
                              <span style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
                                {row.category.subCategory}
                              </span>
                            )}
                          </div>
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                            <span style={{ fontWeight: 500 }}>{row.branch.name}</span>
                            <span style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
                              {row.location.name} ({row.location.code})
                            </span>
                          </div>
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          <span
                            style={{
                              display: 'inline-block',
                              padding: '3px 8px',
                              borderRadius: 'var(--r-pill)',
                              background: tStyle.bg,
                              color: tStyle.fg,
                              fontSize: 11,
                              fontWeight: 700,
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {row.tagStateLabel}
                          </span>
                        </td>
                        <td style={{ padding: '10px 12px' }}>
                          {activeView === 'deleted' ? (
                            <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                              <span style={{ fontSize: 12, fontWeight: 600, color: 'var(--c-danger-fg)' }}>
                                {row.softDelete?.reason || 'Soft deleted'}
                              </span>
                              <span style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
                                {formatShortDate(row.softDelete?.deletedAt)} · {row.softDelete?.deletedByName ?? 'Admin'}
                              </span>
                            </div>
                          ) : (
                            <span
                              style={{
                                display: 'inline-block',
                                padding: '3px 8px',
                                borderRadius: 'var(--r-pill)',
                                background: sStyle.bg,
                                color: sStyle.fg,
                                fontSize: 11,
                                fontWeight: 700,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {row.statusLabel}
                            </span>
                          )}
                        </td>
                        {data?.canViewFinancial && (
                          <td
                            style={{
                              padding: '10px 12px',
                              textAlign: 'right',
                              fontVariantNumeric: 'tabular-nums',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {formatMoney(row.cost, row.currency)}
                          </td>
                        )}
                        <td
                          style={{ padding: '10px 12px', textAlign: 'right', whiteSpace: 'nowrap' }}
                          onClick={(e) => e.stopPropagation()}
                        >
                          <div style={{ display: 'inline-flex', gap: 6 }}>
                            {activeView === 'deleted' ? (
                              canUpdate && (
                                <button
                                  type="button"
                                  disabled={mutating}
                                  onClick={() => void handleRecoverSingle(row)}
                                  style={{
                                    height: 28,
                                    padding: '0 10px',
                                    borderRadius: 'var(--r-sm)',
                                    border: '1px solid #16A34A',
                                    background: '#E7F6EC',
                                    color: '#126B34',
                                    fontSize: 12,
                                    fontWeight: 700,
                                    cursor: 'pointer',
                                  }}
                                >
                                  Recover
                                </button>
                              )
                            ) : (
                              <>
                                {canUpdate && (
                                  <Link
                                    to={`/assets/${row.id}/edit`}
                                    style={{
                                      height: 28,
                                      padding: '0 10px',
                                      borderRadius: 'var(--r-sm)',
                                      border: '1px solid var(--c-border-input)',
                                      background: 'var(--c-card)',
                                      color: 'var(--c-text)',
                                      fontSize: 12,
                                      fontWeight: 600,
                                      display: 'inline-flex',
                                      alignItems: 'center',
                                      textDecoration: 'none',
                                    }}
                                  >
                                    Edit
                                  </Link>
                                )}
                                {canUpdate && (
                                  <button
                                    type="button"
                                    aria-label={`Delete ${row.assetCode}`}
                                    onClick={() => {
                                      setDeleteReason('');
                                      setDeleteTarget({ mode: 'single', item: row });
                                    }}
                                    style={{
                                      height: 28,
                                      padding: '0 10px',
                                      borderRadius: 'var(--r-sm)',
                                      border: '1px solid #F4C7C7',
                                      background: '#FDEEEE',
                                      color: '#A61B1B',
                                      fontSize: 12,
                                      fontWeight: 600,
                                      cursor: 'pointer',
                                    }}
                                  >
                                    Delete
                                  </button>
                                )}
                              </>
                            )}
                          </div>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>

            {/* Pagination footer */}
            <div
              style={{
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                padding: '12px 16px',
                borderTop: '1px solid var(--c-border)',
                fontSize: 13,
                color: 'var(--c-text-muted)',
              }}
            >
              <span>
                Showing{' '}
                <strong>
                  {((data?.page ?? 1) - 1) * (data?.pageSize ?? 25) + 1}–
                  {Math.min((data?.page ?? 1) * (data?.pageSize ?? 25), data?.total ?? 0)}
                </strong>{' '}
                of <strong>{(data?.total ?? 0).toLocaleString('en-US')}</strong> assets
              </span>
              <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                <select
                  aria-label="Rows per page"
                  value={pageSize}
                  onChange={(e) => {
                    setPageSize(Number(e.target.value));
                    setPage(1);
                  }}
                  style={{
                    height: 32,
                    padding: '0 8px',
                    borderRadius: 'var(--r-sm)',
                    border: '1px solid var(--c-border-input)',
                    background: 'var(--c-card)',
                    fontSize: 12,
                  }}
                >
                  <option value={25}>25 / page</option>
                  <option value={50}>50 / page</option>
                  <option value={100}>100 / page</option>
                </select>
                <Button
                  variant="secondary"
                  disabled={page <= 1}
                  onClick={() => setPage((p) => Math.max(1, p - 1))}
                >
                  Previous
                </Button>
                <span>
                  Page {data?.page ?? 1} / {(data?.totalPages ?? 1).toLocaleString('en-US')}
                </span>
                <Button
                  variant="secondary"
                  disabled={page >= (data?.totalPages ?? 1)}
                  onClick={() => setPage((p) => p + 1)}
                >
                  Next
                </Button>
              </div>
            </div>
          </div>

          {/* Focused Asset Side Preview — aligned vertically adjacent to the selected row */}
          {focusedAsset && (
            <div
              ref={previewRailRef}
              style={{
                flex: '0 0 300px',
                position: 'relative',
              }}
            >
              <aside
                ref={previewCardRef}
                aria-label="Selected asset preview"
                data-testid="asset-adjacent-preview"
                style={{
                  transform: `translateY(${previewOffsetY}px)`,
                  transition: 'transform 160ms ease',
                  background: 'var(--c-card)',
                  border: '1px solid var(--c-border)',
                  borderLeft: '3px solid var(--c-primary)',
                  borderRadius: 'var(--r-card)',
                  padding: 16,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 12,
                  boxShadow: '0 4px 14px rgba(11, 27, 63, 0.06)',
                }}
              >
              <div>
                <div style={{ fontSize: 12, fontWeight: 700, color: 'var(--c-primary)' }}>
                  {focusedAsset.assetCode}
                </div>
                <h2 style={{ margin: '4px 0 0', fontFamily: 'var(--font-heading)', fontSize: 16 }}>
                  {focusedAsset.name}
                </h2>
              </div>

              <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '1fr', gap: 8, fontSize: 12 }}>
                <div>
                  <dt style={{ color: 'var(--c-text-faint)' }}>Location</dt>
                  <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                    {focusedAsset.branch.name} › {focusedAsset.location.name}
                  </dd>
                </div>
                <div>
                  <dt style={{ color: 'var(--c-text-faint)' }}>Category</dt>
                  <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                    {focusedAsset.category.name}
                    {focusedAsset.category.subCategory ? ` › ${focusedAsset.category.subCategory}` : ''}
                  </dd>
                </div>
                <div>
                  <dt style={{ color: 'var(--c-text-faint)' }}>RFID EPC (handheld-bound)</dt>
                  <dd style={{ margin: '2px 0 0', fontFamily: 'monospace', fontSize: 11 }}>
                    {focusedAsset.currentEpc ?? 'Not bound yet (assign on Chainway handheld)'}
                  </dd>
                </div>
                {data?.canViewFinancial && (
                  <div>
                    <dt style={{ color: 'var(--c-text-faint)' }}>Cost / Book value</dt>
                    <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                      {formatMoney(focusedAsset.cost, focusedAsset.currency)} /{' '}
                      {formatMoney(focusedAsset.bookValue, focusedAsset.currency)}
                    </dd>
                  </div>
                )}
              </dl>

              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 6 }}>
                <Button to={`/assets/${focusedAsset.id}`} variant="primary">
                  Open full record
                </Button>
                {focusedAsset.isActive ? (
                  canUpdate && (
                    <Button to={`/assets/${focusedAsset.id}/edit`} variant="secondary">
                      Edit asset
                    </Button>
                  )
                ) : (
                  canUpdate && (
                    <Button
                      variant="primary"
                      disabled={mutating}
                      onClick={() => void handleRecoverSingle(focusedAsset)}
                    >
                      Recover asset
                    </Button>
                  )
                )}
              </div>
              </aside>
            </div>
          )}
        </div>
      )}

      {/* Soft Delete Confirmation Modal */}
      <ModalWindow
        open={deleteTarget !== null}
        onClose={() => {
          if (!mutating) setDeleteTarget(null);
        }}
        module="assets"
        destructive
        title={
          deleteTarget?.mode === 'single'
            ? `Soft delete ${deleteTarget.item.assetCode}?`
            : `Soft delete ${deleteTarget?.count ?? 0} selected asset(s)?`
        }
        subtitle="Soft-deleted assets are removed from active counts and can be recovered anytime from the Deleted tab."
        width={480}
        footer={
          <>
            <Button variant="secondary" disabled={mutating} onClick={() => setDeleteTarget(null)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={mutating || deleteReason.trim() === ''}
              onClick={() => void confirmSoftDelete()}
            >
              {mutating ? 'Deleting…' : 'Confirm soft delete'}
            </Button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Reason for deleting (logged in activity history)
            <input
              type="text"
              value={deleteReason}
              onChange={(e) => setDeleteReason(e.target.value)}
              placeholder="e.g. Duplicate entry, damaged beyond repair, entered in error"
              style={{
                height: 40,
                padding: '0 12px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                fontSize: 14,
              }}
            />
          </label>
        </div>
      </ModalWindow>

      {/* Export Asset Register Modal */}
      <ModalWindow
        open={exportOpen}
        onClose={() => {
          if (!exporting) setExportOpen(false);
        }}
        module="assets"
        title="Export Asset Register"
        subtitle="Downloads matching live PostgreSQL assets with formula-injection protection"
        width={480}
        footer={
          <>
            <Button variant="secondary" disabled={exporting} onClick={() => setExportOpen(false)}>
              Cancel
            </Button>
            <Button variant="primary" disabled={exporting} onClick={() => void handleExportSubmit()}>
              {exporting ? 'Exporting…' : `Download ${exportFormat.toUpperCase()}`}
            </Button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <legend style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>File format</legend>
            <label
              style={{
                display: 'flex',
                gap: 10,
                padding: 10,
                borderRadius: 'var(--r-md)',
                border: exportFormat === 'csv' ? '2px solid var(--c-primary)' : '1px solid var(--c-border-input)',
                background: exportFormat === 'csv' ? 'var(--c-primary-tint)' : 'var(--c-card)',
                cursor: 'pointer',
              }}
            >
              <input
                type="radio"
                name="asset-export-fmt"
                checked={exportFormat === 'csv'}
                onChange={() => setExportFormat('csv')}
              />
              <span>
                <strong style={{ display: 'block', fontSize: 13 }}>CSV / Excel (.csv)</strong>
                <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                  Up to 50,000 matching rows, UTF-8 BOM, formula-injection guarded
                </span>
              </span>
            </label>
            <label
              style={{
                display: 'flex',
                gap: 10,
                padding: 10,
                borderRadius: 'var(--r-md)',
                border: exportFormat === 'pdf' ? '2px solid var(--c-primary)' : '1px solid var(--c-border-input)',
                background: exportFormat === 'pdf' ? 'var(--c-primary-tint)' : 'var(--c-card)',
                cursor: 'pointer',
              }}
            >
              <input
                type="radio"
                name="asset-export-fmt"
                checked={exportFormat === 'pdf'}
                onChange={() => setExportFormat('pdf')}
              />
              <span>
                <strong style={{ display: 'block', fontSize: 13 }}>Formatted Register PDF (.pdf)</strong>
                <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                  A4 Landscape formatted table (up to 500 matching rows)
                </span>
              </span>
            </label>
          </fieldset>

          {selectedIds.size > 0 && (
            <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}>
              <input
                type="checkbox"
                checked={exportSelectedOnly}
                onChange={(e) => setExportSelectedOnly(e.target.checked)}
              />
              Export only the {selectedIds.size} selected row(s)
            </label>
          )}
        </div>
      </ModalWindow>
    </AppShell>
  );
}
