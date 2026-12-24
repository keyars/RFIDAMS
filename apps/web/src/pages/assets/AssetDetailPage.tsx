import { useCallback, useEffect, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { getIndustryTerminology } from '../../config/industryPresets';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { Button } from '../../components/primitives/Button';
import { Tabs } from '../../components/navigation/Tabs';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import {
  formatDateTime,
  formatMoney,
  formatShortDate,
  statusBadgeStyle,
  tagBadgeStyle,
  timelineBadgeStyle,
  type AssetDetailResponse,
  type AssetTimelineEvent,
} from './assetsApi';
import { AssetLabelCard } from './AssetLabelCard';
import { AssetMaintenanceTab } from './AssetMaintenanceTab';
import { AssetCustodyTab } from './AssetCustodyTab';
import { AssetComplianceTab, downloadHistoryCardPdf } from './AssetComplianceTab';
import { MoreMenu } from './MoreMenu';
import { AddCopiesModal } from './AddCopiesModal';
import { NewDisposalModal } from '../operations/NewDisposalModal';
import { api, type OpsOptions } from '../operations/operationsApi';
import { ServiceModal } from '../operations/ServiceModal';

function AssetTimelineList({ events }: { events: AssetTimelineEvent[] }) {
  if (events.length === 0) {
    return (
      <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
        No timeline history entries yet.
      </p>
    );
  }

  return (
    <ol
      style={{
        listStyle: 'none',
        margin: 0,
        padding: 0,
        display: 'flex',
        flexDirection: 'column',
        gap: 14,
      }}
    >
      {events.map((ev, idx) => {
        const st = timelineBadgeStyle(ev.category);
        const isLast = idx === events.length - 1;
        return (
          <li
            key={ev.id}
            style={{
              display: 'flex',
              gap: 12,
              position: 'relative',
            }}
          >
            {/* Vertical timeline dot + connector */}
            <div style={{ display: 'flex', flexDirection: 'column', alignItems: 'center', width: 16, flex: 'none' }}>
              <span
                style={{
                  width: 10,
                  height: 10,
                  borderRadius: '50%',
                  background: st.dot,
                  marginTop: 5,
                  flex: 'none',
                }}
              />
              {!isLast && (
                <span
                  style={{
                    width: 2,
                    flex: 1,
                    background: 'var(--c-row-divider)',
                    marginTop: 4,
                  }}
                />
              )}
            </div>

            {/* Event content card */}
            <div
              style={{
                flex: 1,
                minWidth: 0,
                paddingBottom: isLast ? 0 : 12,
                borderBottom: isLast ? 'none' : '1px solid var(--c-row-divider)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', flexWrap: 'wrap', alignItems: 'center', gap: 8 }}>
                  <span
                    style={{
                      padding: '2px 8px',
                      borderRadius: 'var(--r-pill)',
                      background: st.bg,
                      color: st.fg,
                      fontSize: 11,
                      fontWeight: 700,
                      whiteSpace: 'nowrap',
                    }}
                  >
                    {ev.badge}
                  </span>
                  <span style={{ fontSize: 13, fontWeight: 600, color: 'var(--c-text)' }}>
                    {ev.summary}
                  </span>
                </div>
                <span style={{ fontSize: 12, color: 'var(--c-text-faint)', whiteSpace: 'nowrap' }}>
                  {formatDateTime(ev.occurredAt)} · {ev.actor}
                  {ev.source ? ` · ${ev.source}` : ''}
                </span>
              </div>

              {/* Exact Field-by-Field Diffs for Edited / Updated events */}
              {ev.changes && ev.changes.length > 0 && (
                <div
                  style={{
                    marginTop: 2,
                    padding: '10px 12px',
                    borderRadius: 'var(--r-md)',
                    background: 'var(--c-subtle)',
                    border: '1px solid var(--c-row-divider)',
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 6,
                    fontSize: 12,
                  }}
                >
                  {ev.changes.map((ch) => (
                    <div
                      key={`${ev.id}-${ch.field}`}
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 6,
                      }}
                    >
                      <span style={{ fontWeight: 700, color: 'var(--c-text-muted)', minWidth: 110 }}>
                        {ch.label}:
                      </span>
                      <span
                        style={{
                          padding: '1px 6px',
                          borderRadius: 4,
                          background: '#FDECEC',
                          color: '#A61B1B',
                          textDecoration: 'line-through',
                        }}
                      >
                        {ch.from ?? '(empty)'}
                      </span>
                      <span aria-hidden="true" style={{ color: 'var(--c-text-faint)' }}>
                        →
                      </span>
                      <span
                        style={{
                          padding: '1px 6px',
                          borderRadius: 4,
                          background: '#E7F6EC',
                          color: '#126B34',
                          fontWeight: 700,
                        }}
                      >
                        {ch.to ?? '(empty)'}
                      </span>
                    </div>
                  ))}
                </div>
              )}

              {/* Structured metadata details (EPC, Audit session, Location, Reason, etc.) */}
              {ev.details && ev.details.length > 0 && (
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, marginTop: 2 }}>
                  {ev.details.map((item, i) => (
                    <span
                      key={`${ev.id}-d-${i}`}
                      style={{
                        padding: '2px 8px',
                        borderRadius: 'var(--r-sm)',
                        background: 'var(--c-subtle)',
                        border: '1px solid var(--c-row-divider)',
                        fontSize: 11,
                        color: 'var(--c-text-muted)',
                      }}
                    >
                      <strong style={{ color: 'var(--c-text)' }}>{item.label}:</strong> {item.value}
                    </span>
                  ))}
                </div>
              )}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

type DetailTab = 'overview' | 'financial' | 'tags' | 'custody' | 'compliance' | 'timeline' | 'maintenance';

export function AssetDetailPage() {
  const { id, tab } = useParams<{ id: string; tab?: string }>();
  const navigate = useNavigate();
  const { hasPermission, user } = useAuth();
  const term = getIndustryTerminology(user?.industryType, user?.industryConfig);

  const canCreate = hasPermission('asset.create');
  const canUpdate = hasPermission('asset.update');
  const canPrintTags = hasPermission('tag.print');
  const canReadOps = hasPermission('operation.read');
  const requestedTab: DetailTab =
    tab === 'financial' || tab === 'tags' || tab === 'custody' || tab === 'compliance' || tab === 'timeline' || tab === 'maintenance' ? tab : 'overview';

  const [asset, setAsset] = useState<AssetDetailResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const loadSeqRef = useRef(0);

  const activeTab: DetailTab =
    (requestedTab === 'financial' && asset && !asset.canViewFinancial) ||
    (requestedTab === 'maintenance' && !canReadOps)
      ? 'overview'
      : requestedTab;

  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState('');
  const [duplicateOpen, setDuplicateOpen] = useState(false);
  const [mutating, setMutating] = useState(false);

  // Operations started from this record
  const [service, setService] = useState<'overview' | 'record' | null>(null);
  const [disposalOptions, setDisposalOptions] = useState<OpsOptions | null>(null);
  const [serviceTick, setServiceTick] = useState(0);
  const openDisposal = () => {
    api<OpsOptions>('/api/operations/options').then(setDisposalOptions).catch((e: Error) => setError(e.message));
  };
  const operationDone = (message: string) => {
    setToast(message);
    setServiceTick((n) => n + 1);
    void loadAsset();
  };

  const loadAsset = useCallback(async (signal?: AbortSignal) => {
    if (!id) return;
    const seq = ++loadSeqRef.current;
    setLoading(true);
    setError(null);
    try {
      const res = await apiFetch(`/api/assets/${encodeURIComponent(id)}`, { signal });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Asset not found.');
      }
      const json = (await res.json()) as AssetDetailResponse;
      if (seq === loadSeqRef.current) {
        setAsset(json);
      }
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      if ((err as DOMException)?.name === 'AbortError') return;
      if (seq === loadSeqRef.current) {
        setError((err as Error).message);
      }
    } finally {
      if (seq === loadSeqRef.current) {
        setLoading(false);
      }
    }
  }, [id]);

  useEffect(() => {
    const controller = new AbortController();
    void loadAsset(controller.signal);
    return () => controller.abort();
  }, [loadAsset]);

  async function handleSoftDelete() {
    if (!asset || mutating || !deleteReason.trim()) return;
    setMutating(true);
    try {
      const res = await apiFetch(`/api/assets/${asset.id}/soft-delete`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: deleteReason.trim() }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to soft delete asset.');
      }
      setDeleteOpen(false);
      setDeleteReason('');
      setToast(`${asset.assetCode} was soft deleted. You can recover it below or from Assets › Deleted.`);
      await loadAsset();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleRecover() {
    if (!asset || mutating) return;
    setMutating(true);
    try {
      const res = await apiFetch(`/api/assets/${asset.id}/recover`, { method: 'POST' });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to recover asset.');
      }
      setToast(`${asset.assetCode} has been recovered to the active register.`);
      await loadAsset();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  const tStyle = asset ? tagBadgeStyle(asset.tagState) : { bg: '#EEF1F6', fg: '#4A5A78' };
  const sStyle = asset ? statusBadgeStyle(asset.status) : { bg: '#EEF1F6', fg: '#4A5A78' };

  return (
    <AppShell activeModule="assets">
      <PageHeader
        module="assets"
        breadcrumbs={[
          { label: 'Assets', to: '/assets' },
          { label: asset?.assetCode ?? id ?? 'Detail' },
        ]}
        title={asset ? `${asset.assetCode} · ${asset.name}` : 'Asset detail'}
        hideSampleLabel
        actions={
          asset ? (
            <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
              <Button to={`/assets/${asset.id}/tags`} variant="secondary">
                Tag &amp; print label
              </Button>
              <Button
                variant="secondary"
                onClick={() => {
                  downloadHistoryCardPdf(asset.id, asset.assetCode).catch((err: Error) => setError(err.message));
                }}
              >
                History Card PDF
              </Button>
              {canCreate && asset.isActive && (
                <Button variant="secondary" onClick={() => setDuplicateOpen(true)}>
                  + Add copies
                </Button>
              )}
              {asset.isActive && (
                <MoreMenu
                  items={[
                    ...(hasPermission('maintenance.manage') && asset.status !== 'disposed' ? [{ label: 'Record service', onSelect: () => setService('record') }] : []),
                    ...(hasPermission('disposal.request') && !['disposed', 'missing'].includes(asset.status) ? [{ label: 'Request disposal', danger: true, onSelect: openDisposal }] : []),
                  ]}
                />
              )}
              {canUpdate && asset.isActive && (
                <>
                  <Button to={`/assets/${asset.id}/edit`} variant="primary">
                    Edit asset
                  </Button>
                  <Button
                    variant="destructive"
                    onClick={() => {
                      setDeleteReason('');
                      setDeleteOpen(true);
                    }}
                  >
                    Soft delete
                  </Button>
                </>
              )}
              {canUpdate && !asset.isActive && asset.status !== 'reverted' && (
                <Button variant="primary" disabled={mutating} onClick={() => void handleRecover()}>
                  {mutating ? 'Recovering…' : 'Recover asset'}
                </Button>
              )}
            </div>
          ) : undefined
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

      {error && <ErrorBanner message={error} onRetry={() => void loadAsset()} />}

      {loading && !asset ? (
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <CardSkeleton lines={4} />
          <CardSkeleton lines={6} />
        </div>
      ) : asset ? (
        <>
          {!asset.isActive && (
            <div
              role="alert"
              style={{
                padding: '12px 16px',
                borderRadius: 'var(--r-card)',
                background: '#FDEEEE',
                border: '1px solid #F4C7C7',
                color: '#A61B1B',
                display: 'flex',
                flexWrap: 'wrap',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                fontSize: 13,
              }}
            >
              <div>
                <strong>Soft deleted</strong>
                {asset.softDelete?.deletedAt ? ` on ${formatShortDate(asset.softDelete.deletedAt)}` : ''}
                {asset.softDelete?.deletedByName ? ` by ${asset.softDelete.deletedByName}` : ''}
                {asset.softDelete?.reason ? ` — Reason: "${asset.softDelete.reason}"` : ''}
              </div>
              {canUpdate && asset.status !== 'reverted' && (
                <Button variant="primary" disabled={mutating} onClick={() => void handleRecover()}>
                  Recover asset
                </Button>
              )}
            </div>
          )}

          {/* Status chips row */}
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
            <span
              style={{
                padding: '4px 10px',
                borderRadius: 'var(--r-pill)',
                background: sStyle.bg,
                color: sStyle.fg,
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              {asset.statusLabel}
            </span>
            <span
              style={{
                padding: '4px 10px',
                borderRadius: 'var(--r-pill)',
                background: tStyle.bg,
                color: tStyle.fg,
                fontSize: 12,
                fontWeight: 700,
              }}
            >
              {asset.tagStateLabel}
            </span>
            <span style={{ fontSize: 13, color: 'var(--c-text-muted)' }}>
              {asset.branchName} › {asset.locationName} ({asset.locationCode})
            </span>
          </div>

          <Tabs
            module="assets"
            ariaLabel="Asset sections"
            activeId={activeTab}
            onChange={(next) => navigate(`/assets/${asset.id}/${next}`)}
            tabs={[
              { id: 'overview', label: 'Overview' },
              ...(asset.canViewFinancial ? [{ id: 'financial', label: 'Financial' }] : []),
              { id: 'tags', label: 'RFID Tag', count: String(asset.tags.length) },
              ...(hasPermission('operation.read') ? [{ id: 'custody', label: 'Custody & Usage' }] : []),
              { id: 'compliance', label: term.complianceTabLabel },
              { id: 'timeline', label: 'Timeline', count: String(asset.timeline.length) },
              ...(hasPermission('operation.read') ? [{ id: 'maintenance', label: 'Maintenance' }] : []),
            ]}
          />

          {activeTab === 'overview' && (
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(320px, 1fr))', gap: 16 }}>
              <section
                style={{
                  background: 'var(--c-card)',
                  border: '1px solid var(--c-border)',
                  borderRadius: 'var(--r-card)',
                  padding: 18,
                }}
              >
                <h2 style={{ margin: '0 0 12px', fontFamily: 'var(--font-heading)', fontSize: 15 }}>
                  Identification
                </h2>
                <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '140px 1fr', rowGap: 10, fontSize: 13 }}>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Asset code</dt>
                  <dd style={{ margin: 0, fontWeight: 700 }}>{asset.assetCode}</dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Category</dt>
                  <dd style={{ margin: 0 }}>
                    {asset.categoryName}
                    {asset.subCategoryName ? ` › ${asset.subCategoryName}` : ''}
                  </dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Manufacturer</dt>
                  <dd style={{ margin: 0 }}>{asset.manufacturerName ?? '—'}</dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Model</dt>
                  <dd style={{ margin: 0 }}>{asset.modelName ?? '—'}</dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Serial number</dt>
                  <dd style={{ margin: 0 }}>{asset.serialNumber ?? '—'}</dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Barcode / QR</dt>
                  <dd style={{ margin: 0, fontFamily: 'monospace' }}>{asset.barcodeValue}</dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Condition</dt>
                  <dd style={{ margin: 0 }}>{asset.condition ?? '—'}</dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Description</dt>
                  <dd style={{ margin: 0 }}>{asset.description ?? '—'}</dd>
                </dl>
              </section>

              <section
                style={{
                  background: 'var(--c-card)',
                  border: '1px solid var(--c-border)',
                  borderRadius: 'var(--r-card)',
                  padding: 18,
                }}
              >
                <h2 style={{ margin: '0 0 12px', fontFamily: 'var(--font-heading)', fontSize: 15 }}>
                  Location, Custody &amp; Warranty
                </h2>
                <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '140px 1fr', rowGap: 10, fontSize: 13 }}>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Branch</dt>
                  <dd style={{ margin: 0, fontWeight: 600 }}>{asset.branchName} ({asset.branchCode})</dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Location</dt>
                  <dd style={{ margin: 0 }}>{asset.locationName} ({asset.locationCode})</dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Custodian</dt>
                  <dd style={{ margin: 0 }}>
                    {asset.custodianName
                      ? `${asset.custodianName}${asset.custodianCode ? ` (${asset.custodianCode})` : ''}`
                      : 'Unassigned'}
                  </dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Last audited</dt>
                  <dd style={{ margin: 0 }}>{formatShortDate(asset.lastAuditedAt)}</dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Vendor</dt>
                  <dd style={{ margin: 0 }}>{asset.vendorName ?? '—'}</dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>PO / Invoice</dt>
                  <dd style={{ margin: 0 }}>
                    {asset.poNumber || asset.invoiceNumber
                      ? `${asset.poNumber ?? '—'} / ${asset.invoiceNumber ?? '—'}`
                      : '—'}
                  </dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>Warranty</dt>
                  <dd style={{ margin: 0 }}>
                    {asset.warrantyStart || asset.warrantyEnd
                      ? `${formatShortDate(asset.warrantyStart)} → ${formatShortDate(asset.warrantyEnd)}`
                      : 'Not set'}
                  </dd>
                  <dt style={{ color: 'var(--c-text-muted)' }}>AMC end</dt>
                  <dd style={{ margin: 0 }}>{formatShortDate(asset.amcEnd)}</dd>
                </dl>
              </section>

              <section
                style={{
                  gridColumn: '1 / -1',
                  background: 'var(--c-card)',
                  border: '1px solid var(--c-border)',
                  borderRadius: 'var(--r-card)',
                  padding: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 14,
                }}
              >
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10 }}>
                  <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 15 }}>
                    Asset Timeline ({asset.timeline.length})
                  </h2>
                  <button
                    type="button"
                    onClick={() => navigate(`/assets/${asset.id}/timeline`)}
                    style={{
                      border: 0,
                      background: 'transparent',
                      color: 'var(--c-primary)',
                      fontSize: 13,
                      fontWeight: 600,
                      cursor: 'pointer',
                      padding: 0,
                    }}
                  >
                    View full timeline →
                  </button>
                </div>
                <AssetTimelineList events={asset.timeline.slice(0, 6)} />
              </section>
            </div>
          )}

          {activeTab === 'financial' && asset.canViewFinancial && (
            <section
              style={{
                background: 'var(--c-card)',
                border: '1px solid var(--c-border)',
                borderRadius: 'var(--r-card)',
                padding: 18,
              }}
            >
              <h2 style={{ margin: '0 0 14px', fontFamily: 'var(--font-heading)', fontSize: 16 }}>
                Financial Valuation &amp; Accounting
              </h2>
              <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '180px 1fr', rowGap: 10, fontSize: 13 }}>
                <dt style={{ color: 'var(--c-text-muted)' }}>Purchase cost</dt>
                <dd style={{ margin: 0, fontWeight: 700 }}>{formatMoney(asset.cost, asset.currency)}</dd>
                <dt style={{ color: 'var(--c-text-muted)' }}>Current book value</dt>
                <dd style={{ margin: 0, fontWeight: 700 }}>{formatMoney(asset.bookValue, asset.currency)}</dd>
                <dt style={{ color: 'var(--c-text-muted)' }}>Salvage value</dt>
                <dd style={{ margin: 0 }}>{formatMoney(asset.salvageValue, asset.currency)}</dd>
                <dt style={{ color: 'var(--c-text-muted)' }}>GL account</dt>
                <dd style={{ margin: 0 }}>
                  {asset.glCode ? `${asset.glCode}${asset.glName ? ` · ${asset.glName}` : ''}` : '—'}
                </dd>
                <dt style={{ color: 'var(--c-text-muted)' }}>Cost centre</dt>
                <dd style={{ margin: 0 }}>
                  {asset.costCentreCode ? `${asset.costCentreCode}${asset.costCentreName ? ` · ${asset.costCentreName}` : ''}` : '—'}
                </dd>
                <dt style={{ color: 'var(--c-text-muted)' }}>Depreciation method</dt>
                <dd style={{ margin: 0 }}>{asset.depreciationMethod ?? 'straight_line'}</dd>
                <dt style={{ color: 'var(--c-text-muted)' }}>Useful life</dt>
                <dd style={{ margin: 0 }}>
                  {asset.usefulLifeMonths ? `${asset.usefulLifeMonths} months` : '—'}
                </dd>
                <dt style={{ color: 'var(--c-text-muted)' }}>Purchase / In-service</dt>
                <dd style={{ margin: 0 }}>
                  {formatShortDate(asset.purchaseDate)} / {formatShortDate(asset.inServiceDate)}
                </dd>
              </dl>
            </section>
          )}

          {activeTab === 'tags' && (
            <section
              style={{
                background: 'var(--c-card)',
                border: '1px solid var(--c-border)',
                borderRadius: 'var(--r-card)',
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', flexWrap: 'wrap', gap: 8 }}>
                <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
                  RFID Tags (Handheld-Bound Only)
                </h2>
                {canPrintTags && (
                  <Link to={`/tags/print?asset=${encodeURIComponent(asset.assetCode)}`} style={{ fontSize: 13, fontWeight: 600 }}>
                    Make labels in bulk →
                  </Link>
                )}
              </div>
              <AssetLabelCard assetId={asset.id} assetCode={asset.assetCode} />
              <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
                RFID tag binding, verification, and replacement happen exclusively on enrolled Chainway handhelds.
              </p>
              {asset.tags.length === 0 ? (
                <div style={{ padding: 16, borderRadius: 'var(--r-md)', background: 'var(--c-subtle)', fontSize: 13 }}>
                  No RFID tag bound yet. Queue this asset for ZPL label printing and scan-to-bind on a Chainway handheld.
                </div>
              ) : (
                <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 13 }}>
                  <thead>
                    <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                      <th style={{ padding: '8px 10px' }}>EPC</th>
                      <th style={{ padding: '8px 10px' }}>State</th>
                      <th style={{ padding: '8px 10px' }}>Method</th>
                      <th style={{ padding: '8px 10px' }}>Handheld</th>
                      <th style={{ padding: '8px 10px' }}>Bound at</th>
                    </tr>
                  </thead>
                  <tbody>
                    {asset.tags.map((t) => (
                      <tr key={t.id} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                        <td style={{ padding: '8px 10px', fontFamily: 'monospace', fontSize: 12 }}>{t.epc}</td>
                        <td style={{ padding: '8px 10px', fontWeight: 600 }}>{t.state}</td>
                        <td style={{ padding: '8px 10px' }}>{t.method}</td>
                        <td style={{ padding: '8px 10px' }}>{t.deviceName ?? 'Chainway handheld'}</td>
                        <td style={{ padding: '8px 10px' }}>{formatShortDate(t.boundAt)}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              )}
            </section>
          )}

          {activeTab === 'custody' && canReadOps && (
            <AssetCustodyTab
              key={asset.id}
              assetId={asset.id}
              assetCode={asset.assetCode}
              assetName={asset.name}
              canManage={hasPermission('checkout.manage')}
              onChanged={() => setServiceTick((t) => t + 1)}
            />
          )}

          {activeTab === 'compliance' && (
            <AssetComplianceTab
              key={asset.id}
              assetId={asset.id}
              assetCode={asset.assetCode}
              canManage={hasPermission('asset.update') || hasPermission('maintenance.manage')}
              onChanged={() => void loadAsset()}
            />
          )}

          {activeTab === 'maintenance' && canReadOps && <AssetMaintenanceTab key={asset.id} asset={asset} tick={serviceTick} onOpen={setService} />}

          {activeTab === 'timeline' && (
            <section
              style={{
                background: 'var(--c-card)',
                border: '1px solid var(--c-border)',
                borderRadius: 'var(--r-card)',
                padding: 18,
                display: 'flex',
                flexDirection: 'column',
                gap: 14,
              }}
            >
              <h2 style={{ margin: 0, fontFamily: 'var(--font-heading)', fontSize: 16 }}>
                Activity &amp; History ({asset.timeline.length})
              </h2>
              <AssetTimelineList events={asset.timeline} />
            </section>
          )}
        </>
      ) : null}

      {asset && service && (
        <ServiceModal assetId={asset.id} startWith={service} onClose={() => setService(null)} onChanged={operationDone} />
      )}
      {asset && disposalOptions && (
        <NewDisposalModal
          options={disposalOptions}
          asset={{ id: asset.id, code: asset.assetCode, name: asset.name }}
          onClose={() => setDisposalOptions(null)}
          onDone={(message) => {
            setDisposalOptions(null);
            operationDone(message);
          }}
        />
      )}

      <ModalWindow
        open={deleteOpen}
        onClose={() => {
          if (!mutating) setDeleteOpen(false);
        }}
        module="assets"
        destructive
        title={`Soft delete ${asset?.assetCode ?? 'asset'}?`}
        subtitle="You can recover soft-deleted assets anytime from the Assets › Deleted tab."
        width={460}
        footer={
          <>
            <Button variant="secondary" disabled={mutating} onClick={() => setDeleteOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="destructive"
              disabled={mutating || deleteReason.trim() === ''}
              onClick={() => void handleSoftDelete()}
            >
              {mutating ? 'Deleting…' : 'Confirm soft delete'}
            </Button>
          </>
        }
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
          Reason for deleting
          <input
            type="text"
            value={deleteReason}
            onChange={(e) => setDeleteReason(e.target.value)}
            placeholder="e.g. Entered in error, duplicate record"
            style={{
              height: 40,
              padding: '0 12px',
              border: '1px solid var(--c-border-input)',
              borderRadius: 'var(--r-md)',
              fontSize: 14,
            }}
          />
        </label>
      </ModalWindow>

      <AddCopiesModal
        open={duplicateOpen}
        source={
          asset
            ? {
                id: asset.id,
                assetCode: asset.assetCode,
                name: asset.name,
                locationName: asset.locationName,
                categoryName: asset.categoryName,
              }
            : null
        }
        onClose={() => setDuplicateOpen(false)}
        onSuccess={(res) => {
          const codes = res.created.slice(0, 5).map((r) => r.assetCode).join(', ');
          const extra = res.created.length > 5 ? ` +${res.created.length - 5} more` : '';
          setToast(
            `Added ${res.count} cop${res.count === 1 ? 'y' : 'ies'} of ${res.sourceName}: ${codes}${extra}`,
          );
        }}
      />
    </AppShell>
  );
}
