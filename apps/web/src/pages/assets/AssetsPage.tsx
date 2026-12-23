import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useSearchParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useBranch } from '../../context/BranchContext';
import { useJobs } from '../../context/JobsContext';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { Button } from '../../components/primitives/Button';
import { Tabs } from '../../components/navigation/Tabs';
import { EmptyState } from '../../components/feedback/EmptyState';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { AddCopiesModal, type DuplicateSourceAsset } from './AddCopiesModal';
import {
  ASSET_CONDITION_OPTIONS,
  formatDateTime,
  formatMoney,
  formatShortDate,
  statusBadgeStyle,
  tagBadgeStyle,
  timelineBadgeStyle,
  type AssetDetailResponse,
  type AssetListItem,
  type AssetsListResponse,
  type AssetsLookupsResponse,
} from './assetsApi';

type ViewId = 'all' | 'untagged' | 'missing' | 'checked-out' | 'deleted';
type PreviewTabId = 'details' | 'tags' | 'timeline' | 'documents';

const DEFAULT_TAG_STATES = [
  { value: 'verified', label: 'Verified' },
  { value: 'tagged', label: 'Tagged' },
  { value: 'printed', label: 'Tag printed' },
  { value: 'not_tagged', label: 'Not tagged' },
] as const;

const DEFAULT_STATUSES = [
  { value: 'in_use', label: 'In use' },
  { value: 'in_store', label: 'In store' },
  { value: 'checked_out', label: 'Checked out' },
  { value: 'in_transit', label: 'In transit' },
  { value: 'missing', label: 'Missing' },
  { value: 'under_repair', label: 'Under maintenance' },
  { value: 'disposed', label: 'Disposed' },
] as const;

const CONDITION_OPTIONS = [...ASSET_CONDITION_OPTIONS];

export function AssetsPage() {
  const [searchParams, setSearchParams] = useSearchParams();
  const { hasPermission } = useAuth();
  const { selectedBranch, branches } = useBranch();
  const { enqueueJob } = useJobs();

  const canCreate = hasPermission('asset.create');
  const canUpdate = hasPermission('asset.update');
  const canImport = hasPermission('asset.import');
  const canExport = hasPermission('asset.export');
  const canPrintTags = hasPermission('tag.print');

  const rawView = searchParams.get('view');
  const activeView: ViewId =
    rawView === 'untagged' || rawView === 'missing' || rawView === 'checked-out' || rawView === 'deleted'
      ? rawView
      : 'all';

  const [searchInput, setSearchInput] = useState(searchParams.get('q') ?? '');
  const [debouncedQ, setDebouncedQ] = useState(searchParams.get('q') ?? '');
  const [branchFilter, setBranchFilter] = useState(searchParams.get('branchFilter') ?? '');
  const [categoryId, setCategoryId] = useState(searchParams.get('categoryId') ?? '');
  const [subCategoryId, setSubCategoryId] = useState(searchParams.get('subCategoryId') ?? '');
  const [categoryIds, setCategoryIds] = useState<string[]>(() =>
    (searchParams.get('categoryIds') ?? '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  );
  const [categoryGroupLabel, setCategoryGroupLabel] = useState(
    searchParams.get('categoryLabel') ?? '',
  );
  const [glAccountId, setGlAccountId] = useState(searchParams.get('glAccountId') ?? '');
  const [warrantyDue, setWarrantyDue] = useState(searchParams.get('warrantyDue') ?? '');
  const [missingAge, setMissingAge] = useState(searchParams.get('missingAge') ?? '');
  const [departmentId, setDepartmentId] = useState(
    searchParams.get('departmentId') ?? searchParams.get('locationId') ?? '',
  );
  const [manufacturerId, setManufacturerId] = useState(searchParams.get('manufacturerId') ?? '');
  const [vendorId, setVendorId] = useState(searchParams.get('vendorId') ?? '');
  const [tagState, setTagState] = useState(searchParams.get('tagState') ?? 'all');
  const [statusFilter, setStatusFilter] = useState(searchParams.get('status') ?? 'all');
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(25);

  const [lookups, setLookups] = useState<AssetsLookupsResponse | null>(null);
  const [data, setData] = useState<AssetsListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);

  const [selectedIds, setSelectedIds] = useState<Set<string>>(() => new Set());
  const [allMatchingSelected, setAllMatchingSelected] = useState(false);
  const [focusedId, setFocusedId] = useState<string | null>(null);
  const [previewTab, setPreviewTab] = useState<PreviewTabId>('details');
  const [focusedDetail, setFocusedDetail] = useState<AssetDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [, setPreviewOffsetY] = useState(0);

  const listLayoutRef = useRef<HTMLDivElement | null>(null);
  const tableContainerRef = useRef<HTMLDivElement | null>(null);
  const previewRailRef = useRef<HTMLDivElement | null>(null);
  const previewCardRef = useRef<HTMLElement | null>(null);
  const rowRefs = useRef<Record<string, HTMLTableRowElement | null>>({});

  // Soft delete modal state
  const [deleteTarget, setDeleteTarget] = useState<
    { mode: 'single'; item: AssetListItem } | { mode: 'bulk'; count: number } | null
  >(null);
  const [deleteReason, setDeleteReason] = useState('');
  const [mutating, setMutating] = useState(false);

  // Add copies (duplicate) modal state
  const [duplicateTarget, setDuplicateTarget] = useState<DuplicateSourceAsset | null>(null);

  // Bulk edit fields modal state
  const [bulkEditOpen, setBulkEditOpen] = useState(false);
  const [bulkStatus, setBulkStatus] = useState('');
  const [bulkCondition, setBulkCondition] = useState('');
  const [bulkLocationId, setBulkLocationId] = useState('');

  // Bulk assign custodian modal state
  const [bulkCustodianOpen, setBulkCustodianOpen] = useState(false);
  const [bulkCustodianId, setBulkCustodianId] = useState('');

  // Export modal state
  const [exportOpen, setExportOpen] = useState(false);
  const [exportFormat, setExportFormat] = useState<'csv' | 'pdf'>('csv');
  const [exportSelectedOnly, setExportSelectedOnly] = useState(false);
  const [exporting, setExporting] = useState(false);

  const seqRef = useRef(0);
  const detailSeqRef = useRef(0);

  // Debounce search input
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQ(searchInput.trim());
      setPage(1);
    }, 250);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // Reset department filter ONLY when the user switches branches after mount
  const prevBranchRef = useRef(selectedBranch.id);
  useEffect(() => {
    if (prevBranchRef.current !== selectedBranch.id) {
      prevBranchRef.current = selectedBranch.id;
      setDepartmentId('');
      setPage(1);
    }
  }, [selectedBranch.id]);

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
        const effectiveBranch = selectedBranch.id !== 'all' ? selectedBranch.id : branchFilter;
        if (effectiveBranch) qs.set('branch', effectiveBranch);
        if (categoryId) qs.set('categoryId', categoryId);
        else if (categoryIds.length > 0) qs.set('categoryIds', categoryIds.join(','));
        if (subCategoryId) qs.set('subCategoryId', subCategoryId);
        if (glAccountId) qs.set('glAccountId', glAccountId);
        if (warrantyDue) qs.set('warrantyDue', warrantyDue);
        if (missingAge) qs.set('missingAge', missingAge);
        if (departmentId) qs.set('departmentId', departmentId);
        if (manufacturerId) qs.set('manufacturerId', manufacturerId);
        if (vendorId) qs.set('vendorId', vendorId);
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
          setFocusedId((prev) =>
            prev && json.items.some((i) => i.id === prev) ? prev : null,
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
    [
      page,
      pageSize,
      activeView,
      selectedBranch.id,
      branchFilter,
      categoryId,
      subCategoryId,
      categoryIds,
      glAccountId,
      warrantyDue,
      missingAge,
      departmentId,
      manufacturerId,
      vendorId,
      tagState,
      statusFilter,
      debouncedQ,
    ],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadAssets(controller.signal);
    return () => controller.abort();
  }, [loadAssets]);

  // Load live asset detail for the focused right-side 4-tab preview card
  useEffect(() => {
    if (!focusedId) {
      setFocusedDetail(null);
      return;
    }
    const seq = ++detailSeqRef.current;
    const controller = new AbortController();
    setDetailLoading(true);
    apiFetch(`/api/assets/${focusedId}`, { signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) return;
        const json = (await res.json()) as AssetDetailResponse;
        if (seq === detailSeqRef.current) {
          setFocusedDetail(json);
        }
      })
      .catch((err) => {
        if (err instanceof SessionExpiredError) return;
        if ((err as DOMException)?.name === 'AbortError') return;
      })
      .finally(() => {
        if (seq === detailSeqRef.current) setDetailLoading(false);
      });
    return () => controller.abort();
  }, [focusedId]);

  const toastTimerRef = useRef<number | null>(null);
  function showToast(msg: string) {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 4500);
  }
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Clear bulk selection whenever active filters, branch, or search change so hidden rows are never mutated
  useEffect(() => {
    setSelectedIds(new Set());
    setAllMatchingSelected(false);
  }, [
    selectedBranch.id,
    activeView,
    branchFilter,
    categoryId,
    subCategoryId,
    categoryIds,
    glAccountId,
    warrantyDue,
    missingAge,
    departmentId,
    manufacturerId,
    vendorId,
    tagState,
    statusFilter,
    debouncedQ,
  ]);

  // Keep URL query params synced with active filters so refresh & shared links preserve state
  useEffect(() => {
    const next = new URLSearchParams();
    if (activeView !== 'all') next.set('view', activeView);
    if (debouncedQ) next.set('q', debouncedQ);
    if (branchFilter) next.set('branchFilter', branchFilter);
    if (categoryId) next.set('categoryId', categoryId);
    if (subCategoryId) next.set('subCategoryId', subCategoryId);
    if (!categoryId && categoryIds.length > 0) next.set('categoryIds', categoryIds.join(','));
    if (!categoryId && categoryGroupLabel) next.set('categoryLabel', categoryGroupLabel);
    if (glAccountId) next.set('glAccountId', glAccountId);
    if (warrantyDue) next.set('warrantyDue', warrantyDue);
    if (missingAge) next.set('missingAge', missingAge);
    if (departmentId) next.set('departmentId', departmentId);
    if (manufacturerId) next.set('manufacturerId', manufacturerId);
    if (vendorId) next.set('vendorId', vendorId);
    if (tagState !== 'all') next.set('tagState', tagState);
    if (statusFilter !== 'all') next.set('status', statusFilter);
    if (next.toString() !== searchParams.toString()) {
      setSearchParams(next, { replace: true });
    }
  }, [
    activeView,
    debouncedQ,
    branchFilter,
    categoryId,
    subCategoryId,
    categoryIds,
    categoryGroupLabel,
    glAccountId,
    warrantyDue,
    missingAge,
    departmentId,
    manufacturerId,
    vendorId,
    tagState,
    statusFilter,
    searchParams,
    setSearchParams,
  ]);

  function setView(viewId: string) {
    const next = new URLSearchParams(searchParams);
    if (viewId === 'all') next.delete('view');
    else next.set('view', viewId);
    setSearchParams(next);
    setPage(1);
    setSelectedIds(new Set());
    setAllMatchingSelected(false);
  }

  function toggleRow(id: string) {
    setAllMatchingSelected(false);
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
  const activeDetail = focusedDetail && focusedDetail.id === focusedId ? focusedDetail : null;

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
  }, [focusedId, items, previewTab, activeDetail, alignPreviewToRow]);

  function toggleAllOnPage(checked: boolean) {
    setAllMatchingSelected(false);
    setSelectedIds(checked ? new Set(items.map((r) => r.id)) : new Set());
  }

  // Facets from live PostgreSQL (falling back to lookups while first request resolves)
  const counts = data?.counts ?? { all: 0, untagged: 0, missing: 0, checkedOut: 0, deleted: 0 };
  const activeViewTotal =
    activeView === 'untagged'
      ? counts.untagged
      : activeView === 'missing'
        ? counts.missing
        : activeView === 'checked-out'
          ? counts.checkedOut
          : activeView === 'deleted'
            ? counts.deleted
            : counts.all;

  const categoryFacets = useMemo(() => {
    if (data?.facets?.categories) return data.facets.categories;
    return (lookups?.categories ?? []).map((c) => ({ id: c.id, name: c.name, count: 0 }));
  }, [data?.facets?.categories, lookups?.categories]);

  const departmentFacets = useMemo(
    () => data?.facets?.departments ?? [],
    [data?.facets?.departments],
  );
  const explicitDepartments = useMemo(
    () => departmentFacets.filter((d) => d.type === 'department'),
    [departmentFacets],
  );
  const subLocations = useMemo(
    () => departmentFacets.filter((d) => d.type !== 'department'),
    [departmentFacets],
  );

  const manufacturerFacets = useMemo(() => {
    if (data?.facets?.manufacturers) return data.facets.manufacturers;
    return (lookups?.manufacturers ?? []).map((m) => ({ id: m.id, name: m.name, count: 0 }));
  }, [data?.facets?.manufacturers, lookups?.manufacturers]);

  const vendorFacets = useMemo(() => {
    if (data?.facets?.vendors) return data.facets.vendors;
    return (lookups?.vendors ?? []).map((v) => ({ id: v.id, name: v.name, count: 0 }));
  }, [data?.facets?.vendors, lookups?.vendors]);

  const tagStateFacets = useMemo(() => {
    if (data?.facets?.tagStates) return data.facets.tagStates;
    return DEFAULT_TAG_STATES.map((t) => ({ value: t.value, label: t.label, count: 0 }));
  }, [data?.facets?.tagStates]);

  const statusFacets = useMemo(() => {
    if (data?.facets?.statuses) return data.facets.statuses;
    return DEFAULT_STATUSES.map((s) => ({ value: s.value, label: s.label, count: 0 }));
  }, [data?.facets?.statuses]);

  const selectedCategory = categoryFacets.find((c) => c.id === categoryId) ?? null;
  const selectedCategoryGroup = useMemo(() => {
    if (categoryId || categoryIds.length === 0) return null;
    const idSet = new Set(categoryIds);
    const matched = categoryFacets.filter((c) => idSet.has(c.id));
    const totalCount = matched.reduce((acc, c) => acc + c.count, 0);
    const names = matched.map((c) => c.name);
    const displayLabel = categoryGroupLabel
      ? `${categoryGroupLabel} (${names.length > 0 ? names.join(', ') : `${categoryIds.length} categories`})`
      : names.join(', ') || `${categoryIds.length} categories`;
    return {
      shortLabel: categoryGroupLabel || `${categoryIds.length} categories`,
      displayLabel,
      count: totalCount,
    };
  }, [categoryId, categoryIds, categoryFacets, categoryGroupLabel]);
  const selectedGlAccount = useMemo(
    () => (glAccountId ? lookups?.glAccounts.find((g) => g.id === glAccountId) ?? null : null),
    [glAccountId, lookups?.glAccounts],
  );
  const selectedDepartment = departmentFacets.find((d) => d.id === departmentId) ?? null;
  const selectedManufacturer = manufacturerFacets.find((m) => m.id === manufacturerId) ?? null;
  const selectedVendor = vendorFacets.find((v) => v.id === vendorId) ?? null;
  const selectedTagFacet = useMemo(() => {
    if (tagState === 'all') return null;
    const exact = tagStateFacets.find((t) => t.value === tagState);
    if (exact) return exact;
    const parts = tagState.split(',').map((s) => s.trim()).filter(Boolean);
    if (parts.length > 1) {
      const matched = tagStateFacets.filter((t) => parts.includes(t.value));
      return {
        value: tagState,
        label: matched.map((m) => m.label).join(' + ') || tagState,
        count: matched.reduce((acc, m) => acc + m.count, 0),
      };
    }
    return null;
  }, [tagState, tagStateFacets]);
  const selectedStatusFacet =
    statusFilter !== 'all' ? statusFacets.find((s) => s.value === statusFilter) ?? null : null;

  const activeFilterPills = useMemo(() => {
    const pills: Array<{ key: string; group: string; label: string; onRemove: () => void }> = [];
    if (branchFilter && selectedBranch.id === 'all') {
      const b = branches.find((br) => br.id === branchFilter);
      pills.push({
        key: 'branchFilter',
        group: 'Branch',
        label: b ? b.name : 'Selected branch',
        onRemove: () => {
          setBranchFilter('');
          setDepartmentId('');
          setPage(1);
        },
      });
    }
    if (selectedCategory) {
      pills.push({
        key: 'category',
        group: 'Category',
        label: `${selectedCategory.name} (${selectedCategory.count.toLocaleString('en-US')})`,
        onRemove: () => {
          setCategoryId('');
          setSubCategoryId('');
          setPage(1);
        },
      });
    } else if (selectedCategoryGroup) {
      pills.push({
        key: 'categoryIds',
        group: 'Categories',
        label: `${selectedCategoryGroup.displayLabel} · ${selectedCategoryGroup.count.toLocaleString('en-US')}`,
        onRemove: () => {
          setCategoryIds([]);
          setCategoryGroupLabel('');
          setPage(1);
        },
      });
    }
    if (subCategoryId) {
      const sc = lookups?.subCategories.find((s) => s.id === subCategoryId);
      pills.push({
        key: 'subCategory',
        group: 'Sub-category',
        label: sc ? sc.name : 'Selected sub-category',
        onRemove: () => {
          setSubCategoryId('');
          setPage(1);
        },
      });
    }
    if (glAccountId) {
      pills.push({
        key: 'glAccountId',
        group: 'GL account',
        label: selectedGlAccount ? `${selectedGlAccount.code} · ${selectedGlAccount.name}` : 'Selected GL account',
        onRemove: () => {
          setGlAccountId('');
          setPage(1);
        },
      });
    }
    if (warrantyDue) {
      pills.push({
        key: 'warrantyDue',
        group: 'Warranty',
        label: `Expiring in ${warrantyDue} days`,
        onRemove: () => {
          setWarrantyDue('');
          setPage(1);
        },
      });
    }
    if (missingAge) {
      // The key carries its own limits ("8-30", "90-plus"), which follow the Missing rules
      const [from, to] = missingAge.split('-');
      const ageLabel = to === 'plus' ? `Over ${from} days` : `${from}–${to} days`;
      pills.push({
        key: 'missingAge',
        group: 'Missing for',
        label: `${ageLabel} (${(data?.total ?? 0).toLocaleString('en-US')})`,
        onRemove: () => {
          setMissingAge('');
          setPage(1);
        },
      });
    }
    if (selectedDepartment) {
      pills.push({
        key: 'department',
        group: 'Department',
        label: `${selectedDepartment.name} (${selectedDepartment.count.toLocaleString('en-US')})`,
        onRemove: () => {
          setDepartmentId('');
          setPage(1);
        },
      });
    }
    if (selectedManufacturer) {
      pills.push({
        key: 'manufacturer',
        group: 'Manufacturer',
        label: `${selectedManufacturer.name} (${selectedManufacturer.count.toLocaleString('en-US')})`,
        onRemove: () => {
          setManufacturerId('');
          setPage(1);
        },
      });
    }
    if (selectedVendor) {
      pills.push({
        key: 'vendor',
        group: 'Vendor',
        label: `${selectedVendor.name} (${selectedVendor.count.toLocaleString('en-US')})`,
        onRemove: () => {
          setVendorId('');
          setPage(1);
        },
      });
    }
    if (selectedTagFacet) {
      pills.push({
        key: 'tagState',
        group: 'Tag status',
        label: `${selectedTagFacet.label} (${selectedTagFacet.count.toLocaleString('en-US')})`,
        onRemove: () => {
          setTagState('all');
          setPage(1);
        },
      });
    }
    if (selectedStatusFacet) {
      pills.push({
        key: 'status',
        group: 'Status',
        label: `${selectedStatusFacet.label} (${selectedStatusFacet.count.toLocaleString('en-US')})`,
        onRemove: () => {
          setStatusFilter('all');
          setPage(1);
        },
      });
    }
    if (debouncedQ) {
      pills.push({
        key: 'q',
        group: 'Search',
        label: `"${debouncedQ}"`,
        onRemove: () => {
          setSearchInput('');
          setDebouncedQ('');
          setPage(1);
        },
      });
    }
    return pills;
  }, [
    branchFilter,
    selectedBranch.id,
    branches,
    selectedCategory,
    selectedCategoryGroup,
    subCategoryId,
    lookups?.subCategories,
    glAccountId,
    selectedGlAccount,
    warrantyDue,
    missingAge,
    data?.total,
    selectedDepartment,
    selectedManufacturer,
    selectedVendor,
    selectedTagFacet,
    selectedStatusFacet,
    debouncedQ,
  ]);

  const hasAnyFilter =
    Boolean(
      searchInput ||
        branchFilter ||
        categoryId ||
        subCategoryId ||
        categoryIds.length > 0 ||
        glAccountId ||
        warrantyDue ||
        missingAge ||
        departmentId ||
        manufacturerId ||
        vendorId,
    ) ||
    tagState !== 'all' ||
    statusFilter !== 'all';

  const printTagsHref = useMemo(() => {
    const qs = new URLSearchParams();
    if (categoryId) qs.set('categoryId', categoryId);
    if (departmentId) qs.set('departmentId', departmentId);
    if (tagState !== 'all') qs.set('tagState', tagState);
    else if (activeView === 'untagged') qs.set('tagState', 'not_tagged,printed');
    if (debouncedQ) qs.set('q', debouncedQ);
    const str = qs.toString();
    return str ? `/tags/print?${str}` : '/tags/print';
  }, [categoryId, departmentId, tagState, activeView, debouncedQ]);

  function clearAllFilters() {
    setSearchInput('');
    setDebouncedQ('');
    setBranchFilter('');
    setCategoryId('');
    setSubCategoryId('');
    setCategoryIds([]);
    setCategoryGroupLabel('');
    setGlAccountId('');
    setWarrantyDue('');
    setMissingAge('');
    setDepartmentId('');
    setManufacturerId('');
    setVendorId('');
    setTagState('all');
    setStatusFilter('all');
    setSelectedIds(new Set());
    setAllMatchingSelected(false);
    setPage(1);
    const next = new URLSearchParams();
    if (activeView !== 'all') next.set('view', activeView);
    setSearchParams(next, { replace: true });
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
      setSelectedIds(new Set());
      setAllMatchingSelected(false);
      await loadAssets();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleBulkEditSubmit() {
    if (mutating || selectedIds.size === 0) return;
    const payload: {
      ids: string[];
      status?: string;
      condition?: string;
      locationId?: string;
    } = { ids: Array.from(selectedIds) };
    if (bulkStatus) payload.status = bulkStatus;
    if (bulkCondition) payload.condition = bulkCondition;
    if (bulkLocationId) payload.locationId = bulkLocationId;
    if (!payload.status && !payload.condition && !payload.locationId) return;

    setMutating(true);
    try {
      const res = await apiFetch('/api/assets/bulk-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Bulk update failed.');
      }
      const body = (await res.json()) as { affected: number };
      setBulkEditOpen(false);
      setBulkStatus('');
      setBulkCondition('');
      setBulkLocationId('');
      setSelectedIds(new Set());
      setAllMatchingSelected(false);
      showToast(`Updated ${body.affected} asset(s) in PostgreSQL.`);
      await loadAssets();
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleBulkCustodianSubmit() {
    if (mutating || selectedIds.size === 0) return;
    setMutating(true);
    try {
      const res = await apiFetch('/api/assets/bulk-update', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          ids: Array.from(selectedIds),
          custodianEmployeeId: bulkCustodianId === '__unassign__' ? null : bulkCustodianId,
        }),
      });
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to assign custodian.');
      }
      const body = (await res.json()) as { affected: number };
      const empName =
        bulkCustodianId === '__unassign__'
          ? 'Unassigned'
          : lookups?.employees.find((e) => e.id === bulkCustodianId)?.name ?? 'Custodian';
      setBulkCustodianOpen(false);
      setBulkCustodianId('');
      setSelectedIds(new Set());
      setAllMatchingSelected(false);
      showToast(
        bulkCustodianId === '__unassign__'
          ? `Cleared custodian on ${body.affected} asset(s).`
          : `Assigned ${empName} as custodian for ${body.affected} asset(s).`,
      );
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
      setSelectedIds(new Set());
      setAllMatchingSelected(false);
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
          branch: selectedBranch.id !== 'all' ? selectedBranch.id : (branchFilter || 'all'),
          categoryId: categoryId || undefined,
          subCategoryId: subCategoryId || undefined,
          categoryIds: !categoryId && categoryIds.length > 0 ? categoryIds : undefined,
          glAccountId: glAccountId || undefined,
          warrantyDue: warrantyDue || undefined,
          missingAge: missingAge || undefined,
          departmentId: departmentId || undefined,
          manufacturerId: manufacturerId || undefined,
          vendorId: vendorId || undefined,
          tagState,
          status: statusFilter,
          q: debouncedQ || undefined,
          ids:
            exportSelectedOnly && !allMatchingSelected && selectedIds.size > 0
              ? Array.from(selectedIds)
              : undefined,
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

  function selectStyle(active: boolean): React.CSSProperties {
    return {
      height: 36,
      padding: '0 10px',
      border: active ? '1.5px solid var(--c-primary)' : '1px solid var(--c-border-input)',
      borderRadius: 'var(--r-md)',
      fontSize: 13,
      fontWeight: active ? 600 : 400,
      background: active ? 'var(--c-primary-tint)' : 'var(--c-card)',
      color: 'var(--c-text)',
      maxWidth: 240,
    };
  }

  const bulkActionBtnStyle: React.CSSProperties = {
    height: 30,
    padding: '0 10px',
    borderRadius: 'var(--r-sm)',
    border: '1px solid rgba(255, 255, 255, 0.28)',
    background: 'rgba(255, 255, 255, 0.12)',
    color: '#FFFFFF',
    fontSize: 12,
    fontWeight: 600,
    cursor: 'pointer',
    display: 'inline-flex',
    alignItems: 'center',
    textDecoration: 'none',
    whiteSpace: 'nowrap',
  };

  return (
    <AppShell activeModule="assets">
      <PageHeader
        module="assets"
        breadcrumbs={[{ label: 'Assets' }]}
        title="Assets"
        hideSampleLabel
        actions={
          <div style={{ display: 'flex', gap: 8, flexWrap: 'wrap' }}>
            <Button to={printTagsHref} variant="secondary">
              Print tags (ZPL)
            </Button>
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

      {/* Live PostgreSQL Filters with Asset Counts */}
      <div
        style={{
          display: 'flex',
          flexDirection: 'column',
          gap: 10,
          padding: 12,
          borderRadius: 'var(--r-card)',
          background: 'var(--c-card)',
          border: '1px solid var(--c-border)',
        }}
      >
        {/* Row 1: Dedicated Search Bar */}
        <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8, alignItems: 'center' }}>
          <input
            type="search"
            aria-label="Search assets"
            value={searchInput}
            onChange={(e) => setSearchInput(e.target.value)}
            placeholder="Search by asset code, name, serial number, barcode, or RFID EPC…"
            style={{
              flex: '1 1 280px',
              height: 38,
              padding: '0 12px',
              border: '1px solid var(--c-border-input)',
              borderRadius: 'var(--r-md)',
              fontSize: 13,
              color: 'var(--c-text)',
              background: 'var(--c-card)',
            }}
          />
          {hasAnyFilter && (
            <Button variant="secondary" onClick={clearAllFilters}>
              Clear filters
            </Button>
          )}
        </div>

        {/* Row 2: Organized Filter Dropdowns */}
        <div
          style={{
            display: 'grid',
            gridTemplateColumns: 'repeat(auto-fill, minmax(175px, 1fr))',
            gap: 8,
            alignItems: 'center',
          }}
        >
          {/* 1. Branches (when viewing All Branches) */}
          {selectedBranch.id === 'all' && branches.filter((b) => b.id !== 'all').length > 0 && (
            <select
              aria-label="Filter by branch"
              value={branchFilter}
              onChange={(e) => {
                setBranchFilter(e.target.value);
                setDepartmentId('');
                setPage(1);
              }}
              style={{ ...selectStyle(Boolean(branchFilter)), width: '100%' }}
            >
              <option value="">Branch: All</option>
              {branches
                .filter((b) => b.id !== 'all')
                .map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
            </select>
          )}

          {/* 2. Departments / Locations */}
          <select
            aria-label="Filter by department or location"
            value={departmentId}
            onChange={(e) => {
              setDepartmentId(e.target.value);
              setPage(1);
            }}
            style={{ ...selectStyle(Boolean(departmentId)), width: '100%' }}
          >
            <option value="">Department / Location: All ({activeViewTotal.toLocaleString('en-US')})</option>
            {explicitDepartments.length > 0 && (
              <optgroup label="Departments">
                {explicitDepartments.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                    {selectedBranch.id === 'all' && !branchFilter ? ` · ${d.branchName}` : ''} (
                    {d.count.toLocaleString('en-US')})
                  </option>
                ))}
              </optgroup>
            )}
            {subLocations.length > 0 && (
              <optgroup label="Stores, Rooms & Zones">
                {subLocations.map((d) => (
                  <option key={d.id} value={d.id}>
                    {d.name}
                    {selectedBranch.id === 'all' && !branchFilter ? ` · ${d.branchName}` : ''} (
                    {d.count.toLocaleString('en-US')})
                  </option>
                ))}
              </optgroup>
            )}
          </select>

          {/* 3. Categories */}
          <select
            aria-label="Filter by category"
            value={categoryId || (selectedCategoryGroup ? '__group__' : '')}
            onChange={(e) => {
              const val = e.target.value;
              if (val === '__group__') return;
              setCategoryId(val);
              setSubCategoryId('');
              setCategoryIds([]);
              setCategoryGroupLabel('');
              setPage(1);
            }}
            style={{ ...selectStyle(Boolean(categoryId || selectedCategoryGroup)), width: '100%' }}
          >
            <option value="">Category: All ({activeViewTotal.toLocaleString('en-US')})</option>
            {selectedCategoryGroup && (
              <option value="__group__">
                Category: {selectedCategoryGroup.shortLabel} ({selectedCategoryGroup.count.toLocaleString('en-US')})
              </option>
            )}
            {categoryFacets.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name} ({c.count.toLocaleString('en-US')})
              </option>
            ))}
          </select>

          {/* 4. Sub-categories */}
          <select
            aria-label="Filter by sub-category"
            value={subCategoryId}
            onChange={(e) => {
              setSubCategoryId(e.target.value);
              setPage(1);
            }}
            style={{ ...selectStyle(Boolean(subCategoryId)), width: '100%' }}
          >
            <option value="">Sub-category: All</option>
            {(lookups?.subCategories ?? [])
              .filter((sc) => !categoryId || sc.categoryId === categoryId)
              .map((sc) => (
                <option key={sc.id} value={sc.id}>
                  {sc.name}
                </option>
              ))}
          </select>

          {/* 5. Manufacturers */}
          <select
            aria-label="Filter by manufacturer"
            value={manufacturerId}
            onChange={(e) => {
              setManufacturerId(e.target.value);
              setPage(1);
            }}
            style={{ ...selectStyle(Boolean(manufacturerId)), width: '100%' }}
          >
            <option value="">Manufacturer: All ({activeViewTotal.toLocaleString('en-US')})</option>
            {manufacturerFacets.map((m) => (
              <option key={m.id} value={m.id}>
                {m.name} ({m.count.toLocaleString('en-US')})
              </option>
            ))}
          </select>

          {/* 6. Vendors */}
          <select
            aria-label="Filter by vendor"
            value={vendorId}
            onChange={(e) => {
              setVendorId(e.target.value);
              setPage(1);
            }}
            style={{ ...selectStyle(Boolean(vendorId)), width: '100%' }}
          >
            <option value="">Vendor: All ({activeViewTotal.toLocaleString('en-US')})</option>
            {vendorFacets.map((v) => (
              <option key={v.id} value={v.id}>
                {v.name} ({v.count.toLocaleString('en-US')})
              </option>
            ))}
          </select>

          {/* 7. Tag Status & 8. Status */}
          {activeView !== 'deleted' && (
            <>
              <select
                aria-label="Filter by tag state"
                value={tagState}
                onChange={(e) => {
                  setTagState(e.target.value);
                  setPage(1);
                }}
                style={{ ...selectStyle(tagState !== 'all'), width: '100%' }}
              >
                <option value="all">Tag status: All ({activeViewTotal.toLocaleString('en-US')})</option>
                {tagState !== 'all' &&
                  !tagStateFacets.some((t) => t.value === tagState) &&
                  selectedTagFacet && (
                    <option value={tagState}>
                      {selectedTagFacet.label} ({selectedTagFacet.count.toLocaleString('en-US')})
                    </option>
                  )}
                {tagStateFacets.map((t) => (
                  <option key={t.value} value={t.value}>
                    {t.label} ({t.count.toLocaleString('en-US')})
                  </option>
                ))}
              </select>

              <select
                aria-label="Filter by status"
                value={statusFilter}
                onChange={(e) => {
                  setStatusFilter(e.target.value);
                  setPage(1);
                }}
                style={{ ...selectStyle(statusFilter !== 'all'), width: '100%' }}
              >
                <option value="all">Status: All ({activeViewTotal.toLocaleString('en-US')})</option>
                {statusFacets.map((s) => (
                  <option key={s.value} value={s.value}>
                    {s.label} ({s.count.toLocaleString('en-US')})
                  </option>
                ))}
              </select>
            </>
          )}
        </div>

        {/* Active Filter Pills showing exact selected names + live counts */}
        {activeFilterPills.length > 0 && (
          <div
            data-testid="active-filter-pills"
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 8,
              paddingTop: 8,
              borderTop: '1px solid var(--c-row-divider)',
              fontSize: 12,
            }}
          >
            <span style={{ color: 'var(--c-text-muted)', fontWeight: 600 }}>
              Showing <strong>{(data?.total ?? 0).toLocaleString('en-US')}</strong> matching:
            </span>
            {activeFilterPills.map((pill) => (
              <span
                key={pill.key}
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  padding: '3px 8px 3px 10px',
                  borderRadius: 'var(--r-pill)',
                  background: 'var(--c-primary-tint)',
                  color: 'var(--c-primary)',
                  border: '1px solid rgba(31, 94, 255, 0.25)',
                  fontWeight: 600,
                }}
              >
                <span>
                  {pill.group}: <strong>{pill.label}</strong>
                </span>
                <button
                  type="button"
                  aria-label={`Remove ${pill.group} filter`}
                  onClick={pill.onRemove}
                  style={{
                    border: 0,
                    background: 'transparent',
                    color: 'var(--c-primary)',
                    cursor: 'pointer',
                    padding: '0 2px',
                    fontSize: 13,
                    lineHeight: 1,
                    fontWeight: 700,
                  }}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
      </div>

      {/* Navy Bulk Actions Bar (restored from original HTML design + live PostgreSQL mutations) */}
      {selectedIds.size > 0 && (
        <div
          role="region"
          aria-label="Bulk asset actions"
          data-testid="assets-bulk-bar"
          style={{
            display: 'flex',
            flexWrap: 'wrap',
            alignItems: 'center',
            gap: 8,
            padding: '10px 14px',
            borderRadius: 'var(--r-card)',
            background: 'var(--c-navy)',
            color: '#FFFFFF',
            fontSize: 13,
          }}
        >
          <strong style={{ fontVariantNumeric: 'tabular-nums' }}>
            {allMatchingSelected
              ? (data?.total ?? selectedIds.size).toLocaleString('en-US')
              : selectedIds.size}{' '}
            selected
          </strong>
          {(data?.total ?? 0) > selectedIds.size && (
            <button
              type="button"
              onClick={() => setAllMatchingSelected((prev) => !prev)}
              style={{
                border: 0,
                background: 'transparent',
                color: '#93C5FD',
                textDecoration: 'underline',
                fontSize: 12,
                fontWeight: 600,
                cursor: 'pointer',
                padding: '0 4px',
              }}
            >
              {allMatchingSelected
                ? 'Select only this page'
                : `Select all ${(data?.total ?? 0).toLocaleString('en-US')} matching`}
            </button>
          )}
          <span style={{ flex: 1, minWidth: 8 }} />

          {activeView === 'deleted' ? (
            canUpdate && (
              <button
                type="button"
                disabled={mutating || allMatchingSelected}
                title={allMatchingSelected ? 'Switch to "Select only this page" to recover selected rows' : undefined}
                onClick={() => void handleRecoverBulk()}
                style={{
                  ...bulkActionBtnStyle,
                  background: '#16A34A',
                  borderColor: '#16A34A',
                  opacity: allMatchingSelected ? 0.55 : 1,
                }}
              >
                Recover selected ({selectedIds.size})
              </button>
            )
          ) : (
            <>
              {canPrintTags && (
                <Link
                  to={
                    allMatchingSelected || selectedIds.size > 500
                      ? printTagsHref
                      : `/tags/print?ids=${Array.from(selectedIds).join(',')}`
                  }
                  style={bulkActionBtnStyle}
                >
                  Download ZPL tags
                </Link>
              )}
              {canUpdate && (
                <button
                  type="button"
                  disabled={allMatchingSelected}
                  title={allMatchingSelected ? 'Bulk edit applies to rows selected on the current page' : undefined}
                  style={{ ...bulkActionBtnStyle, opacity: allMatchingSelected ? 0.55 : 1 }}
                  onClick={() => {
                    setBulkStatus('');
                    setBulkCondition('');
                    setBulkLocationId('');
                    setBulkEditOpen(true);
                  }}
                >
                  Edit fields ({selectedIds.size})
                </button>
              )}
              {canUpdate && (
                <button
                  type="button"
                  disabled={allMatchingSelected}
                  title={allMatchingSelected ? 'Bulk assign applies to rows selected on the current page' : undefined}
                  style={{ ...bulkActionBtnStyle, opacity: allMatchingSelected ? 0.55 : 1 }}
                  onClick={() => {
                    setBulkCustodianId('');
                    setBulkCustodianOpen(true);
                  }}
                >
                  Assign custodian ({selectedIds.size})
                </button>
              )}
              {canExport && (
                <button
                  type="button"
                  style={bulkActionBtnStyle}
                  onClick={() => {
                    setExportSelectedOnly(true);
                    setExportOpen(true);
                  }}
                >
                  Export selected
                </button>
              )}
              {canUpdate && (
                <button
                  type="button"
                  disabled={allMatchingSelected}
                  title={allMatchingSelected ? 'Bulk soft delete applies to rows selected on the current page' : undefined}
                  onClick={() => {
                    setDeleteReason('');
                    setDeleteTarget({ mode: 'bulk', count: selectedIds.size });
                  }}
                  style={{
                    ...bulkActionBtnStyle,
                    background: '#B91C1C',
                    borderColor: '#DC2626',
                    opacity: allMatchingSelected ? 0.55 : 1,
                  }}
                >
                  Soft delete ({selectedIds.size})
                </button>
              )}
            </>
          )}
          <button
            type="button"
            aria-label="Clear selection"
            onClick={() => {
              setSelectedIds(new Set());
              setAllMatchingSelected(false);
            }}
            style={{
              border: 0,
              background: 'transparent',
              color: '#CBD5E1',
              fontSize: 16,
              cursor: 'pointer',
              padding: '0 4px',
            }}
          >
            ×
          </button>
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
              : 'No matching assets. Try adjusting your search query, category, department, manufacturer, vendor, or branch filter.'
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
              flex: '1 1 680px',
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
                  <tr
                    style={{
                      background: 'var(--c-subtle)',
                      borderBottom: '1px solid var(--c-border)',
                      textAlign: 'left',
                    }}
                  >
                    <th style={{ padding: '10px 12px', width: 34 }}>
                      <input
                        type="checkbox"
                        aria-label="Select all assets on page"
                        checked={allOnPageChecked}
                        onChange={(e) => toggleAllOnPage(e.target.checked)}
                      />
                    </th>
                    <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)' }}>
                      Asset
                    </th>
                    <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)' }}>
                      Category
                    </th>
                    <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)' }}>
                      Branch &amp; Department
                    </th>
                    <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)' }}>
                      Tag
                    </th>
                    <th style={{ padding: '10px 12px', fontSize: 12, color: 'var(--c-text-muted)' }}>
                      {activeView === 'deleted' ? 'Deleted info' : 'Status'}
                    </th>
                    {data?.canViewFinancial && (
                      <th
                        style={{
                          padding: '10px 12px',
                          fontSize: 12,
                          color: 'var(--c-text-muted)',
                          textAlign: 'right',
                        }}
                      >
                        Cost
                      </th>
                    )}
                    <th
                      style={{
                        padding: '10px 12px',
                        fontSize: 12,
                        color: 'var(--c-text-muted)',
                        textAlign: 'right',
                      }}
                    >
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
                        onFocus={(e) => {
                          if (e.target === e.currentTarget) setFocusedId(row.id);
                        }}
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
                              style={{
                                fontWeight: 700,
                                color: 'var(--c-primary)',
                                textDecoration: 'none',
                              }}
                            >
                              {row.assetCode}
                            </Link>
                            <span style={{ fontWeight: 600, color: 'var(--c-text)' }}>
                              {row.name}
                            </span>
                            {(row.serialNumber || row.manufacturerName) && (
                              <span style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
                                {row.manufacturerName ? `${row.manufacturerName}` : ''}
                                {row.manufacturerName && row.serialNumber ? ' · ' : ''}
                                {row.serialNumber ? `SN: ${row.serialNumber}` : ''}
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
                              <span
                                style={{
                                  fontSize: 12,
                                  fontWeight: 600,
                                  color: 'var(--c-danger-fg)',
                                }}
                              >
                                {row.softDelete?.reason || 'Soft deleted'}
                              </span>
                              <span style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
                                {formatShortDate(row.softDelete?.deletedAt)} ·{' '}
                                {row.softDelete?.deletedByName ?? 'Admin'}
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
                                {canCreate && (
                                  <button
                                    type="button"
                                    title={`Add more copies of ${row.name}`}
                                    aria-label={`Add more copies of ${row.assetCode}`}
                                    onClick={() =>
                                      setDuplicateTarget({
                                        id: row.id,
                                        assetCode: row.assetCode,
                                        name: row.name,
                                        locationName: row.location.name,
                                        categoryName: row.category.name,
                                      })
                                    }
                                    style={{
                                      height: 28,
                                      padding: '0 9px',
                                      borderRadius: 'var(--r-sm)',
                                      border: '1px solid #C5D7F7',
                                      background: '#EEF4FF',
                                      color: '#1D4ED8',
                                      fontSize: 12,
                                      fontWeight: 600,
                                      cursor: 'pointer',
                                      whiteSpace: 'nowrap',
                                    }}
                                  >
                                    + Add more
                                  </button>
                                )}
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

          {/* Non-intrusive Quick View Slide-Over Drawer — overlays the list without disturbing full-width table */}
          {focusedAsset && (
            <>
              <div
                aria-hidden="true"
                onClick={() => setFocusedId(null)}
                style={{
                  position: 'fixed',
                  inset: 0,
                  background: 'rgba(11, 27, 63, 0.16)',
                  zIndex: 48,
                }}
              />
              <div
                ref={previewRailRef}
                style={{
                  position: 'fixed',
                  top: 64,
                  right: 0,
                  bottom: 0,
                  width: 'min(420px, 94vw)',
                  zIndex: 50,
                  display: 'flex',
                  flexDirection: 'column',
                }}
              >
                <aside
                  ref={previewCardRef}
                  aria-label="Selected asset preview"
                  data-testid="asset-adjacent-preview"
                  style={{
                    height: '100%',
                    overflowY: 'auto',
                    background: 'var(--c-card)',
                    borderLeft: '3px solid var(--c-primary)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                    boxShadow: '-10px 0 32px rgba(11, 27, 63, 0.16)',
                  }}
                >
                  {/* Preview Header */}
                  <div>
                    <div
                      style={{
                        display: 'flex',
                        justifyContent: 'space-between',
                        alignItems: 'center',
                        gap: 8,
                      }}
                    >
                      <span style={{ fontSize: 12, fontWeight: 700, color: 'var(--c-primary)' }}>
                        Quick View · {focusedAsset.assetCode}
                      </span>
                      <div style={{ display: 'inline-flex', gap: 6, alignItems: 'center' }}>
                        <span
                          style={{
                            padding: '2px 7px',
                            borderRadius: 'var(--r-pill)',
                            background: tagBadgeStyle(focusedAsset.tagState).bg,
                            color: tagBadgeStyle(focusedAsset.tagState).fg,
                            fontSize: 10,
                            fontWeight: 700,
                          }}
                        >
                          {focusedAsset.tagStateLabel}
                        </span>
                        <button
                          type="button"
                          aria-label="Close quick view"
                          onClick={() => setFocusedId(null)}
                          style={{
                            border: '1px solid var(--c-border)',
                            background: 'var(--c-subtle)',
                            color: 'var(--c-text)',
                            borderRadius: 6,
                            width: 26,
                            height: 26,
                            cursor: 'pointer',
                            fontWeight: 700,
                            fontSize: 13,
                            lineHeight: '22px',
                          }}
                        >
                          ×
                        </button>
                      </div>
                    </div>
                    <div style={{ marginTop: 4 }}>
                      <span
                        style={{
                          padding: '2px 7px',
                          borderRadius: 'var(--r-pill)',
                          background: statusBadgeStyle(focusedAsset.status).bg,
                          color: statusBadgeStyle(focusedAsset.status).fg,
                          fontSize: 10,
                          fontWeight: 700,
                        }}
                      >
                        {focusedAsset.statusLabel}
                      </span>
                    </div>
                  <h2 style={{ margin: '6px 0 0', fontFamily: 'var(--font-heading)', fontSize: 15 }}>
                    {focusedAsset.name}
                  </h2>
                </div>

                {/* 4-Tab Bar (Details | Tags | Timeline | Documents) */}
                <div
                  role="tablist"
                  aria-label="Asset preview tabs"
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(4, 1fr)',
                    gap: 4,
                    borderBottom: '1px solid var(--c-border)',
                    paddingBottom: 6,
                  }}
                >
                  {(
                    [
                      { id: 'details', label: 'Details' },
                      { id: 'tags', label: 'Tags' },
                      { id: 'timeline', label: 'Timeline' },
                      { id: 'documents', label: 'Docs' },
                    ] as const
                  ).map((t) => {
                    const active = previewTab === t.id;
                    return (
                      <button
                        key={t.id}
                        type="button"
                        role="tab"
                        aria-selected={active}
                        onClick={() => setPreviewTab(t.id)}
                        style={{
                          border: 0,
                          borderRadius: 'var(--r-sm)',
                          padding: '5px 4px',
                          fontSize: 11,
                          fontWeight: 700,
                          cursor: 'pointer',
                          background: active ? 'var(--c-primary-tint)' : 'transparent',
                          color: active ? 'var(--c-primary)' : 'var(--c-text-muted)',
                        }}
                      >
                        {t.label}
                      </button>
                    );
                  })}
                </div>

                {/* Tab Panel Body (compact scrollable height keeps card aligned with bottom rows) */}
                <div style={{ maxHeight: 280, overflowY: 'auto', paddingRight: 2 }}>
                  {previewTab === 'details' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
                      <dl
                        style={{
                          margin: 0,
                          display: 'grid',
                          gridTemplateColumns: '1fr 1fr',
                          gap: '8px 10px',
                          fontSize: 12,
                        }}
                      >
                        <div>
                          <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>Category</dt>
                          <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                            {focusedAsset.category.name}
                          </dd>
                        </div>
                        <div>
                          <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>Department</dt>
                          <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                            {focusedAsset.location.name}
                          </dd>
                        </div>
                        <div>
                          <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>Branch</dt>
                          <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                            {focusedAsset.branch.name}
                          </dd>
                        </div>
                        <div>
                          <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>Custodian</dt>
                          <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                            {focusedAsset.custodian?.name ?? 'Unassigned'}
                          </dd>
                        </div>
                        <div>
                          <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>
                            Manufacturer
                          </dt>
                          <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                            {focusedAsset.manufacturerName ?? '—'}
                            {focusedAsset.modelName ? ` · ${focusedAsset.modelName}` : ''}
                          </dd>
                        </div>
                        <div>
                          <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>Vendor</dt>
                          <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                            {focusedAsset.vendorName ?? '—'}
                          </dd>
                        </div>
                        <div>
                          <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>Serial No.</dt>
                          <dd style={{ margin: '2px 0 0', fontFamily: 'monospace', fontSize: 11 }}>
                            {focusedAsset.serialNumber ?? '—'}
                          </dd>
                        </div>
                        {data?.canViewFinancial && (
                          <div>
                            <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>
                              Cost / Book
                            </dt>
                            <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                              {formatMoney(focusedAsset.cost, focusedAsset.currency)}
                            </dd>
                          </div>
                        )}
                      </dl>

                      {/* Latest activity snippet */}
                      <div
                        style={{
                          borderTop: '1px solid var(--c-row-divider)',
                          paddingTop: 8,
                        }}
                      >
                        <div
                          style={{
                            display: 'flex',
                            justifyContent: 'space-between',
                            alignItems: 'center',
                            marginBottom: 6,
                          }}
                        >
                          <span
                            style={{
                              fontSize: 11,
                              fontWeight: 700,
                              color: 'var(--c-text-muted)',
                              textTransform: 'uppercase',
                              letterSpacing: '0.03em',
                            }}
                          >
                            Latest activity
                          </span>
                          <button
                            type="button"
                            onClick={() => setPreviewTab('timeline')}
                            style={{
                              border: 0,
                              background: 'transparent',
                              color: 'var(--c-primary)',
                              fontSize: 11,
                              fontWeight: 600,
                              cursor: 'pointer',
                              padding: 0,
                            }}
                          >
                            All events →
                          </button>
                        </div>
                        {detailLoading && !activeDetail ? (
                          <p style={{ margin: 0, fontSize: 11, color: 'var(--c-text-faint)' }}>
                            Loading live timeline…
                          </p>
                        ) : activeDetail && activeDetail.timeline.length > 0 ? (
                          <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
                            {activeDetail.timeline.slice(0, 2).map((ev) => {
                              const st = timelineBadgeStyle(ev.category);
                              return (
                                <div
                                  key={ev.id}
                                  style={{
                                    display: 'flex',
                                    gap: 7,
                                    alignItems: 'flex-start',
                                    fontSize: 11,
                                  }}
                                >
                                  <span
                                    style={{
                                      width: 7,
                                      height: 7,
                                      borderRadius: '50%',
                                      background: st.dot,
                                      marginTop: 4,
                                      flexShrink: 0,
                                    }}
                                  />
                                  <div style={{ minWidth: 0 }}>
                                    <div style={{ fontWeight: 600, color: 'var(--c-text)' }}>
                                      {ev.badge} · {ev.summary}
                                    </div>
                                    <div style={{ color: 'var(--c-text-faint)' }}>
                                      {formatDateTime(ev.occurredAt)}
                                    </div>
                                  </div>
                                </div>
                              );
                            })}
                          </div>
                        ) : (
                          <p style={{ margin: 0, fontSize: 11, color: 'var(--c-text-faint)' }}>
                            Added {formatShortDate(focusedAsset.createdAt)}
                          </p>
                        )}
                      </div>
                    </div>
                  )}

                  {previewTab === 'tags' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
                      <div
                        style={{
                          padding: 8,
                          borderRadius: 'var(--r-sm)',
                          background: 'var(--c-subtle)',
                          border: '1px solid var(--c-border)',
                        }}
                      >
                        <div style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
                          Active UHF RFID EPC
                        </div>
                        <div
                          style={{
                            marginTop: 2,
                            fontFamily: 'monospace',
                            fontSize: 11,
                            fontWeight: 700,
                            wordBreak: 'break-all',
                          }}
                        >
                          {focusedAsset.currentEpc ?? 'Not bound yet'}
                        </div>
                      </div>

                      {activeDetail && activeDetail.tags.length > 0 ? (
                        activeDetail.tags.slice(0, 3).map((tag) => (
                          <div
                            key={tag.id}
                            style={{
                              padding: 8,
                              borderRadius: 'var(--r-sm)',
                              border: '1px solid var(--c-row-divider)',
                              fontSize: 11,
                            }}
                          >
                            <div style={{ fontWeight: 700, color: 'var(--c-text)' }}>
                              {tag.tagTypeName ?? 'UHF RFID'} · {tag.state}
                            </div>
                            {tag.tid && (
                              <div style={{ fontFamily: 'monospace', color: 'var(--c-text-muted)' }}>
                                TID: {tag.tid}
                              </div>
                            )}
                            <div style={{ color: 'var(--c-text-faint)', marginTop: 2 }}>
                              Bound {formatShortDate(tag.boundAt)}
                              {tag.deviceName ? ` via ${tag.deviceName}` : ''}
                            </div>
                          </div>
                        ))
                      ) : (
                        <p style={{ margin: 0, fontSize: 11, color: 'var(--c-text-muted)' }}>
                          No bound RFID tag records yet. Print a ZPL label and bind it on a Chainway
                          handheld.
                        </p>
                      )}

                      <div
                        style={{
                          padding: 8,
                          borderRadius: 'var(--r-sm)',
                          background: 'var(--c-primary-tint)',
                          color: 'var(--c-text-muted)',
                          fontSize: 11,
                        }}
                      >
                        RFID tag encoding &amp; binding happen only on Chainway handhelds. Web Admin
                        generates ZPL label batches for printing.
                      </div>
                    </div>
                  )}

                  {previewTab === 'timeline' && (
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 8, fontSize: 12 }}>
                      {detailLoading && !activeDetail ? (
                        <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
                          Loading timeline from PostgreSQL…
                        </p>
                      ) : activeDetail && activeDetail.timeline.length > 0 ? (
                        activeDetail.timeline.slice(0, 8).map((ev) => {
                          const st = timelineBadgeStyle(ev.category);
                          return (
                            <div
                              key={ev.id}
                              style={{
                                display: 'flex',
                                gap: 8,
                                paddingBottom: 8,
                                borderBottom: '1px solid var(--c-row-divider)',
                              }}
                            >
                              <span
                                style={{
                                  width: 8,
                                  height: 8,
                                  borderRadius: '50%',
                                  background: st.dot,
                                  marginTop: 5,
                                  flexShrink: 0,
                                }}
                              />
                              <div style={{ minWidth: 0, flex: 1 }}>
                                <div style={{ display: 'flex', gap: 6, alignItems: 'center', flexWrap: 'wrap' }}>
                                  <span
                                    style={{
                                      padding: '1px 6px',
                                      borderRadius: 'var(--r-pill)',
                                      background: st.bg,
                                      color: st.fg,
                                      fontSize: 10,
                                      fontWeight: 700,
                                    }}
                                  >
                                    {ev.badge}
                                  </span>
                                  <span style={{ fontSize: 10, color: 'var(--c-text-faint)' }}>
                                    {formatDateTime(ev.occurredAt)}
                                  </span>
                                </div>
                                <div style={{ marginTop: 3, fontWeight: 600, fontSize: 11 }}>
                                  {ev.summary}
                                </div>
                                {ev.changes && ev.changes.length > 0 && (
                                  <div style={{ marginTop: 4, display: 'flex', flexDirection: 'column', gap: 2 }}>
                                    {ev.changes.slice(0, 3).map((ch, idx) => (
                                      <div key={idx} style={{ fontSize: 10, color: 'var(--c-text-muted)' }}>
                                        <strong>{ch.label}:</strong> {ch.from ?? '—'} → {ch.to ?? '—'}
                                      </div>
                                    ))}
                                  </div>
                                )}
                              </div>
                            </div>
                          );
                        })
                      ) : (
                        <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
                          No timeline events yet.
                        </p>
                      )}
                    </div>
                  )}

                  {previewTab === 'documents' && (
                    <dl
                      style={{
                        margin: 0,
                        display: 'grid',
                        gridTemplateColumns: '1fr 1fr',
                        gap: '8px 10px',
                        fontSize: 12,
                      }}
                    >
                      <div>
                        <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>PO Number</dt>
                        <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                          {activeDetail?.poNumber ?? '—'}
                        </dd>
                      </div>
                      <div>
                        <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>Invoice No.</dt>
                        <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                          {activeDetail?.invoiceNumber ?? '—'}
                        </dd>
                      </div>
                      <div>
                        <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>Vendor</dt>
                        <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                          {activeDetail?.vendorName ?? focusedAsset.vendorName ?? '—'}
                        </dd>
                      </div>
                      <div>
                        <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>Purchase date</dt>
                        <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                          {formatShortDate(activeDetail?.purchaseDate ?? focusedAsset.purchaseDate)}
                        </dd>
                      </div>
                      <div>
                        <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>Warranty end</dt>
                        <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                          {formatShortDate(activeDetail?.warrantyEnd ?? focusedAsset.warrantyEnd)}
                        </dd>
                      </div>
                      <div>
                        <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>AMC end</dt>
                        <dd style={{ margin: '2px 0 0', fontWeight: 600 }}>
                          {formatShortDate(activeDetail?.amcEnd)}
                        </dd>
                      </div>
                      <div style={{ gridColumn: '1 / -1' }}>
                        <dt style={{ color: 'var(--c-text-faint)', fontSize: 11 }}>Barcode / QR</dt>
                        <dd style={{ margin: '2px 0 0', fontFamily: 'monospace', fontSize: 11 }}>
                          {focusedAsset.barcodeValue}
                        </dd>
                      </div>
                    </dl>
                  )}
                </div>

                {/* Preview Footer Actions */}
                <div style={{ display: 'flex', flexDirection: 'column', gap: 6, paddingTop: 4 }}>
                  <Button to={`/assets/${focusedAsset.id}`} variant="primary">
                    Open full record
                  </Button>
                  <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 6 }}>
                    {focusedAsset.isActive ? (
                      <>
                        {canUpdate && (
                          <Button to={`/assets/${focusedAsset.id}/edit`} variant="secondary">
                            Edit asset
                          </Button>
                        )}
                        <Button
                          to={`/tags/print?asset=${encodeURIComponent(focusedAsset.assetCode)}`}
                          variant="secondary"
                        >
                          Print tag
                        </Button>
                      </>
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
                </div>
              </aside>
            </div>
            </>
          )}
        </div>
      )}

      {/* Bulk Edit Fields Modal */}
      <ModalWindow
        open={bulkEditOpen}
        onClose={() => {
          if (!mutating) setBulkEditOpen(false);
        }}
        module="assets"
        title={`Bulk edit ${selectedIds.size} asset(s)`}
        subtitle="Leave a field unchanged to keep each asset's current value."
        width={480}
        footer={
          <>
            <Button variant="secondary" disabled={mutating} onClick={() => setBulkEditOpen(false)}>
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={mutating || (!bulkStatus && !bulkCondition && !bulkLocationId)}
              onClick={() => void handleBulkEditSubmit()}
            >
              {mutating ? 'Saving…' : 'Apply changes'}
            </Button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Status
            <select
              value={bulkStatus}
              onChange={(e) => setBulkStatus(e.target.value)}
              style={{
                height: 38,
                padding: '0 10px',
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-border-input)',
                background: 'var(--c-card)',
                fontSize: 13,
              }}
            >
              <option value="">Keep existing status</option>
              {DEFAULT_STATUSES.filter((s) => s.value === 'in_use' || s.value === 'in_store').map((s) => (
                <option key={s.value} value={s.value}>
                  {s.label}
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Condition
            <select
              value={bulkCondition}
              onChange={(e) => setBulkCondition(e.target.value)}
              style={{
                height: 38,
                padding: '0 10px',
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-border-input)',
                background: 'var(--c-card)',
                fontSize: 13,
              }}
            >
              <option value="">Keep existing condition</option>
              {CONDITION_OPTIONS.map((c) => (
                <option key={c} value={c}>
                  {c}
                </option>
              ))}
            </select>
          </label>

          <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
            Move to Department / Location
            <select
              value={bulkLocationId}
              onChange={(e) => setBulkLocationId(e.target.value)}
              style={{
                height: 38,
                padding: '0 10px',
                borderRadius: 'var(--r-md)',
                border: '1px solid var(--c-border-input)',
                background: 'var(--c-card)',
                fontSize: 13,
              }}
            >
              <option value="">Keep existing department / location</option>
              {(lookups?.locations ?? []).map((loc) => (
                <option key={loc.id} value={loc.id}>
                  {loc.name} ({loc.code})
                </option>
              ))}
            </select>
          </label>
        </div>
      </ModalWindow>

      {/* Bulk Assign Custodian Modal */}
      <ModalWindow
        open={bulkCustodianOpen}
        onClose={() => {
          if (!mutating) setBulkCustodianOpen(false);
        }}
        module="assets"
        title={`Assign custodian to ${selectedIds.size} asset(s)`}
        subtitle="Updates custodian assignment live in PostgreSQL and logs the change."
        width={460}
        footer={
          <>
            <Button
              variant="secondary"
              disabled={mutating}
              onClick={() => setBulkCustodianOpen(false)}
            >
              Cancel
            </Button>
            <Button
              variant="primary"
              disabled={mutating || !bulkCustodianId}
              onClick={() => void handleBulkCustodianSubmit()}
            >
              {mutating ? 'Assigning…' : 'Assign custodian'}
            </Button>
          </>
        }
      >
        <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
          Employee custodian
          <select
            value={bulkCustodianId}
            onChange={(e) => setBulkCustodianId(e.target.value)}
            style={{
              height: 40,
              padding: '0 10px',
              borderRadius: 'var(--r-md)',
              border: '1px solid var(--c-border-input)',
              background: 'var(--c-card)',
              fontSize: 13,
            }}
          >
            <option value="">Select employee…</option>
            <option value="__unassign__">— Unassign custodian —</option>
            {(lookups?.employees ?? []).map((e) => (
              <option key={e.id} value={e.id}>
                {e.name} ({e.code})
                {e.jobTitle ? ` · ${e.jobTitle}` : ''}
              </option>
            ))}
          </select>
        </label>
      </ModalWindow>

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
            <Button
              variant="primary"
              disabled={exporting}
              onClick={() => void handleExportSubmit()}
            >
              {exporting ? 'Exporting…' : `Download ${exportFormat.toUpperCase()}`}
            </Button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          <fieldset
            style={{
              margin: 0,
              padding: 0,
              border: 0,
              display: 'flex',
              flexDirection: 'column',
              gap: 8,
            }}
          >
            <legend style={{ fontSize: 13, fontWeight: 700, marginBottom: 6 }}>File format</legend>
            <label
              style={{
                display: 'flex',
                gap: 10,
                padding: 10,
                borderRadius: 'var(--r-md)',
                border:
                  exportFormat === 'csv'
                    ? '2px solid var(--c-primary)'
                    : '1px solid var(--c-border-input)',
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
                border:
                  exportFormat === 'pdf'
                    ? '2px solid var(--c-primary)'
                    : '1px solid var(--c-border-input)',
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
                <strong style={{ display: 'block', fontSize: 13 }}>
                  Formatted Register PDF (.pdf)
                </strong>
                <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                  A4 Landscape formatted table (up to 500 matching rows)
                </span>
              </span>
            </label>
          </fieldset>

          {selectedIds.size > 0 && !allMatchingSelected && (
            <label
              style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, fontWeight: 600 }}
            >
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

      <AddCopiesModal
        open={!!duplicateTarget}
        source={duplicateTarget}
        onClose={() => setDuplicateTarget(null)}
        onSuccess={(res) => {
          const codes = res.created.slice(0, 5).map((r) => r.assetCode).join(', ');
          const extra = res.created.length > 5 ? ` +${res.created.length - 5} more` : '';
          showToast(
            `Added ${res.count} cop${res.count === 1 ? 'y' : 'ies'} of ${res.sourceName}: ${codes}${extra}`,
          );
          void loadAssets();
        }}
      />
    </AppShell>
  );
}
