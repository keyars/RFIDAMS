import { useMemo, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import {
  ASSET_ROWS,
  ASSET_SAVED_VIEWS,
  ASSET_STATUS_STYLE,
  ASSET_TAG_STYLE,
  type AssetRow,
} from '../../mocks/assets';
import { useBranch } from '../../context/BranchContext';
import { useJobs } from '../../context/JobsContext';
import { useActivity } from '../../context/ActivityContext';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { Button, LinkButton } from '../../components/primitives/Button';
import { Tabs } from '../../components/navigation/Tabs';
import { EmptyState } from '../../components/feedback/EmptyState';

type PanelTab = 'details' | 'tags' | 'timeline' | 'documents';

export function AssetsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { selectedBranch } = useBranch();
  const { enqueueJob } = useJobs();
  const { recordActivity } = useActivity();

  const activeView = searchParams.get('view') || 'all';
  const panelTab = (searchParams.get('panel') as PanelTab) || 'details';
  const query = (searchParams.get('q') || '').trim().toLowerCase();

  const [selectedCodes, setSelectedCodes] = useState<Set<string>>(
    () =>
      new Set(ASSET_ROWS.filter((r) => r.defaultChecked).map((r) => r.code)),
  );
  const [allMatchingSelected, setAllMatchingSelected] = useState(false);
  const [focusedCode, setFocusedCode] = useState<string | null>('AST-000412');
  const [page, setPage] = useState(1);

  const filteredRows = useMemo(() => {
    return ASSET_ROWS.filter((row) => {
      if (activeView === 'untagged' && row.tag !== 'Not tagged') return false;
      if (activeView === 'missing' && row.status !== 'Missing') return false;
      if (activeView === 'checked-out' && row.status !== 'Checked out')
        return false;
      if (
        selectedBranch.id !== 'all' &&
        !row.location.toLowerCase().includes(selectedBranch.name.toLowerCase())
      ) {
        return false;
      }
      if (query) {
        const hay = `${row.code} ${row.name} ${row.serial} ${row.epc}`.toLowerCase();
        if (!hay.includes(query)) return false;
      }
      return true;
    });
  }, [activeView, selectedBranch, query]);

  const focusedAsset: AssetRow | undefined =
    filteredRows.find((r) => r.code === focusedCode) ??
    (focusedCode ? ASSET_ROWS.find((r) => r.code === focusedCode) : undefined);

  function setView(viewId: string) {
    const next = new URLSearchParams(searchParams);
    if (viewId === 'all') next.delete('view');
    else next.set('view', viewId);
    setSearchParams(next);
  }

  function setPanelTab(tab: PanelTab) {
    const next = new URLSearchParams(searchParams);
    if (tab === 'details') next.delete('panel');
    else next.set('panel', tab);
    setSearchParams(next);
  }

  function toggleRow(code: string) {
    setSelectedCodes((prev) => {
      const next = new Set(prev);
      if (next.has(code)) next.delete(code);
      else next.add(code);
      return next;
    });
    setAllMatchingSelected(false);
  }

  function toggleAll(checked: boolean) {
    setSelectedCodes(
      checked ? new Set(filteredRows.map((r) => r.code)) : new Set(),
    );
    setAllMatchingSelected(false);
  }

  function handleQueueForTagging() {
    const count = allMatchingSelected ? 412 : selectedCodes.size;
    enqueueJob({
      title: `Queue ${count} assets for handheld tagging`,
      kind: 'bulk',
      status: 'ready',
      progress: 100,
      detail: 'Sent to Chainway handheld tagging queue (tags bound on handheld only)',
    });
    recordActivity({
      who: 'Company Admin',
      module: 'assets',
      summary: `Queued ${count} assets for handheld tagging`,
      from: '127.0.0.1',
    });
  }

  function handleExport() {
    enqueueJob({
      title: 'Asset register export · 412 matching',
      kind: 'export',
      status: 'running',
      progress: 40,
      detail: 'Excel (.xlsx) · CSV/Excel formula guard enabled · expires in 5 min',
      format: 'Excel',
    });
  }

  const allChecked =
    filteredRows.length > 0 &&
    filteredRows.every((r) => selectedCodes.has(r.code));

  const filters = [
    { label: 'Location: Dubai HQ › Floor 3', applied: true },
    { label: 'Category: IT · Laptops', applied: true },
    { label: 'Status', applied: false },
    { label: 'Tag state', applied: false },
    { label: 'Custodian', applied: false },
    { label: 'Last audited', applied: false },
  ];

  return (
    <AppShell activeModule="assets">
      <PageHeader
        module="assets"
        breadcrumbs={[{ label: 'Register' }, { label: 'Assets' }]}
        title="Asset register"
        count="1,248,560"
        actions={
          <>
            <Button variant="secondary" onClick={handleExport}>
              Export
            </Button>
            <Button variant="secondary" to="/assets/import">
              Import assets
            </Button>
            <Button variant="primary" to="/assets/new">
              + Add asset
            </Button>
          </>
        }
      />

      <Tabs
        ariaLabel="Saved views"
        module="assets"
        activeId={activeView}
        onChange={setView}
        tabs={ASSET_SAVED_VIEWS.map((v) => ({
          id: v.id,
          label: v.name,
          count: v.count,
        }))}
        trailing={
          <LinkButton style={{ height: 40, padding: '0 12px' }}>
            + Save view
          </LinkButton>
        }
      />

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          alignItems: 'center',
          gap: 8,
        }}
      >
        {filters.map((f) => (
          <button
            key={f.label}
            type="button"
            style={{
              height: 36,
              padding: '0 14px',
              border: `1px solid ${f.applied ? '#9CCDEB' : 'var(--c-border-input)'}`,
              borderRadius: 'var(--r-md)',
              background: f.applied ? 'var(--m-assets-tint)' : 'var(--c-card)',
              font: '500 13px var(--font-body)',
              color: f.applied ? 'var(--m-assets-text)' : 'var(--c-text-2)',
            }}
          >
            {f.label} ▾
          </button>
        ))}
        <button
          type="button"
          style={{
            height: 36,
            padding: '0 12px',
            border: 0,
            background: 'transparent',
            font: '600 13px var(--font-body)',
            color: 'var(--c-primary)',
          }}
        >
          More filters
        </button>
        <span
          style={{
            marginLeft: 'auto',
            fontSize: 13,
            color: 'var(--c-text-muted)',
          }}
        >
          412 match · Laptops in Floor 3, Dubai HQ
        </span>
      </div>

      {selectedCodes.size > 0 && (
        <div
          role="region"
          aria-label="Bulk actions"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 10,
            padding: '10px 14px',
            borderRadius: 'var(--r-lg)',
            background: 'var(--c-navy)',
            color: 'var(--c-on-dark)',
          }}
        >
          <span style={{ fontSize: 14, fontWeight: 600 }}>
            {allMatchingSelected ? '412 selected' : `${selectedCodes.size} selected`}
          </span>
          <button
            type="button"
            onClick={() => setAllMatchingSelected((v) => !v)}
            style={{
              height: 32,
              padding: '0 10px',
              border: 0,
              background: 'transparent',
              font: '600 13px var(--font-body)',
              color: 'var(--c-sidebar-text)',
            }}
          >
            Select all 412 matching
          </button>
          <span style={{ flex: 1 }} />
          <Link
            to="/tags/print"
            style={{
              height: 32,
              padding: '0 12px',
              border: '1px solid rgba(255,255,255,0.25)',
              borderRadius: 'var(--r-sm)',
              background: 'var(--c-primary)',
              font: '600 13px var(--font-body)',
              color: '#FFFFFF',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            Download ZPL tags
          </Link>
          <button
            type="button"
            onClick={handleQueueForTagging}
            style={{
              height: 32,
              padding: '0 12px',
              border: '1px solid rgba(255,255,255,0.25)',
              borderRadius: 'var(--r-sm)',
              background: 'transparent',
              font: '600 13px var(--font-body)',
              color: '#FFFFFF',
            }}
          >
            Queue for tagging
          </button>
          <button
            type="button"
            style={{
              height: 32,
              padding: '0 12px',
              border: '1px solid rgba(255,255,255,0.25)',
              borderRadius: 'var(--r-sm)',
              background: 'transparent',
              font: '600 13px var(--font-body)',
              color: '#FFFFFF',
            }}
          >
            Edit fields
          </button>
          <button
            type="button"
            style={{
              height: 32,
              padding: '0 12px',
              border: '1px solid rgba(255,255,255,0.25)',
              borderRadius: 'var(--r-sm)',
              background: 'transparent',
              font: '600 13px var(--font-body)',
              color: '#FFFFFF',
            }}
          >
            Assign custodian
          </button>
          <Link
            to="/audits/today"
            style={{
              height: 32,
              padding: '0 12px',
              border: '1px solid rgba(255,255,255,0.25)',
              borderRadius: 'var(--r-sm)',
              background: 'transparent',
              font: '600 13px var(--font-body)',
              color: '#FFFFFF',
              display: 'flex',
              alignItems: 'center',
            }}
          >
            Add to audit
          </Link>
          <button
            type="button"
            style={{
              height: 32,
              padding: '0 12px',
              border: '1px solid rgba(255,255,255,0.25)',
              borderRadius: 'var(--r-sm)',
              background: 'transparent',
              font: '600 13px var(--font-body)',
              color: '#FFFFFF',
            }}
          >
            More
          </button>
        </div>
      )}

      <div
        style={{
          display: 'flex',
          flexWrap: 'wrap',
          gap: 16,
          alignItems: 'flex-start',
        }}
      >
        <section
          aria-label="Assets"
          style={{
            flex: '999 1 600px',
            minWidth: 0,
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            borderRadius: 'var(--r-card)',
            overflow: 'hidden',
          }}
        >
          {filteredRows.length === 0 ? (
            <EmptyState
              module="assets"
              message="No assets match your active branch or view filter."
              action={
                <Button variant="primary" onClick={() => setView('all')}>
                  Show all assets
                </Button>
              }
            />
          ) : (
            <>
              <div style={{ overflowX: 'auto' }}>
                <table
                  style={{
                    width: '100%',
                    minWidth: 760,
                    borderCollapse: 'collapse',
                    fontSize: 13,
                  }}
                >
                  <thead>
                    <tr
                      style={{
                        background: 'var(--c-subtle)',
                        textAlign: 'left',
                        color: 'var(--c-text-muted)',
                      }}
                    >
                      <th style={{ padding: '10px 12px', width: 36 }}>
                        <input
                          type="checkbox"
                          checked={allChecked}
                          onChange={(e) => toggleAll(e.target.checked)}
                          aria-label="Select all on page"
                        />
                      </th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>
                        Asset
                      </th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>
                        Category
                      </th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>
                        Location
                      </th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>
                        Status
                      </th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>
                        Tag
                      </th>
                      <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>
                        Last seen
                      </th>
                    </tr>
                  </thead>
                  <tbody>
                    {filteredRows.map((r) => {
                      const checked = selectedCodes.has(r.code);
                      const isFocused = focusedAsset?.code === r.code;
                      const rowBg = isFocused
                        ? '#F1F8FD'
                        : checked
                          ? '#F8FBFE'
                          : '#FFFFFF';
                      const [sBg, sFg] = ASSET_STATUS_STYLE[r.status];
                      const [tBg, tFg] = ASSET_TAG_STYLE[r.tag];

                      return (
                        <tr
                          key={r.code}
                          onClick={() => setFocusedCode(r.code)}
                          style={{
                            borderTop: '1px solid var(--c-row-divider)',
                            background: rowBg,
                            cursor: 'pointer',
                          }}
                        >
                          <td
                            style={{ padding: '10px 12px' }}
                            onClick={(e) => e.stopPropagation()}
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleRow(r.code)}
                              aria-label={`Select ${r.code}`}
                            />
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            <div
                              style={{
                                display: 'flex',
                                flexDirection: 'column',
                                gap: 2,
                              }}
                            >
                              <Link
                                to={`/assets/${r.code}/overview`}
                                onClick={(e) => e.stopPropagation()}
                                className="tabular-nums"
                                style={{ fontWeight: 600 }}
                              >
                                {r.code}
                              </Link>
                              <span style={{ color: 'var(--c-text)' }}>
                                {r.name}
                              </span>
                              <span
                                style={{
                                  fontSize: 12,
                                  color: 'var(--c-text-faint)',
                                }}
                              >
                                SN {r.serial}
                              </span>
                            </div>
                          </td>
                          <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>
                            {r.category}
                          </td>
                          <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>
                            {r.location}
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            <span
                              style={{
                                padding: '3px 8px',
                                borderRadius: 'var(--r-pill)',
                                background: sBg,
                                color: sFg,
                                fontSize: 12,
                                fontWeight: 600,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {r.status}
                            </span>
                          </td>
                          <td style={{ padding: '10px 12px' }}>
                            <span
                              style={{
                                padding: '3px 8px',
                                borderRadius: 'var(--r-pill)',
                                background: tBg,
                                color: tFg,
                                fontSize: 12,
                                fontWeight: 600,
                                whiteSpace: 'nowrap',
                              }}
                            >
                              {r.tag}
                            </span>
                          </td>
                          <td
                            style={{
                              padding: '10px 12px',
                              color: 'var(--c-text-muted)',
                              whiteSpace: 'nowrap',
                            }}
                          >
                            {r.lastSeen}
                          </td>
                        </tr>
                      );
                    })}
                  </tbody>
                </table>
              </div>

              <div
                style={{
                  display: 'flex',
                  flexWrap: 'wrap',
                  justifyContent: 'space-between',
                  alignItems: 'center',
                  gap: 10,
                  padding: '12px 14px',
                  borderTop: '1px solid var(--c-row-divider)',
                  fontSize: 13,
                  color: 'var(--c-text-muted)',
                }}
              >
                <span>
                  Showing 1–{filteredRows.length} of 412 · 50 per page
                </span>
                <div style={{ display: 'flex', gap: 8 }}>
                  <button
                    type="button"
                    disabled={page <= 1}
                    onClick={() => setPage((p) => Math.max(1, p - 1))}
                    style={{
                      height: 34,
                      padding: '0 12px',
                      border: '1px solid var(--c-border-input)',
                      borderRadius: 'var(--r-sm)',
                      background: 'var(--c-card)',
                      font: '600 13px var(--font-body)',
                      color: page <= 1 ? 'var(--c-text-disabled)' : 'var(--c-text)',
                      opacity: 1,
                    }}
                  >
                    Previous
                  </button>
                  <button
                    type="button"
                    onClick={() => setPage((p) => p + 1)}
                    style={{
                      height: 34,
                      padding: '0 12px',
                      border: '1px solid var(--c-border-input)',
                      borderRadius: 'var(--r-sm)',
                      background: 'var(--c-card)',
                      font: '600 13px var(--font-body)',
                      color: 'var(--c-text)',
                    }}
                  >
                    Next
                  </button>
                </div>
              </div>
            </>
          )}
        </section>

        {focusedAsset && (
          <aside
            aria-label="Asset details"
            style={{
              flex: '1 1 320px',
              minWidth: 0,
              background: 'var(--c-card)',
              border: '1px solid var(--c-border)',
              borderRadius: 'var(--r-card)',
              display: 'flex',
              flexDirection: 'column',
            }}
          >
            <div
              style={{
                padding: 16,
                borderBottom: '1px solid var(--c-row-divider)',
                display: 'flex',
                flexDirection: 'column',
                gap: 12,
              }}
            >
              <div
                style={{
                  display: 'flex',
                  justifyContent: 'space-between',
                  alignItems: 'flex-start',
                  gap: 8,
                }}
              >
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <span
                    className="tabular-nums"
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      color: 'var(--m-assets-text)',
                    }}
                  >
                    {focusedAsset.code}
                  </span>
                  <span
                    style={{
                      fontFamily: 'var(--font-heading)',
                      fontSize: 17,
                      fontWeight: 700,
                    }}
                  >
                    {focusedAsset.name}
                  </span>
                </div>
                <button
                  type="button"
                  aria-label="Close details"
                  onClick={() => setFocusedCode(null)}
                  style={{
                    width: 32,
                    height: 32,
                    border: 0,
                    borderRadius: 'var(--r-sm)',
                    background: 'var(--c-subtle-2)',
                    fontSize: 16,
                    color: 'var(--c-text-muted)',
                  }}
                >
                  ×
                </button>
              </div>

              <div style={{ display: 'flex', gap: 12 }}>
                <div
                  style={{
                    width: 96,
                    height: 96,
                    borderRadius: 'var(--r-lg)',
                    background: 'var(--m-assets-tint)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                    color: 'var(--m-assets-text)',
                    fontSize: 11,
                    fontWeight: 600,
                    textAlign: 'center',
                  }}
                >
                  Asset photo
                </div>
                <div
                  style={{
                    width: 96,
                    height: 96,
                    borderRadius: 'var(--r-lg)',
                    border: '1px solid var(--c-border)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  <svg
                    width="72"
                    height="72"
                    viewBox="0 0 21 21"
                    role="img"
                    aria-label={`QR code for ${focusedAsset.code}`}
                    shapeRendering="crispEdges"
                  >
                    <path
                      d="M0 0h7v7H0zM1 1v5h5V1zM2 2h3v3H2zM14 0h7v7h-7zM15 1v5h5V1zM16 2h3v3h-3zM0 14h7v7H0zM1 15v5h5v-5zM2 16h3v3H2zM8 0h1v2H8zM10 1h2v1h-2zM9 3h1v2H9zM11 4h2v2h-2zM8 8h3v1H8zM12 8h1v3h-1zM14 9h2v1h-2zM17 8h2v2h-2zM9 10h2v2H9zM0 9h2v1H0zM3 10h2v2H3zM14 12h3v1h-3zM18 11h3v1h-3zM8 13h2v2H8zM11 14h2v1h-2zM15 15h2v2h-2zM19 14h2v3h-2zM9 17h3v1H9zM13 18h3v2h-3zM17 19h4v2h-4zM8 19h2v2H8z"
                      fill="#0B1B3F"
                    />
                  </svg>
                </div>
              </div>

              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6 }}>
                <span
                  style={{
                    padding: '3px 8px',
                    borderRadius: 'var(--r-pill)',
                    background: ASSET_STATUS_STYLE[focusedAsset.status][0],
                    color: ASSET_STATUS_STYLE[focusedAsset.status][1],
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  {focusedAsset.status}
                </span>
                <span
                  style={{
                    padding: '3px 8px',
                    borderRadius: 'var(--r-pill)',
                    background: ASSET_TAG_STYLE[focusedAsset.tag][0],
                    color: ASSET_TAG_STYLE[focusedAsset.tag][1],
                    fontSize: 12,
                    fontWeight: 600,
                  }}
                >
                  {focusedAsset.tag}
                </span>
              </div>
            </div>

            <div
              role="tablist"
              aria-label="Asset detail sections"
              style={{
                display: 'flex',
                gap: 2,
                padding: '0 12px',
                borderBottom: '1px solid var(--c-row-divider)',
              }}
            >
              {(
                [
                  ['details', 'Details'],
                  ['tags', 'Tags'],
                  ['timeline', 'Timeline'],
                  ['documents', 'Documents'],
                ] as const
              ).map(([id, label]) => {
                const sel = panelTab === id;
                return (
                  <button
                    key={id}
                    type="button"
                    role="tab"
                    aria-selected={sel}
                    onClick={() => setPanelTab(id)}
                    style={{
                      height: 38,
                      padding: '0 10px',
                      border: 0,
                      borderBottom: `2px solid ${sel ? 'var(--m-assets)' : 'transparent'}`,
                      background: 'transparent',
                      font: '600 13px var(--font-body)',
                      color: sel ? 'var(--m-assets-text)' : 'var(--c-text-muted)',
                    }}
                  >
                    {label}
                  </button>
                );
              })}
            </div>

            {panelTab === 'details' && (
              <dl
                style={{
                  margin: 0,
                  padding: '14px 16px',
                  display: 'grid',
                  gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                  gap: '12px 16px',
                }}
              >
                {[
                  ['Category', 'IT equipment · Laptops'],
                  ['Manufacturer', focusedAsset.manufacturer],
                  ['Serial', focusedAsset.serial],
                  ['Custodian', focusedAsset.custodian],
                  ['Location', focusedAsset.location],
                  ['Condition', focusedAsset.condition],
                  ['RFID EPC', focusedAsset.epc],
                  ['Barcode / QR', focusedAsset.code],
                  ['Purchase date', focusedAsset.purchaseDate],
                  ['Warranty until', focusedAsset.warrantyUntil],
                ].map(([k, v]) => (
                  <div
                    key={k}
                    style={{ display: 'flex', flexDirection: 'column', gap: 2 }}
                  >
                    <dt
                      style={{
                        fontSize: 11,
                        fontWeight: 600,
                        letterSpacing: '0.04em',
                        textTransform: 'uppercase',
                        color: 'var(--c-text-faint)',
                      }}
                    >
                      {k}
                    </dt>
                    <dd
                      style={{
                        margin: 0,
                        fontSize: 13,
                        color: 'var(--c-text)',
                        overflowWrap: 'anywhere',
                      }}
                    >
                      {v}
                    </dd>
                  </div>
                ))}
              </dl>
            )}

            {panelTab === 'tags' && (
              <div
                style={{
                  padding: '14px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                  fontSize: 13,
                }}
              >
                <div>
                  <div
                    style={{
                      fontSize: 11,
                      fontWeight: 600,
                      textTransform: 'uppercase',
                      color: 'var(--c-text-faint)',
                    }}
                  >
                    Active EPC
                  </div>
                  <div className="mono">{focusedAsset.epc}</div>
                </div>
                <div
                  style={{
                    padding: 10,
                    borderRadius: 'var(--r-md)',
                    background: 'var(--c-subtle)',
                    fontSize: 12,
                    color: 'var(--c-text-muted)',
                  }}
                >
                  Tags are bound and replaced on the handheld only.
                </div>
              </div>
            )}

            {panelTab === 'timeline' && (
              <div
                style={{
                  padding: '14px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 10,
                }}
              >
                {[
                  {
                    hex: '#16A34A',
                    text: 'Found in audit · Floor 3 IT Store',
                    when: '1 Dec 2026, 10:14 · HH-07',
                  },
                  {
                    hex: '#0D9488',
                    text: 'Moved from Room 304 to IT Store',
                    when: '18 Nov 2026 · HH-03',
                  },
                  {
                    hex: '#7C3AED',
                    text: 'Tag bound by scan-to-bind',
                    when: '2 Apr 2026 · HH-12',
                  },
                ].map((t) => (
                  <div key={t.text} style={{ display: 'flex', gap: 10 }}>
                    <span
                      style={{
                        width: 8,
                        height: 8,
                        marginTop: 6,
                        borderRadius: '50%',
                        background: t.hex,
                        flex: 'none',
                      }}
                    />
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <span style={{ fontSize: 13 }}>{t.text}</span>
                      <span style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>
                        {t.when}
                      </span>
                    </div>
                  </div>
                ))}
              </div>
            )}

            {panelTab === 'documents' && (
              <div
                style={{
                  padding: '14px 16px',
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 8,
                  fontSize: 13,
                }}
              >
                <div
                  style={{
                    padding: 10,
                    borderRadius: 'var(--r-md)',
                    border: '1px solid var(--c-row-divider)',
                  }}
                >
                  <strong>PO-2026-0814.pdf</strong>
                  <div style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>
                    Invoice · Clean scan · 14 Mar 2026
                  </div>
                </div>
                <div
                  style={{
                    padding: 10,
                    borderRadius: 'var(--r-md)',
                    border: '1px solid var(--c-row-divider)',
                  }}
                >
                  <strong>Dell-ProSupport-3Y.pdf</strong>
                  <div style={{ fontSize: 12, color: 'var(--c-text-faint)' }}>
                    Warranty · Clean scan · 14 Mar 2026
                  </div>
                </div>
              </div>
            )}

            <div
              style={{
                padding: '0 16px 16px',
                display: 'flex',
                flexDirection: 'column',
                gap: 10,
              }}
            >
              {panelTab === 'details' && (
                <>
                  <span
                    style={{
                      fontSize: 12,
                      fontWeight: 600,
                      letterSpacing: '0.04em',
                      textTransform: 'uppercase',
                      color: 'var(--c-text-faint)',
                    }}
                  >
                    Latest activity
                  </span>
                  {[
                    {
                      hex: '#16A34A',
                      text: 'Found in audit · Floor 3 IT Store',
                      when: '1 Dec 2026, 10:14 · HH-07',
                    },
                    {
                      hex: '#0D9488',
                      text: 'Moved from Room 304 to IT Store',
                      when: '18 Nov 2026 · HH-03',
                    },
                    {
                      hex: '#7C3AED',
                      text: 'Tag bound by scan-to-bind',
                      when: '2 Apr 2026 · HH-12',
                    },
                  ].map((t) => (
                    <div key={t.text} style={{ display: 'flex', gap: 10 }}>
                      <span
                        style={{
                          width: 8,
                          height: 8,
                          marginTop: 6,
                          borderRadius: '50%',
                          background: t.hex,
                          flex: 'none',
                        }}
                      />
                      <div
                        style={{
                          display: 'flex',
                          flexDirection: 'column',
                          gap: 2,
                        }}
                      >
                        <span style={{ fontSize: 13 }}>{t.text}</span>
                        <span
                          style={{
                            fontSize: 12,
                            color: 'var(--c-text-faint)',
                          }}
                        >
                          {t.when}
                        </span>
                      </div>
                    </div>
                  ))}
                </>
              )}

              <div style={{ display: 'flex', gap: 8, marginTop: 4 }}>
                <Link
                  to={`/assets/${focusedAsset.code}/edit`}
                  style={{
                    flex: 1,
                    height: 38,
                    border: '1px solid var(--c-border-input)',
                    borderRadius: 'var(--r-md)',
                    background: 'var(--c-card)',
                    font: '600 13px var(--font-body)',
                    color: 'var(--c-text)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  Edit
                </Link>
                <Link
                  to={`/assets/${focusedAsset.code}/overview`}
                  style={{
                    flex: 1,
                    height: 38,
                    borderRadius: 'var(--r-md)',
                    background: 'var(--c-primary)',
                    font: '600 13px var(--font-body)',
                    color: 'var(--c-on-dark)',
                    display: 'flex',
                    alignItems: 'center',
                    justifyContent: 'center',
                  }}
                >
                  Open full record
                </Link>
              </div>
            </div>
          </aside>
        )}
      </div>
    </AppShell>
  );
}
