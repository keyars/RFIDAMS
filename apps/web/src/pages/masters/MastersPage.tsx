import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useLocation, useNavigate, useParams } from 'react-router-dom';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { CardSkeleton } from '../../components/feedback/Skeleton';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { EmptyState } from '../../components/feedback/EmptyState';
import { useAuth } from '../../context/AuthContext';
import { useJobs } from '../../context/JobsContext';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import {
  formatBookValueCompact,
  slugifyFieldKey,
  type CategoryMasterItem,
  type CostCentreMasterItem,
  type CustomFieldDef,
  type EmployeeMasterItem,
  type GlAccountMasterItem,
  type LookupListGroup,
  type ManufacturerMasterItem,
  type MasterImportCommitResponse,
  type MasterImportPreviewResponse,
  type MasterSlug,
  type MastersSummaryResponse,
  type ModelMasterItem,
  type SubCategoryMasterItem,
  type TagTypeMasterItem,
  type VendorMasterItem,
} from './mastersApi';

const DEFAULT_LISTS: Array<{ slug: MasterSlug; name: string; singular: string }> = [
  { slug: 'categories', name: 'Categories', singular: 'category' },
  { slug: 'sub-categories', name: 'Sub-categories', singular: 'sub-category' },
  { slug: 'manufacturers', name: 'Manufacturers', singular: 'manufacturer' },
  { slug: 'models', name: 'Models', singular: 'model' },
  { slug: 'vendors', name: 'Vendors', singular: 'vendor' },
  { slug: 'general-ledgers', name: 'General ledgers', singular: 'GL account' },
  { slug: 'cost-centres', name: 'Cost centres', singular: 'cost centre' },
  { slug: 'employees', name: 'Employees', singular: 'employee' },
  { slug: 'custom-fields', name: 'Custom fields', singular: 'field' },
  { slug: 'lookup-lists', name: 'Lookup lists', singular: 'value' },
  { slug: 'tag-types', name: 'Tag types', singular: 'tag type' },
];

const CHIP_COLORS: Record<string, [string, string]> = {
  Active: ['#E7F6EC', '#126B34'],
  Inactive: ['#EEF1F6', '#3B4A63'],
  Yes: ['#E7F6EC', '#126B34'],
  No: ['#EEF1F6', '#3B4A63'],
  Asset: ['#E6F3FB', '#035C8F'],
  'Accum. depreciation': ['#F1ECFE', '#5B21B6'],
  Expense: ['#FFF0E6', '#9A3A06'],
  Disposal: ['#FDECEC', '#A61B1B'],
  Override: ['#FFF4E0', '#8A4B00'],
  Inherit: ['#EEF1F6', '#3B4A63'],
  'Left company': ['#FDECEC', '#A61B1B'],
};

const FIELD_TYPE_OPTIONS: Array<{ value: CustomFieldDef['fieldType']; label: string }> = [
  { value: 'text', label: 'Text' },
  { value: 'number', label: 'Number' },
  { value: 'date', label: 'Date' },
  { value: 'dropdown', label: 'Dropdown' },
  { value: 'boolean', label: 'Yes / No' },
  { value: 'file', label: 'File' },
];

const SURFACE_OPTIONS: Array<{ value: TagTypeMasterItem['surface']; label: string }> = [
  { value: 'on_metal', label: 'Metal (on-metal)' },
  { value: 'label', label: 'Paper / plastic label' },
  { value: 'hard_tag', label: 'Hard tag (screw-mount)' },
  { value: 'cable_tie', label: 'Cable-tie' },
  { value: 'laundry', label: 'Laundry / textile' },
  { value: 'high_temp', label: 'High-temp / autoclave' },
  { value: 'other', label: 'Other' },
];

const GL_TYPE_OPTIONS: Array<{ value: GlAccountMasterItem['type']; label: string }> = [
  { value: 'asset', label: 'Asset' },
  { value: 'accumulated_depreciation', label: 'Accum. depreciation' },
  { value: 'depreciation_expense', label: 'Expense' },
  { value: 'disposal', label: 'Disposal' },
];

const PAYMENT_TERMS_OPTIONS = ['Net 15', 'Net 30', 'Net 45', 'Net 60', 'Net 90', 'Due on receipt'];

const inputStyle: React.CSSProperties = {
  height: 38,
  padding: '0 10px',
  border: '1px solid var(--c-border-input)',
  borderRadius: 9,
  font: '400 13px var(--font-body)',
  color: 'var(--c-text)',
  background: 'var(--c-card)',
};

const selectStyle: React.CSSProperties = {
  height: 38,
  padding: '0 8px',
  border: '1px solid var(--c-border-input)',
  borderRadius: 9,
  font: '400 13px var(--font-body)',
  color: 'var(--c-text)',
  background: 'var(--c-card)',
};

type AnyMasterItem = Record<string, unknown> & { id: string; isActive?: boolean; version?: number };

export function MastersPage() {
  const { list: routeSlug } = useParams<{ list?: string }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const { enqueueJob } = useJobs();

  const activeSlug: MasterSlug = useMemo(() => {
    const found = DEFAULT_LISTS.find((l) => l.slug === routeSlug);
    return found ? found.slug : 'categories';
  }, [routeSlug]);

  const [summary, setSummary] = useState<MastersSummaryResponse | null>(null);
  const [items, setItems] = useState<AnyMasterItem[]>([]);
  const [total, setTotal] = useState(0);
  const [page, setPage] = useState(1);
  const [totalPages, setTotalPages] = useState(1);

  // A search from the top bar arrives as ?q=
  const routeLocation = useLocation();
  const urlQ = new URLSearchParams(routeLocation.search).get('q') ?? '';
  const [searchInput, setSearchInput] = useState(urlQ);
  const [debouncedQ, setDebouncedQ] = useState(urlQ.trim());
  // A new search from the top bar while this page is open
  useEffect(() => { if (urlQ) setSearchInput(urlQ); }, [urlQ]);
  const [statusFilter, setStatusFilter] = useState<'active' | 'inactive' | 'all'>('active');

  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [feedback, setFeedback] = useState<string | null>(null);
  const [panelError, setPanelError] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);
  const [exporting, setExporting] = useState(false);
  const [listCanManage, setListCanManage] = useState<boolean | null>(null);

  // Selection & Create/Edit right drawer state
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [isCreating, setIsCreating] = useState(false);
  const [editPanelOpen, setEditPanelOpen] = useState(true);
  const [formState, setFormState] = useState<Record<string, unknown>>({});

  // Lookup value inline add state
  const [newLookupCode, setNewLookupCode] = useState('');
  const [newLookupLabel, setNewLookupLabel] = useState('');

  // Custom field modal state
  const [cfModal, setCfModal] = useState<
    | null
    | {
        mode: 'create' | 'edit';
        id?: string;
        scopeType: 'category' | 'sub_category';
        scopeId: string;
        scopeName: string;
        isActive?: boolean;
        version?: number;
      }
  >(null);
  const [cfLabel, setCfLabel] = useState('');
  const [cfKey, setCfKey] = useState('');
  const [cfKeyTouched, setCfKeyTouched] = useState(false);
  const [cfType, setCfType] = useState<CustomFieldDef['fieldType']>('text');
  const [cfOptions, setCfOptions] = useState<string[]>([]);
  const [cfNewOption, setCfNewOption] = useState('');
  const [cfMandatory, setCfMandatory] = useState(false);
  const [cfMobile, setCfMobile] = useState(true);
  const [cfError, setCfError] = useState<string | null>(null);

  // Import CSV modal state
  const [importOpen, setImportOpen] = useState(false);
  const [importFileName, setImportFileName] = useState('masters_import.csv');
  const [importCsvText, setImportCsvText] = useState('');
  const [importSkipErrors, setImportSkipErrors] = useState(true);
  const [importPreview, setImportPreview] = useState<MasterImportPreviewResponse | null>(null);
  const [importCommitted, setImportCommitted] = useState<MasterImportCommitResponse | null>(null);
  const [revertKeyInput, setRevertKeyInput] = useState('');
  const [importRevertedCount, setImportRevertedCount] = useState<number | null>(null);
  const [importError, setImportError] = useState<string | null>(null);

  const listSeqRef = useRef(0);
  const feedbackTimerRef = useRef<number | null>(null);
  const summaryRef = useRef(summary);
  summaryRef.current = summary;
  const isCreatingRef = useRef(isCreating);
  isCreatingRef.current = isCreating;
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const prevSlugRef = useRef<MasterSlug>(activeSlug);

  const canManage =
    listCanManage ?? summary?.canManage ?? (hasPermission('manage_masters') || hasPermission('master.manage'));
  const canViewFinancial =
    summary?.canViewFinancial ??
    (hasPermission('view_financial') || hasPermission('asset.view_financial'));

  const activeMeta = useMemo(() => {
    const live = summary?.lists.find((l) => l.slug === activeSlug);
    const fallback = DEFAULT_LISTS.find((l) => l.slug === activeSlug) ?? DEFAULT_LISTS[0];
    return {
      slug: activeSlug,
      name: live?.name ?? fallback.name,
      singular: live?.singular ?? fallback.singular,
      activeCount: live?.activeCount ?? 0,
    };
  }, [summary, activeSlug]);

  useEffect(() => {
    return () => {
      if (feedbackTimerRef.current !== null) {
        window.clearTimeout(feedbackTimerRef.current);
      }
    };
  }, []);

  function showFeedback(msg: string) {
    if (feedbackTimerRef.current !== null) {
      window.clearTimeout(feedbackTimerRef.current);
    }
    setFeedback(msg);
    feedbackTimerRef.current = window.setTimeout(() => {
      setFeedback(null);
      feedbackTimerRef.current = null;
    }, 5000);
  }

  // Reset tab-scoped state when switching master tabs
  useEffect(() => {
    if (prevSlugRef.current === activeSlug) return;
    prevSlugRef.current = activeSlug;
    setItems([]);
    setLoading(true);
    setSearchInput('');
    setDebouncedQ('');
    setPage(1);
    setIsCreating(false);
    setSelectedId(null);
    setPanelError(null);
    setError(null);
    setStatusFilter('active');
    setEditPanelOpen(true);
    setListCanManage(null);
  }, [activeSlug]);

  // Debounce search
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQ(searchInput.trim());
      setPage(1);
    }, 200);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  const loadSummary = useCallback(async () => {
    try {
      const res = await apiFetch('/api/masters/summary');
      if (!res.ok) return;
      const json = (await res.json()) as MastersSummaryResponse;
      setSummary(json);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
    }
  }, []);

  useEffect(() => {
    void loadSummary();
  }, [loadSummary]);

  const populateFormFromItem = useCallback((slug: MasterSlug, item: AnyMasterItem | null) => {
    setPanelError(null);
    const currentSummary = summaryRef.current;
    if (!item) {
      if (slug === 'categories') {
        setFormState({
          code: '',
          name: '',
          colour: '#CA8A04',
          defaultDepreciationMethod: 'straight_line',
          defaultUsefulLifeMonths: '36',
          defaultSalvagePct: '',
          defaultGlAccountId: currentSummary?.lookups.glAccounts?.[0]?.id ?? '',
          defaultTagTypeId: currentSummary?.lookups.tagTypes[0]?.id ?? '',
          defaultAuditFrequencyDays: '30',
        });
      } else if (slug === 'sub-categories') {
        setFormState({
          categoryId: currentSummary?.lookups.categories[0]?.id ?? '',
          code: '',
          name: '',
          depreciationMethod: '',
          usefulLifeMonths: '',
          salvagePct: '',
          glAccountId: '',
          tagTypeId: '',
          auditFrequencyDays: '',
        });
      } else if (slug === 'manufacturers') {
        setFormState({ name: '', country: 'AE', website: '', supportEmail: '', supportPhone: '', supportPortal: '' });
      } else if (slug === 'models') {
        setFormState({
          manufacturerId: currentSummary?.lookups.manufacturers[0]?.id ?? '',
          name: '',
          categoryId: currentSummary?.lookups.categories[0]?.id ?? '',
          specsText: '',
        });
      } else if (slug === 'vendors') {
        setFormState({
          code: '',
          name: '',
          contactPerson: '',
          contactEmail: '',
          contactPhone: '',
          taxNumber: '',
          paymentTerms: 'Net 30',
          isServiceProvider: false,
          notes: '',
        });
      } else if (slug === 'general-ledgers') {
        setFormState({ code: '', name: '', type: 'asset', externalRef: '' });
      } else if (slug === 'cost-centres') {
        setFormState({ code: '', name: '' });
      } else if (slug === 'employees') {
        setFormState({
          employeeCode: '',
          fullName: '',
          branchId: currentSummary?.lookups.branches[0]?.id ?? '',
          departmentLocationId: '',
          jobTitle: '',
          email: '',
          phone: '',
          badgeValue: '',
          leftOn: '',
        });
      } else if (slug === 'tag-types') {
        setFormState({
          code: '',
          name: '',
          surface: 'on_metal',
          widthMm: '50',
          heightMm: '20',
          chip: 'Impinj M781',
          epcBits: '96',
          userMemoryBits: '',
          supportsLock: true,
          notes: '',
        });
      } else {
        setFormState({});
      }
      return;
    }

    if (slug === 'categories') {
      const c = item as unknown as CategoryMasterItem;
      setFormState({
        code: c.code,
        name: c.name,
        colour: c.colour ?? '#CA8A04',
        defaultDepreciationMethod: c.defaultDepreciationMethod,
        defaultUsefulLifeMonths: c.defaultUsefulLifeMonths ? String(c.defaultUsefulLifeMonths) : '',
        defaultSalvagePct:
          c.defaultSalvagePct !== null && c.defaultSalvagePct !== undefined ? String(c.defaultSalvagePct) : '',
        defaultGlAccountId: c.defaultGlAccountId ?? '',
        defaultTagTypeId: c.defaultTagTypeId ?? '',
        defaultAuditFrequencyDays: c.defaultAuditFrequencyDays ? String(c.defaultAuditFrequencyDays) : '',
      });
    } else if (slug === 'sub-categories') {
      const s = item as unknown as SubCategoryMasterItem;
      setFormState({
        categoryId: s.categoryId,
        code: s.code,
        name: s.name,
        depreciationMethod: s.depreciationMethod ?? '',
        usefulLifeMonths: s.usefulLifeMonths ? String(s.usefulLifeMonths) : '',
        salvagePct: s.salvagePct !== null && s.salvagePct !== undefined ? String(s.salvagePct) : '',
        glAccountId: s.glAccountId ?? '',
        tagTypeId: s.tagTypeId ?? '',
        auditFrequencyDays: s.auditFrequencyDays ? String(s.auditFrequencyDays) : '',
      });
    } else if (slug === 'manufacturers') {
      const m = item as unknown as ManufacturerMasterItem;
      setFormState({
        name: m.name,
        country: m.country ?? '',
        website: m.website ?? '',
        supportEmail: m.supportEmail ?? '',
        supportPhone: m.supportPhone ?? '',
        supportPortal: m.supportPortal ?? '',
      });
    } else if (slug === 'models') {
      const m = item as unknown as ModelMasterItem;
      setFormState({
        manufacturerId: m.manufacturerId,
        name: m.name,
        categoryId: m.categoryId ?? '',
        specsText: m.specsText ?? '',
      });
    } else if (slug === 'vendors') {
      const v = item as unknown as VendorMasterItem;
      setFormState({
        code: v.code,
        name: v.name,
        contactPerson: v.contactPerson ?? '',
        contactEmail: v.contactEmail ?? '',
        contactPhone: v.contactPhone ?? '',
        taxNumber: v.taxNumber ?? '',
        paymentTerms: v.paymentTerms ?? '',
        isServiceProvider: v.isServiceProvider,
        notes: v.notes ?? '',
      });
    } else if (slug === 'general-ledgers') {
      const g = item as unknown as GlAccountMasterItem;
      setFormState({
        code: g.code,
        name: g.name,
        type: g.type,
        externalRef: g.externalRef ?? '',
      });
    } else if (slug === 'cost-centres') {
      const cc = item as unknown as CostCentreMasterItem;
      setFormState({ code: cc.code, name: cc.name });
    } else if (slug === 'employees') {
      const e = item as unknown as EmployeeMasterItem;
      setFormState({
        employeeCode: e.employeeCode,
        fullName: e.fullName,
        branchId: e.branchId ?? '',
        departmentLocationId: e.departmentLocationId ?? '',
        jobTitle: e.jobTitle ?? '',
        email: e.email ?? '',
        phone: e.phone ?? '',
        badgeValue: e.badgeValue ?? '',
        leftOn: e.leftOn ?? '',
      });
    } else if (slug === 'tag-types') {
      const t = item as unknown as TagTypeMasterItem;
      setFormState({
        code: t.code,
        name: t.name,
        surface: t.surface,
        widthMm: String(t.widthMm),
        heightMm: String(t.heightMm),
        chip: t.chip ?? '',
        epcBits: String(t.epcBits),
        userMemoryBits:
          t.userMemoryBits !== null && t.userMemoryBits !== undefined ? String(t.userMemoryBits) : '',
        supportsLock: t.supportsLock,
        notes: t.notes ?? '',
      });
    } else {
      setFormState({});
    }
  }, []);

  const loadList = useCallback(
    async (signal?: AbortSignal) => {
      const seq = ++listSeqRef.current;
      setLoading(true);
      setError(null);
      try {
        const qs = new URLSearchParams();
        qs.set('status', statusFilter);
        if (debouncedQ) qs.set('q', debouncedQ);
        if (activeSlug === 'employees') {
          qs.set('page', String(page));
          qs.set('pageSize', '25');
        }

        const res = await apiFetch(`/api/masters/${activeSlug}?${qs.toString()}`, { signal });
        if (!res.ok) {
          const b = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(b.error || `Failed to load ${activeSlug}.`);
        }
        const json = (await res.json()) as {
          items: AnyMasterItem[];
          total: number;
          totalPages?: number;
          canManage?: boolean;
        };
        if (seq !== listSeqRef.current) return;
        setItems(json.items);
        setTotal(json.total);
        setTotalPages(json.totalPages ?? 1);
        if (typeof json.canManage === 'boolean') {
          setListCanManage(json.canManage);
        }

        if (!isCreatingRef.current) {
          const prevId = selectedIdRef.current;
          const match = prevId ? json.items.find((i) => i.id === prevId) : null;
          const nextItem = match ?? json.items[0] ?? null;
          setSelectedId(nextItem?.id ?? null);
          populateFormFromItem(activeSlug, nextItem);
        }
      } catch (err) {
        if (err instanceof SessionExpiredError) return;
        if ((err as DOMException)?.name === 'AbortError') return;
        if (seq === listSeqRef.current) {
          setError((err as Error).message || 'Could not load master records.');
        }
      } finally {
        if (seq === listSeqRef.current) setLoading(false);
      }
    },
    [activeSlug, statusFilter, debouncedQ, page],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadList(controller.signal);
    return () => controller.abort();
  }, [loadList]);

  const selectedItem = useMemo(
    () => (isCreating ? null : items.find((i) => i.id === selectedId) ?? null),
    [items, selectedId, isCreating],
  );

  // Keep the side panel level with the row that was clicked
  const [panelOffsetY, setPanelOffsetY] = useState(0);
  const railRef = useRef<HTMLDivElement | null>(null);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const tableCardRef = useRef<HTMLElement | null>(null);
  const alignPanel = useCallback(() => {
    const rail = railRef.current;
    const panel = panelRef.current;
    const card = tableCardRef.current;
    if (!rail || !panel || !card || isCreating || !selectedId) return setPanelOffsetY(0);
    const index = items.findIndex((i) => i.id === selectedId);
    const row = card.querySelectorAll('tbody tr')[index] as HTMLElement | undefined;
    if (index < 0 || !row) return setPanelOffsetY(0);
    const railRect = rail.getBoundingClientRect();
    const cardRect = card.getBoundingClientRect();
    // Wrapped below the table on a narrow screen: nothing to line up with
    if (railRect.left <= cardRect.left + 100) return setPanelOffsetY(0);
    // Counted from the first row, so the table's own header and search bar do not leave a gap above the panel:
    // the first row's panel starts at the top, later rows step down by their distance from the first row.
    const firstRow = card.querySelector('tbody tr') as HTMLElement | null;
    const lead = firstRow ? firstRow.getBoundingClientRect().top - railRect.top : 0;
    const raw = row.getBoundingClientRect().top - railRect.top - lead;
    // Level with the row, but never hanging below the table (no empty gap above it, no running off the page)
    const max = Math.max(0, card.offsetHeight - panel.offsetHeight);
    setPanelOffsetY(Math.max(0, Math.min(Math.round(raw), max)));
  }, [items, selectedId, isCreating]);
  useEffect(() => {
    const raf = window.requestAnimationFrame(alignPanel);
    window.addEventListener('resize', alignPanel);
    const panel = panelRef.current;
    const watch = panel && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(alignPanel) : null;
    if (panel && watch) watch.observe(panel);
    return () => {
      window.cancelAnimationFrame(raf);
      window.removeEventListener('resize', alignPanel);
      watch?.disconnect();
    };
  }, [alignPanel, editPanelOpen, activeSlug, loading]);
  // After choosing a row, make sure the whole panel can be seen
  useEffect(() => {
    if (!selectedId || isCreating || !editPanelOpen) return;
    const t = window.setTimeout(() => panelRef.current?.scrollIntoView({ block: 'nearest', behavior: 'smooth' }), 220);
    return () => window.clearTimeout(t);
  }, [selectedId, isCreating, editPanelOpen]);

  function handleSelectRow(item: AnyMasterItem) {
    setIsCreating(false);
    setSelectedId(item.id);
    populateFormFromItem(activeSlug, item);
    setEditPanelOpen(true);
  }

  function handleStartCreate() {
    if (activeSlug === 'custom-fields') {
      const defaultCat = summary?.lookups.categories[0];
      if (!defaultCat) return;
      openCustomFieldModal('create', 'category', defaultCat.id, defaultCat.name);
      return;
    }
    if (activeSlug === 'lookup-lists') {
      setEditPanelOpen(true);
      setNewLookupCode('');
      setNewLookupLabel('');
      return;
    }
    setIsCreating(true);
    setSelectedId(null);
    populateFormFromItem(activeSlug, null);
    setEditPanelOpen(true);
  }

  function openCustomFieldModal(
    mode: 'create' | 'edit',
    scopeType: 'category' | 'sub_category',
    scopeId: string,
    scopeName: string,
    existing?: CustomFieldDef,
  ) {
    setCfError(null);
    setCfModal({
      mode,
      id: existing?.id,
      scopeType,
      scopeId,
      scopeName,
      isActive: existing?.isActive ?? true,
      version: existing?.version,
    });
    if (existing) {
      setCfLabel(existing.label);
      setCfKey(existing.key);
      setCfKeyTouched(true);
      setCfType(existing.fieldType);
      setCfOptions(existing.options ?? []);
      setCfMandatory(existing.isMandatory);
      setCfMobile(existing.showOnMobile);
    } else {
      setCfLabel('');
      setCfKey('');
      setCfKeyTouched(false);
      setCfType('text');
      setCfOptions([]);
      setCfMandatory(false);
      setCfMobile(true);
    }
    setCfNewOption('');
  }

  function addCfOption() {
    const trimmed = cfNewOption.trim();
    if (!trimmed) return;
    setCfOptions((prev) =>
      prev.some((o) => o.toLowerCase() === trimmed.toLowerCase()) ? prev : [...prev, trimmed],
    );
    setCfNewOption('');
  }

  async function handleSaveRecord() {
    setPanelError(null);
    setMutating(true);
    try {
      const f = formState;
      let payload: Record<string, unknown> = {};

      if (activeSlug === 'categories') {
        payload = {
          code: String(f.code ?? '').trim(),
          name: String(f.name ?? '').trim(),
          colour: String(f.colour ?? '#CA8A04').trim() || '#CA8A04',
          defaultDepreciationMethod: f.defaultDepreciationMethod || 'none',
          defaultUsefulLifeMonths: f.defaultUsefulLifeMonths ? Number(f.defaultUsefulLifeMonths) : null,
          defaultSalvagePct:
            f.defaultSalvagePct !== '' && f.defaultSalvagePct !== undefined && f.defaultSalvagePct !== null
              ? Number(f.defaultSalvagePct)
              : null,
          defaultGlAccountId: f.defaultGlAccountId || null,
          defaultTagTypeId: f.defaultTagTypeId || null,
          defaultAuditFrequencyDays: f.defaultAuditFrequencyDays ? Number(f.defaultAuditFrequencyDays) : null,
        };
      } else if (activeSlug === 'sub-categories') {
        payload = {
          categoryId: f.categoryId,
          code: String(f.code ?? '').trim(),
          name: String(f.name ?? '').trim(),
          depreciationMethod: f.depreciationMethod || null,
          usefulLifeMonths: f.usefulLifeMonths ? Number(f.usefulLifeMonths) : null,
          salvagePct:
            f.salvagePct !== '' && f.salvagePct !== undefined && f.salvagePct !== null ? Number(f.salvagePct) : null,
          glAccountId: f.glAccountId || null,
          tagTypeId: f.tagTypeId || null,
          auditFrequencyDays: f.auditFrequencyDays ? Number(f.auditFrequencyDays) : null,
        };
      } else if (activeSlug === 'manufacturers') {
        payload = {
          name: String(f.name ?? '').trim(),
          country: String(f.country ?? '').trim() || null,
          website: String(f.website ?? '').trim() || null,
          supportEmail: String(f.supportEmail ?? '').trim() || null,
          supportPhone: String(f.supportPhone ?? '').trim() || null,
          supportPortal: String(f.supportPortal ?? '').trim() || null,
        };
      } else if (activeSlug === 'models') {
        payload = {
          manufacturerId: f.manufacturerId,
          name: String(f.name ?? '').trim(),
          categoryId: f.categoryId || null,
          specsText: String(f.specsText ?? '').trim() || null,
        };
      } else if (activeSlug === 'vendors') {
        payload = {
          code: String(f.code ?? '').trim(),
          name: String(f.name ?? '').trim(),
          contactPerson: String(f.contactPerson ?? '').trim() || null,
          contactEmail: String(f.contactEmail ?? '').trim() || null,
          contactPhone: String(f.contactPhone ?? '').trim() || null,
          taxNumber: String(f.taxNumber ?? '').trim() || null,
          paymentTerms: String(f.paymentTerms ?? '').trim() || null,
          isServiceProvider: Boolean(f.isServiceProvider),
          notes: String(f.notes ?? '').trim() || null,
        };
      } else if (activeSlug === 'general-ledgers') {
        payload = {
          code: String(f.code ?? '').trim(),
          name: String(f.name ?? '').trim(),
          type: f.type || 'asset',
          externalRef: String(f.externalRef ?? '').trim() || null,
        };
      } else if (activeSlug === 'cost-centres') {
        payload = {
          code: String(f.code ?? '').trim(),
          name: String(f.name ?? '').trim(),
        };
      } else if (activeSlug === 'employees') {
        payload = {
          employeeCode: String(f.employeeCode ?? '').trim(),
          fullName: String(f.fullName ?? '').trim(),
          branchId: f.branchId || null,
          departmentLocationId: f.departmentLocationId || null,
          jobTitle: String(f.jobTitle ?? '').trim() || null,
          email: String(f.email ?? '').trim() || null,
          phone: String(f.phone ?? '').trim() || null,
          badgeValue: String(f.badgeValue ?? '').trim() || null,
          leftOn: String(f.leftOn ?? '').trim() || null,
        };
      } else if (activeSlug === 'tag-types') {
        payload = {
          code: String(f.code ?? '').trim(),
          name: String(f.name ?? '').trim(),
          surface: f.surface || 'label',
          widthMm: Number(f.widthMm || 50),
          heightMm: Number(f.heightMm || 20),
          chip: String(f.chip ?? '').trim() || null,
          epcBits: Number(f.epcBits || 96),
          userMemoryBits:
            f.userMemoryBits !== '' && f.userMemoryBits !== undefined && f.userMemoryBits !== null
              ? Number(f.userMemoryBits)
              : null,
          supportsLock: Boolean(f.supportsLock),
          notes: String(f.notes ?? '').trim() || null,
        };
      }

      if (!isCreating && selectedItem?.version !== undefined) {
        payload.version = selectedItem.version;
      }

      const url = isCreating ? `/api/masters/${activeSlug}` : `/api/masters/${activeSlug}/${selectedId}`;
      const method = isCreating ? 'POST' : 'PUT';
      const res = await apiFetch(url, {
        method,
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; id?: string; summary?: string };
      if (!res.ok) throw new Error(body.error || 'Failed to save record.');

      setIsCreating(false);
      if (body.id) setSelectedId(body.id);
      await loadSummary();
      await loadList();
      showFeedback(body.summary ?? `Saved ${activeMeta.singular}.`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setPanelError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleToggleActive(
    slug: MasterSlug,
    id: string,
    activate: boolean,
    onError?: (msg: string) => void,
  ): Promise<boolean> {
    if (onError) onError('');
    else setPanelError(null);
    setMutating(true);
    try {
      const res = await apiFetch(
        `/api/masters/${slug}/${id}/${activate ? 'reactivate' : 'deactivate'}`,
        { method: 'POST' },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error || 'Action failed.');

      await loadSummary();
      await loadList();
      showFeedback(
        activate
          ? 'Record reactivated and available across Asset Register forms.'
          : 'Record marked inactive (existing asset history is preserved).',
      );
      return true;
    } catch (err) {
      if (err instanceof SessionExpiredError) return false;
      const msg = (err as Error).message;
      if (onError) onError(msg);
      else setPanelError(msg);
      return false;
    } finally {
      setMutating(false);
    }
  }

  async function handleSaveCustomField() {
    if (!cfModal) return;
    setCfError(null);
    if (!cfLabel.trim() || !cfKey.trim()) {
      setCfError('Label and Key are required.');
      return;
    }
    if (cfType === 'dropdown' && cfOptions.length < 1) {
      setCfError('Dropdown fields require at least one option.');
      return;
    }
    setMutating(true);
    try {
      const payload: Record<string, unknown> = {
        scopeType: cfModal.scopeType,
        scopeId: cfModal.scopeId,
        key: cfKey.trim(),
        label: cfLabel.trim(),
        fieldType: cfType,
        options: cfType === 'dropdown' ? cfOptions : null,
        isMandatory: cfMandatory,
        showOnMobile: cfMobile,
      };
      if (cfModal.mode === 'edit' && cfModal.version !== undefined) {
        payload.version = cfModal.version;
      }
      const url =
        cfModal.mode === 'create'
          ? '/api/masters/custom-fields'
          : `/api/masters/custom-fields/${cfModal.id}`;
      const res = await apiFetch(url, {
        method: cfModal.mode === 'create' ? 'POST' : 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; summary?: string };
      if (!res.ok) throw new Error(body.error || 'Failed to save custom field.');

      setCfModal(null);
      await loadSummary();
      await loadList();
      showFeedback(body.summary ?? `Saved custom field "${cfLabel.trim()}".`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setCfError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleMoveCustomField(
    scopeType: 'category' | 'sub_category',
    scopeId: string,
    fieldsList: CustomFieldDef[],
    index: number,
    direction: -1 | 1,
  ) {
    if (mutating) return;
    const targetIdx = index + direction;
    if (targetIdx < 0 || targetIdx >= fieldsList.length) return;
    const reordered = [...fieldsList];
    const [moved] = reordered.splice(index, 1);
    reordered.splice(targetIdx, 0, moved);
    setMutating(true);
    try {
      const res = await apiFetch('/api/masters/custom-fields/reorder', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          scopeType,
          scopeId,
          orderedIds: reordered.map((f) => f.id),
        }),
      });
      if (!res.ok) throw new Error('Reorder failed.');
      await loadList();
      showFeedback('Updated custom field display order.');
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setPanelError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleAddLookupValue(listType: string) {
    setPanelError(null);
    if (!newLookupLabel.trim()) {
      setPanelError('Enter a label for the new lookup value.');
      return;
    }
    const code = (newLookupCode.trim() || slugifyFieldKey(newLookupLabel)).toLowerCase();
    setMutating(true);
    try {
      const res = await apiFetch('/api/masters/lookup-lists', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ listType, code, label: newLookupLabel.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error || 'Failed to add lookup value.');
      setNewLookupCode('');
      setNewLookupLabel('');
      await loadSummary();
      await loadList();
      showFeedback(`Added "${newLookupLabel.trim()}" to lookup list.`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setPanelError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleExportCsv() {
    if (exporting) return;
    setExporting(true);
    try {
      const res = await apiFetch(`/api/masters/${activeSlug}/export?status=${statusFilter}`);
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Failed to export CSV.');
      }
      const blob = await res.blob();
      const fileName = `rfidams-${activeSlug}-${new Date().toISOString().slice(0, 10)}.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);

      enqueueJob({
        title: `${activeMeta.name} CSV export`,
        kind: 'export',
        status: 'ready',
        progress: 100,
        detail: `${fileName} · formula-safe UTF-8 CSV`,
        format: 'CSV',
        fileName,
      });
      showFeedback(`Exported ${activeMeta.name} (${fileName}).`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    } finally {
      setExporting(false);
    }
  }

  async function handleDownloadImportTemplate() {
    try {
      const res = await apiFetch(`/api/masters/${activeSlug}/import/template`);
      if (!res.ok) throw new Error('Template download failed.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = `rfidams-${activeSlug}-template.csv`;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setImportError((err as Error).message);
    }
  }

  async function handleImportPreview() {
    setImportError(null);
    if (!importCsvText.trim()) {
      setImportError('Upload or paste CSV rows first.');
      return;
    }
    setMutating(true);
    try {
      const res = await apiFetch(`/api/masters/${activeSlug}/import/preview`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: importFileName, csvText: importCsvText }),
      });
      const body = (await res.json().catch(() => ({}))) as MasterImportPreviewResponse & { error?: string };
      if (!res.ok) throw new Error(body.error || 'Preview failed.');
      setImportPreview(body);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setImportError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleImportCommit() {
    setImportError(null);
    setMutating(true);
    try {
      const res = await apiFetch(`/api/masters/${activeSlug}/import/commit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: importFileName,
          csvText: importCsvText,
          skipErrors: importSkipErrors,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as MasterImportCommitResponse & { error?: string };
      if (!res.ok) throw new Error(body.error || 'Commit failed.');
      setImportCommitted(body);
      await loadSummary();
      await loadList();
      showFeedback(
        `Imported ${body.importedCount} new and ${body.updatedCount} updated ${activeMeta.name.toLowerCase()}.`,
      );
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setImportError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleImportRevert() {
    if (!importCommitted || !revertKeyInput.trim()) return;
    setImportError(null);
    setMutating(true);
    try {
      const res = await apiFetch(`/api/masters/import/${importCommitted.batchId}/revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revertKey: revertKeyInput.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string; revertedCount?: number };
      if (!res.ok) throw new Error(body.error || 'Revert failed.');
      setImportRevertedCount(body.revertedCount ?? 0);
      await loadSummary();
      await loadList();
      showFeedback(`Reverted ${body.revertedCount ?? 0} imported record(s).`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setImportError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  function downloadErrorRowsCsv() {
    if (!importPreview?.errorCsvText) return;
    const blob = new Blob([importPreview.errorCsvText], { type: 'text/csv;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `rfidams-${activeSlug}-errors.csv`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    window.setTimeout(() => URL.revokeObjectURL(url), 5000);
  }

  function renderChip(label: string) {
    const colors = CHIP_COLORS[label] ?? (label.startsWith('Leaving') ? ['#FFF4E0', '#8A4B00'] : ['#EEF1F6', '#3B4A63']);
    return (
      <span
        style={{
          padding: '3px 8px',
          borderRadius: 999,
          background: colors[0],
          color: colors[1],
          fontSize: 12,
          fontWeight: 600,
          whiteSpace: 'nowrap',
        }}
      >
        {label}
      </span>
    );
  }

  function renderTable() {
    if (loading && items.length === 0) {
      return (
        <div style={{ padding: 16 }}>
          <CardSkeleton lines={7} />
        </div>
      );
    }
    if (items.length === 0) {
      return (
        <div style={{ padding: 24 }}>
          <EmptyState
            module="masters"
            message={`No matching ${activeMeta.name.toLowerCase()}. Adjust your search or status filter.`}
            action={
              searchInput || statusFilter !== 'active' ? (
                <button
                  type="button"
                  onClick={() => {
                    setSearchInput('');
                    setStatusFilter('active');
                  }}
                  style={{
                    height: 36,
                    padding: '0 14px',
                    border: '1px solid var(--c-border-input)',
                    borderRadius: 10,
                    background: 'var(--c-card)',
                    font: '600 13px var(--font-body)',
                    cursor: 'pointer',
                  }}
                >
                  Reset filters
                </button>
              ) : undefined
            }
          />
        </div>
      );
    }

    return (
      <div style={{ overflowX: 'auto' }}>
        <table style={{ width: '100%', minWidth: 580, borderCollapse: 'collapse', fontSize: 13 }}>
          <thead>
            <tr style={{ background: 'var(--c-subtle)', textAlign: 'left', color: 'var(--c-text-muted)' }}>
              {activeSlug === 'categories' && (
                <>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Category</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Sub-cats</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Assets</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Default tag</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Depreciation</th>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Audit every</th>
                </>
              )}
              {activeSlug === 'sub-categories' && (
                <>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Sub-category</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Category</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Assets</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Audit every</th>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Extra fields</th>
                </>
              )}
              {activeSlug === 'manufacturers' && (
                <>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Manufacturer</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Country</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Models</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Assets</th>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Website</th>
                </>
              )}
              {activeSlug === 'models' && (
                <>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Model</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Manufacturer</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Category</th>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Assets</th>
                </>
              )}
              {activeSlug === 'vendors' && (
                <>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Vendor</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Tax number</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Payment terms</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Assets supplied</th>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Status</th>
                </>
              )}
              {activeSlug === 'general-ledgers' && (
                <>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>GL code</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Name</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Type</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Categories</th>
                  {canViewFinancial && (
                    <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Book value</th>
                  )}
                </>
              )}
              {activeSlug === 'cost-centres' && (
                <>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Code</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Name</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Assets</th>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Status</th>
                </>
              )}
              {activeSlug === 'employees' && (
                <>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Employee</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Department / Branch</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Badge</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Assets held</th>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Status</th>
                </>
              )}
              {activeSlug === 'custom-fields' && (
                <>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Field</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Applies to</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Type</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Required</th>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>On handheld</th>
                </>
              )}
              {activeSlug === 'lookup-lists' && (
                <>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>List</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Values</th>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Used in</th>
                </>
              )}
              {activeSlug === 'tag-types' && (
                <>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>Tag type</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Size</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>Surface</th>
                  <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>ZPL template</th>
                  <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600, textAlign: 'right' }}>Assets</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {items.map((raw) => {
              const sel = !isCreating && raw.id === selectedId;
              const rowBg = sel ? '#FFFBF0' : '#FFFFFF';

              if (activeSlug === 'categories') {
                const c = raw as unknown as CategoryMasterItem;
                return (
                  <tr
                    key={c.id}
                    onClick={() => handleSelectRow(raw)}
                    style={{ borderTop: '1px solid var(--c-row-divider)', background: rowBg, cursor: 'pointer' }}
                  >
                    <td style={{ padding: '10px 16px' }}>
                      <div style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
                        <span
                          style={{
                            width: 10,
                            height: 10,
                            borderRadius: '50%',
                            background: c.colour ?? '#CA8A04',
                            flex: 'none',
                          }}
                        />
                        <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                          <span style={{ fontWeight: 600, color: 'var(--c-text)' }}>{c.name}</span>
                          <span className="mono" style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
                            {c.code} {!c.isActive && '· Inactive'}
                          </span>
                        </div>
                      </div>
                    </td>
                    <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right' }}>
                      {c.subCategoryCount}
                    </td>
                    <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right' }}>
                      {(c.assetCount ?? 0).toLocaleString('en-US')}
                    </td>
                    <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{c.defaultTagTypeName}</td>
                    <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{c.depreciationLabel}</td>
                    <td style={{ padding: '10px 16px', color: 'var(--c-text-2)' }}>{c.auditLabel}</td>
                  </tr>
                );
              }

              if (activeSlug === 'sub-categories') {
                const s = raw as unknown as SubCategoryMasterItem;
                return (
                  <tr key={s.id} onClick={() => handleSelectRow(raw)} style={{ borderTop: '1px solid var(--c-row-divider)', background: rowBg, cursor: 'pointer' }}>
                    <td style={{ padding: '10px 16px' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        <span style={{ fontWeight: 600 }}>{s.name}</span>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>{s.code}</span>
                      </div>
                    </td>
                    <td style={{ padding: '10px 12px' }}>{s.categoryName}</td>
                    <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right' }}>{(s.assetCount ?? 0).toLocaleString('en-US')}</td>
                    <td style={{ padding: '10px 12px' }}>{renderChip(s.auditMode)}</td>
                    <td className="tabular-nums" style={{ padding: '10px 16px', textAlign: 'right' }}>{s.extraFieldCount}</td>
                  </tr>
                );
              }

              if (activeSlug === 'manufacturers') {
                const m = raw as unknown as ManufacturerMasterItem;
                return (
                  <tr key={m.id} onClick={() => handleSelectRow(raw)} style={{ borderTop: '1px solid var(--c-row-divider)', background: rowBg, cursor: 'pointer' }}>
                    <td style={{ padding: '10px 16px', fontWeight: 600 }}>{m.name}</td>
                    <td style={{ padding: '10px 12px' }}>{m.country ?? '—'}</td>
                    <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right' }}>{m.modelCount}</td>
                    <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right' }}>{(m.assetCount ?? 0).toLocaleString('en-US')}</td>
                    <td style={{ padding: '10px 16px', color: 'var(--c-text-muted)' }}>{m.website ?? '—'}</td>
                  </tr>
                );
              }

              if (activeSlug === 'models') {
                const m = raw as unknown as ModelMasterItem;
                return (
                  <tr key={m.id} onClick={() => handleSelectRow(raw)} style={{ borderTop: '1px solid var(--c-row-divider)', background: rowBg, cursor: 'pointer' }}>
                    <td style={{ padding: '10px 16px', fontWeight: 600 }}>{m.name}</td>
                    <td style={{ padding: '10px 12px' }}>{m.manufacturerName}</td>
                    <td style={{ padding: '10px 12px' }}>{m.categoryName}</td>
                    <td className="tabular-nums" style={{ padding: '10px 16px', textAlign: 'right' }}>{(m.assetCount ?? 0).toLocaleString('en-US')}</td>
                  </tr>
                );
              }

              if (activeSlug === 'vendors') {
                const v = raw as unknown as VendorMasterItem;
                return (
                  <tr key={v.id} onClick={() => handleSelectRow(raw)} style={{ borderTop: '1px solid var(--c-row-divider)', background: rowBg, cursor: 'pointer' }}>
                    <td style={{ padding: '10px 16px' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        <span style={{ fontWeight: 600 }}>{v.name}</span>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>{v.code}</span>
                      </div>
                    </td>
                    <td className="mono" style={{ padding: '10px 12px', fontSize: 12 }}>{v.taxNumber ?? '—'}</td>
                    <td style={{ padding: '10px 12px' }}>{v.paymentTerms ?? '—'}</td>
                    <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right' }}>{(v.assetCount ?? 0).toLocaleString('en-US')}</td>
                    <td style={{ padding: '10px 16px' }}>{renderChip(v.isActive ? 'Active' : 'Inactive')}</td>
                  </tr>
                );
              }

              if (activeSlug === 'general-ledgers') {
                const g = raw as unknown as GlAccountMasterItem;
                return (
                  <tr key={g.id} onClick={() => handleSelectRow(raw)} style={{ borderTop: '1px solid var(--c-row-divider)', background: rowBg, cursor: 'pointer' }}>
                    <td className="mono" style={{ padding: '10px 16px', fontWeight: 700 }}>{g.code}</td>
                    <td style={{ padding: '10px 12px', fontWeight: 600 }}>{g.name}</td>
                    <td style={{ padding: '10px 12px' }}>{renderChip(g.typeLabel)}</td>
                    <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>{g.categoriesLabel}</td>
                    {canViewFinancial && (
                      <td className="tabular-nums" style={{ padding: '10px 16px', textAlign: 'right', fontWeight: 600 }}>
                        {formatBookValueCompact(g.bookValue, summary?.currency ?? 'AED')}
                      </td>
                    )}
                  </tr>
                );
              }

              if (activeSlug === 'cost-centres') {
                const cc = raw as unknown as CostCentreMasterItem;
                return (
                  <tr key={cc.id} onClick={() => handleSelectRow(raw)} style={{ borderTop: '1px solid var(--c-row-divider)', background: rowBg, cursor: 'pointer' }}>
                    <td className="mono" style={{ padding: '10px 16px', fontWeight: 700 }}>{cc.code}</td>
                    <td style={{ padding: '10px 12px', fontWeight: 600 }}>{cc.name}</td>
                    <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right' }}>{(cc.assetCount ?? 0).toLocaleString('en-US')}</td>
                    <td style={{ padding: '10px 16px' }}>{renderChip(cc.isActive ? 'Active' : 'Inactive')}</td>
                  </tr>
                );
              }

              if (activeSlug === 'employees') {
                const e = raw as unknown as EmployeeMasterItem;
                return (
                  <tr key={e.id} onClick={() => handleSelectRow(raw)} style={{ borderTop: '1px solid var(--c-row-divider)', background: rowBg, cursor: 'pointer' }}>
                    <td style={{ padding: '10px 16px' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        <span style={{ fontWeight: 600 }}>{e.fullName}</span>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
                          {e.employeeCode}{e.jobTitle ? ` · ${e.jobTitle}` : ''}
                        </span>
                      </div>
                    </td>
                    <td style={{ padding: '10px 12px' }}>{e.departmentName}</td>
                    <td style={{ padding: '10px 12px', color: e.badgeValue ? 'var(--c-text)' : 'var(--c-text-faint)' }}>
                      {e.badgeValue ?? 'Not set'}
                    </td>
                    <td className="tabular-nums" style={{ padding: '10px 12px', textAlign: 'right' }}>{e.assetsHeld}</td>
                    <td style={{ padding: '10px 16px' }}>{renderChip(e.statusLabel)}</td>
                  </tr>
                );
              }

              if (activeSlug === 'custom-fields') {
                const f = raw as unknown as CustomFieldDef;
                return (
                  <tr
                    key={f.id}
                    onClick={() => {
                      handleSelectRow(raw);
                      if (canManage) {
                        openCustomFieldModal('edit', f.scopeType, f.scopeId, f.scopeLabel ?? 'Scope', f);
                      }
                    }}
                    style={{ borderTop: '1px solid var(--c-row-divider)', background: rowBg, cursor: 'pointer' }}
                  >
                    <td style={{ padding: '10px 16px' }}>
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                        <span style={{ fontWeight: 600 }}>{f.label}</span>
                        <span className="mono" style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>{f.key}</span>
                      </div>
                    </td>
                    <td style={{ padding: '10px 12px' }}>{f.scopeLabel}</td>
                    <td style={{ padding: '10px 12px' }}>{renderChip(f.fieldTypeLabel)}</td>
                    <td style={{ padding: '10px 12px' }}>{renderChip(f.isMandatory ? 'Yes' : 'No')}</td>
                    <td style={{ padding: '10px 16px' }}>{renderChip(f.showOnMobile ? 'Yes' : 'No')}</td>
                  </tr>
                );
              }

              if (activeSlug === 'lookup-lists') {
                const g = raw as unknown as LookupListGroup;
                return (
                  <tr key={g.id} onClick={() => handleSelectRow(raw)} style={{ borderTop: '1px solid var(--c-row-divider)', background: rowBg, cursor: 'pointer' }}>
                    <td style={{ padding: '10px 16px', fontWeight: 600 }}>{g.name}</td>
                    <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>
                      {g.valuesPreview || <span style={{ color: 'var(--c-text-faint)' }}>No active values</span>}
                    </td>
                    <td style={{ padding: '10px 16px', color: 'var(--c-text-muted)', whiteSpace: 'nowrap' }}>{g.usedIn}</td>
                  </tr>
                );
              }

              // tag-types
              const tt = raw as unknown as TagTypeMasterItem;
              return (
                <tr key={tt.id} onClick={() => handleSelectRow(raw)} style={{ borderTop: '1px solid var(--c-row-divider)', background: rowBg, cursor: 'pointer' }}>
                  <td style={{ padding: '10px 16px' }}>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 1 }}>
                      <span style={{ fontWeight: 600 }}>{tt.name}</span>
                      <span className="mono" style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>{tt.code}</span>
                    </div>
                  </td>
                  <td style={{ padding: '10px 12px', whiteSpace: 'nowrap' }}>{tt.sizeLabel}</td>
                  <td style={{ padding: '10px 12px' }}>{tt.surfaceLabel}</td>
                  <td style={{ padding: '10px 12px', color: 'var(--c-text-muted)' }}>{tt.templateLabel}</td>
                  <td className="tabular-nums" style={{ padding: '10px 16px', textAlign: 'right' }}>{(tt.assetCount ?? 0).toLocaleString('en-US')}</td>
                </tr>
              );
            })}
          </tbody>
        </table>

        {activeSlug === 'employees' && totalPages > 1 && (
          <div
            style={{
              display: 'flex',
              justifyContent: 'space-between',
              alignItems: 'center',
              padding: '10px 16px',
              borderTop: '1px solid var(--c-row-divider)',
              fontSize: 12,
              color: 'var(--c-text-muted)',
            }}
          >
            <span>
              Page {page} of {totalPages} ({total.toLocaleString('en-US')} employees)
            </span>
            <div style={{ display: 'flex', gap: 6 }}>
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                style={{ height: 30, padding: '0 10px', borderRadius: 8, border: '1px solid var(--c-border-input)', background: 'var(--c-card)', cursor: 'pointer' }}
              >
                Previous
              </button>
              <button
                type="button"
                disabled={page >= totalPages}
                onClick={() => setPage((p) => Math.min(totalPages, p + 1))}
                style={{ height: 30, padding: '0 10px', borderRadius: 8, border: '1px solid var(--c-border-input)', background: 'var(--c-card)', cursor: 'pointer' }}
              >
                Next
              </button>
            </div>
          </div>
        )}
      </div>
    );
  }

  function renderCustomFieldsBlock(
    scopeType: 'category' | 'sub_category',
    scopeId: string,
    scopeName: string,
    fieldsList: CustomFieldDef[],
  ) {
    return (
      <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 4 }}>
        <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
          <span style={{ fontSize: 13, fontWeight: 700 }}>Custom fields</span>
          {canManage && (
            <button
              type="button"
              onClick={() => openCustomFieldModal('create', scopeType, scopeId, scopeName)}
              style={{
                height: 30,
                padding: '0 10px',
                border: 0,
                borderRadius: 8,
                background: '#FCF6E6',
                font: '600 12px var(--font-body)',
                color: '#855A02',
                cursor: 'pointer',
              }}
            >
              + Add field
            </button>
          )}
        </div>
        <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
          Every {scopeName} asset gets these fields.
        </p>
        {fieldsList.length === 0 ? (
          <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-muted)' }}>
            No custom fields attached yet.
          </p>
        ) : (
          fieldsList.map((f, idx) => (
            <div
              key={f.id}
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                padding: 10,
                border: '1px solid var(--c-row-divider)',
                borderRadius: 10,
              }}
            >
              {canManage && fieldsList.length > 1 && (
                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                  <button
                    type="button"
                    aria-label={`Move ${f.label} up`}
                    disabled={mutating || idx === 0}
                    onClick={() => void handleMoveCustomField(scopeType, scopeId, fieldsList, idx, -1)}
                    style={{ border: 0, background: 'transparent', fontSize: 10, cursor: mutating || idx === 0 ? 'default' : 'pointer', padding: 0, color: mutating || idx === 0 ? '#CBD5E1' : '#64748B' }}
                  >
                    ▲
                  </button>
                  <button
                    type="button"
                    aria-label={`Move ${f.label} down`}
                    disabled={mutating || idx === fieldsList.length - 1}
                    onClick={() => void handleMoveCustomField(scopeType, scopeId, fieldsList, idx, 1)}
                    style={{ border: 0, background: 'transparent', fontSize: 10, cursor: mutating || idx === fieldsList.length - 1 ? 'default' : 'pointer', padding: 0, color: mutating || idx === fieldsList.length - 1 ? '#CBD5E1' : '#64748B' }}
                  >
                    ▼
                  </button>
                </div>
              )}
              <div style={{ flex: 1, minWidth: 0, display: 'flex', flexDirection: 'column', gap: 3 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>{f.label}</span>
                <div style={{ display: 'flex', gap: 5, flexWrap: 'wrap' }}>
                  <span style={{ padding: '1px 7px', borderRadius: 999, background: '#EEF1F6', color: '#3B4A63', fontSize: 11, fontWeight: 600 }}>
                    {f.fieldTypeLabel}
                  </span>
                  {f.isMandatory && (
                    <span style={{ padding: '1px 7px', borderRadius: 999, background: '#FDECEC', color: '#A61B1B', fontSize: 11, fontWeight: 600 }}>
                      Required
                    </span>
                  )}
                  {f.showOnMobile && (
                    <span style={{ padding: '1px 7px', borderRadius: 999, background: '#EEEDFB', color: '#3730A3', fontSize: 11, fontWeight: 600 }}>
                      On handheld
                    </span>
                  )}
                </div>
              </div>
              {canManage && (
                <button
                  type="button"
                  aria-label={`Edit ${f.label}`}
                  onClick={() => openCustomFieldModal('edit', scopeType, scopeId, scopeName, f)}
                  style={{
                    width: 30,
                    height: 30,
                    border: 0,
                    borderRadius: 8,
                    background: '#F3F5F9',
                    color: '#4A5A78',
                    fontSize: 13,
                    cursor: 'pointer',
                  }}
                >
                  ✎
                </button>
              )}
            </div>
          ))
        )}
      </div>
    );
  }

  /** The panel sits beside the selected row (like the Assets preview), not always at the top. */
  function renderRightPanel() {
    const inner = renderRightPanelContent();
    if (!inner) return null;
    return (
      <div ref={railRef} style={{ flex: '1 1 350px', minWidth: 0, position: 'relative', paddingTop: panelOffsetY }}>
        <div ref={panelRef} data-testid="master-adjacent-panel" style={{ display: 'flex', flexDirection: 'column' }}>
          {inner}
        </div>
      </div>
    );
  }

  function renderRightPanelContent() {
    if (!editPanelOpen) return null;
    if (!isCreating && !selectedItem) return null;

    // Special right panel for Lookup lists (manage all values in selected list_type)
    if (activeSlug === 'lookup-lists' && selectedItem) {
      const grp = selectedItem as unknown as LookupListGroup;
      return (
        <aside
          aria-label={`Manage ${grp.name}`}
          style={{
            flex: '1 1 350px',
            minWidth: 0,
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            borderRadius: 14,
            display: 'flex',
            flexDirection: 'column',
          }}
        >
          <div style={{ padding: 16, borderBottom: '1px solid var(--c-row-divider)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start' }}>
            <div>
              <div style={{ fontSize: 12, fontWeight: 600, color: '#855A02' }}>Lookup list values</div>
              <div style={{ fontFamily: 'var(--font-heading)', fontSize: 17, fontWeight: 700 }}>{grp.name}</div>
            </div>
            <button
              type="button"
              aria-label="Close"
              onClick={() => setEditPanelOpen(false)}
              style={{ width: 32, height: 32, border: 0, borderRadius: 8, background: '#F3F5F9', color: '#4A5A78', cursor: 'pointer' }}
            >
              ×
            </button>
          </div>
          <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 12 }}>
            {panelError && (
              <div style={{ padding: 10, borderRadius: 8, background: '#FDECEC', color: '#A61B1B', fontSize: 12 }}>
                {panelError}
              </div>
            )}
            <div style={{ display: 'flex', flexDirection: 'column', gap: 6 }}>
              {grp.values.map((v) => (
                <div
                  key={v.id}
                  style={{
                    display: 'flex',
                    alignItems: 'center',
                    gap: 8,
                    padding: '8px 10px',
                    border: '1px solid var(--c-row-divider)',
                    borderRadius: 9,
                  }}
                >
                  <div style={{ flex: 1, minWidth: 0 }}>
                    <div style={{ fontSize: 13, fontWeight: 600 }}>{v.label}</div>
                    <div className="mono" style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
                      {v.code} {v.isSystem && '· System'}
                    </div>
                  </div>
                  {canManage && !v.isSystem && (
                    <button
                      type="button"
                      disabled={mutating}
                      onClick={() => void handleToggleActive('lookup-lists', v.id, !v.isActive)}
                      style={{
                        height: 28,
                        padding: '0 8px',
                        borderRadius: 7,
                        border: v.isActive ? '1px solid #F3C1C1' : '1px solid #16A34A',
                        background: v.isActive ? '#FDEEEE' : '#E7F6EC',
                        color: v.isActive ? '#A61B1B' : '#126B34',
                        fontSize: 11,
                        fontWeight: 700,
                        cursor: 'pointer',
                      }}
                    >
                      {v.isActive ? 'Deactivate' : 'Reactivate'}
                    </button>
                  )}
                </div>
              ))}
            </div>

            {canManage && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8, paddingTop: 8, borderTop: '1px solid var(--c-row-divider)' }}>
                <span style={{ fontSize: 12, fontWeight: 700 }}>Add value to {grp.name}</span>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                  Label
                  <input
                    type="text"
                    value={newLookupLabel}
                    onChange={(e) => setNewLookupLabel(e.target.value)}
                    placeholder="e.g. Refurbished"
                    style={inputStyle}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12, fontWeight: 600 }}>
                  Code (optional)
                  <input
                    type="text"
                    value={newLookupCode}
                    onChange={(e) => setNewLookupCode(e.target.value)}
                    placeholder="auto-generated from label"
                    className="mono"
                    style={inputStyle}
                  />
                </label>
                <button
                  type="button"
                  disabled={mutating || !newLookupLabel.trim()}
                  onClick={() => void handleAddLookupValue(grp.listType)}
                  style={{
                    height: 38,
                    border: 0,
                    borderRadius: 10,
                    background: 'var(--c-primary)',
                    color: '#FFFFFF',
                    font: '600 13px var(--font-body)',
                    cursor: 'pointer',
                  }}
                >
                  + Add value
                </button>
              </div>
            )}
            <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
              System values can be renamed in settings but never removed, keeping audit and status rules intact.
            </p>
          </div>
        </aside>
      );
    }

    // Special summary panel for Custom fields (clicking a row opens full Custom Field Modal)
    if (activeSlug === 'custom-fields' && selectedItem) {
      const f = selectedItem as unknown as CustomFieldDef;
      return (
        <aside
          aria-label="Custom field details"
          style={{
            flex: '1 1 340px',
            minWidth: 0,
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            borderRadius: 14,
            padding: 16,
            display: 'flex',
            flexDirection: 'column',
            gap: 12,
          }}
        >
          <div style={{ fontSize: 12, fontWeight: 600, color: '#855A02' }}>Selected custom field</div>
          <div style={{ fontFamily: 'var(--font-heading)', fontSize: 17, fontWeight: 700 }}>{f.label}</div>
          {panelError && (
            <div style={{ padding: 10, borderRadius: 8, background: '#FDECEC', color: '#A61B1B', fontSize: 12 }}>
              {panelError}
            </div>
          )}
          <dl style={{ margin: 0, display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 10, fontSize: 12 }}>
            <div><dt style={{ color: 'var(--c-text-faint)' }}>Key</dt><dd className="mono" style={{ margin: '2px 0 0', fontWeight: 600 }}>{f.key}</dd></div>
            <div><dt style={{ color: 'var(--c-text-faint)' }}>Applies to</dt><dd style={{ margin: '2px 0 0', fontWeight: 600 }}>{f.scopeLabel}</dd></div>
            <div><dt style={{ color: 'var(--c-text-faint)' }}>Type</dt><dd style={{ margin: '2px 0 0', fontWeight: 600 }}>{f.fieldTypeLabel}</dd></div>
            <div><dt style={{ color: 'var(--c-text-faint)' }}>Required / Handheld</dt><dd style={{ margin: '2px 0 0', fontWeight: 600 }}>{f.isMandatory ? 'Yes' : 'No'} / {f.showOnMobile ? 'Yes' : 'No'}</dd></div>
          </dl>
          {canManage && (
            <div style={{ display: 'flex', gap: 8 }}>
              <button
                type="button"
                disabled={mutating}
                onClick={() => openCustomFieldModal('edit', f.scopeType, f.scopeId, f.scopeLabel ?? 'Scope', f)}
                style={{ flex: 1, height: 38, border: 0, borderRadius: 10, background: 'var(--c-primary)', color: '#FFFFFF', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
              >
                Edit field
              </button>
              <button
                type="button"
                disabled={mutating}
                onClick={() => void handleToggleActive('custom-fields', f.id, !f.isActive)}
                style={{
                  height: 38,
                  padding: '0 12px',
                  borderRadius: 10,
                  border: f.isActive ? '1px solid #F3C1C1' : '1px solid #16A34A',
                  background: '#FFFFFF',
                  color: f.isActive ? '#A61B1B' : '#126B34',
                  fontWeight: 600,
                  fontSize: 13,
                  cursor: 'pointer',
                }}
              >
                {f.isActive ? 'Deactivate' : 'Reactivate'}
              </button>
            </div>
          )}
        </aside>
      );
    }

    const titleText = isCreating
      ? `New ${activeMeta.singular}`
      : String(
          selectedItem?.name ??
            selectedItem?.fullName ??
            selectedItem?.code ??
            activeMeta.singular,
        );

    const setField = (k: string, v: unknown) => setFormState((prev) => ({ ...prev, [k]: v }));
    const assetCount = Number(selectedItem?.assetCount ?? selectedItem?.assetsHeld ?? 0);

    const panelHeadingLabel = isCreating
      ? `Add ${activeMeta.singular}`
      : canManage
        ? `Edit ${activeMeta.singular}`
        : `View ${activeMeta.singular}`;

    return (
      <aside
        aria-label={panelHeadingLabel}
        style={{
          flex: '1 1 350px',
          minWidth: 0,
          background: 'var(--c-card)',
          border: '1px solid var(--c-border)',
          borderRadius: 14,
          display: 'flex',
          flexDirection: 'column',
        }}
      >
        <div style={{ padding: 16, borderBottom: '1px solid var(--c-row-divider)', display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 10 }}>
          <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
            <span style={{ fontSize: 12, fontWeight: 600, color: '#855A02' }}>
              {panelHeadingLabel}
            </span>
            <span style={{ fontFamily: 'var(--font-heading)', fontSize: 17, fontWeight: 700 }}>
              {titleText}
            </span>
          </div>
          <button
            type="button"
            aria-label="Close"
            onClick={() => {
              setIsCreating(false);
              setEditPanelOpen(false);
            }}
            style={{ width: 32, height: 32, border: 0, borderRadius: 8, background: '#F3F5F9', fontSize: 16, color: '#4A5A78', cursor: 'pointer' }}
          >
            ×
          </button>
        </div>

        <div style={{ padding: 16, display: 'flex', flexDirection: 'column', gap: 14 }}>
          {panelError && (
            <div style={{ padding: 10, borderRadius: 8, background: '#FDECEC', color: '#A61B1B', fontSize: 12 }}>
              {panelError}
            </div>
          )}

          <fieldset disabled={!canManage} style={{ border: 0, margin: 0, padding: 0, minWidth: 0 }}>
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
            {activeSlug === 'categories' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Code
                  <input type="text" value={String(formState.code ?? '')} onChange={(e) => setField('code', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Name
                  <input type="text" value={String(formState.name ?? '')} onChange={(e) => setField('name', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Default tag type
                  <select value={String(formState.defaultTagTypeId ?? '')} onChange={(e) => setField('defaultTagTypeId', e.target.value)} style={selectStyle}>
                    <option value="">None</option>
                    {(summary?.lookups.tagTypes ?? []).map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Default GL
                  <select value={String(formState.defaultGlAccountId ?? '')} onChange={(e) => setField('defaultGlAccountId', e.target.value)} style={selectStyle}>
                    <option value="">None</option>
                    {(summary?.lookups.glAccounts ?? []).map((g) => (
                      <option key={g.id} value={g.id}>{g.code} · {g.name}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Depreciation
                  <select value={String(formState.defaultDepreciationMethod ?? 'none')} onChange={(e) => setField('defaultDepreciationMethod', e.target.value)} style={selectStyle}>
                    <option value="straight_line">Straight-line</option>
                    <option value="declining_balance">Declining balance</option>
                    <option value="none">None</option>
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Useful life (months)
                  <input type="number" min="1" value={String(formState.defaultUsefulLifeMonths ?? '')} onChange={(e) => setField('defaultUsefulLifeMonths', e.target.value)} placeholder="36" style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Salvage value (%)
                  <input type="number" min="0" max="100" step="0.5" value={String(formState.defaultSalvagePct ?? '')} onChange={(e) => setField('defaultSalvagePct', e.target.value)} placeholder="0" style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Audit every (days)
                  <input type="number" min="1" value={String(formState.defaultAuditFrequencyDays ?? '')} onChange={(e) => setField('defaultAuditFrequencyDays', e.target.value)} placeholder="30" style={inputStyle} />
                </label>
              </>
            )}

            {activeSlug === 'sub-categories' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Code
                  <input type="text" value={String(formState.code ?? '')} onChange={(e) => setField('code', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Name
                  <input type="text" value={String(formState.name ?? '')} onChange={(e) => setField('name', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600, gridColumn: '1 / -1' }}>
                  Parent category
                  <select value={String(formState.categoryId ?? '')} onChange={(e) => setField('categoryId', e.target.value)} style={selectStyle}>
                    {(summary?.lookups.categories ?? []).map((c) => (
                      <option key={c.id} value={c.id}>{c.name} ({c.code})</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Tag type override
                  <select value={String(formState.tagTypeId ?? '')} onChange={(e) => setField('tagTypeId', e.target.value)} style={selectStyle}>
                    <option value="">Inherit from category</option>
                    {(summary?.lookups.tagTypes ?? []).map((t) => (
                      <option key={t.id} value={t.id}>{t.name}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Audit every (days)
                  <input type="number" min="1" value={String(formState.auditFrequencyDays ?? '')} onChange={(e) => setField('auditFrequencyDays', e.target.value)} placeholder="Inherit" style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600, gridColumn: '1 / -1' }}>
                  Salvage override (%)
                  <input type="number" min="0" max="100" step="0.5" value={String(formState.salvagePct ?? '')} onChange={(e) => setField('salvagePct', e.target.value)} placeholder="Inherit" style={inputStyle} />
                </label>
              </>
            )}

            {activeSlug === 'manufacturers' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600, gridColumn: '1 / -1' }}>
                  Name
                  <input type="text" value={String(formState.name ?? '')} onChange={(e) => setField('name', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Country (ISO-2)
                  <input type="text" maxLength={2} value={String(formState.country ?? '')} onChange={(e) => setField('country', e.target.value)} placeholder="US" style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Website
                  <input type="text" value={String(formState.website ?? '')} onChange={(e) => setField('website', e.target.value)} placeholder="dell.com" style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Support email
                  <input type="email" value={String(formState.supportEmail ?? '')} onChange={(e) => setField('supportEmail', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Support phone
                  <input type="text" value={String(formState.supportPhone ?? '')} onChange={(e) => setField('supportPhone', e.target.value)} style={inputStyle} />
                </label>
              </>
            )}

            {activeSlug === 'models' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600, gridColumn: '1 / -1' }}>
                  Model name
                  <input type="text" value={String(formState.name ?? '')} onChange={(e) => setField('name', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Manufacturer
                  <select value={String(formState.manufacturerId ?? '')} onChange={(e) => setField('manufacturerId', e.target.value)} style={selectStyle}>
                    {(summary?.lookups.manufacturers ?? []).map((m) => (
                      <option key={m.id} value={m.id}>{m.name}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Category
                  <select value={String(formState.categoryId ?? '')} onChange={(e) => setField('categoryId', e.target.value)} style={selectStyle}>
                    <option value="">None</option>
                    {(summary?.lookups.categories ?? []).map((c) => (
                      <option key={c.id} value={c.id}>{c.name}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600, gridColumn: '1 / -1' }}>
                  Specs (optional)
                  <input type="text" value={String(formState.specsText ?? '')} onChange={(e) => setField('specsText', e.target.value)} placeholder='e.g. 14", Core Ultra 7, 16 GB RAM' style={inputStyle} />
                </label>
              </>
            )}

            {activeSlug === 'vendors' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Code
                  <input type="text" value={String(formState.code ?? '')} onChange={(e) => setField('code', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Name
                  <input type="text" value={String(formState.name ?? '')} onChange={(e) => setField('name', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Contact person
                  <input type="text" value={String(formState.contactPerson ?? '')} onChange={(e) => setField('contactPerson', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Email
                  <input type="email" value={String(formState.contactEmail ?? '')} onChange={(e) => setField('contactEmail', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Tax number
                  <input type="text" value={String(formState.taxNumber ?? '')} onChange={(e) => setField('taxNumber', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Payment terms
                  <select value={String(formState.paymentTerms ?? '')} onChange={(e) => setField('paymentTerms', e.target.value)} style={selectStyle}>
                    <option value="">None</option>
                    {(String(formState.paymentTerms ?? '') &&
                    !PAYMENT_TERMS_OPTIONS.includes(String(formState.paymentTerms ?? ''))
                      ? [String(formState.paymentTerms), ...PAYMENT_TERMS_OPTIONS]
                      : PAYMENT_TERMS_OPTIONS
                    ).map((pt) => (
                      <option key={pt} value={pt}>{pt}</option>
                    ))}
                  </select>
                </label>
              </>
            )}

            {activeSlug === 'general-ledgers' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  GL code
                  <input type="text" value={String(formState.code ?? '')} onChange={(e) => setField('code', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Name
                  <input type="text" value={String(formState.name ?? '')} onChange={(e) => setField('name', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Type
                  <select value={String(formState.type ?? 'asset')} onChange={(e) => setField('type', e.target.value)} style={selectStyle}>
                    {GL_TYPE_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  ERP reference
                  <input type="text" value={String(formState.externalRef ?? '')} onChange={(e) => setField('externalRef', e.target.value)} style={inputStyle} />
                </label>
              </>
            )}

            {activeSlug === 'cost-centres' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Code
                  <input type="text" value={String(formState.code ?? '')} onChange={(e) => setField('code', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Name
                  <input type="text" value={String(formState.name ?? '')} onChange={(e) => setField('name', e.target.value)} style={inputStyle} />
                </label>
              </>
            )}

            {activeSlug === 'employees' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Employee code
                  <input type="text" value={String(formState.employeeCode ?? '')} onChange={(e) => setField('employeeCode', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Full name
                  <input type="text" value={String(formState.fullName ?? '')} onChange={(e) => setField('fullName', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Branch
                  <select
                    value={String(formState.branchId ?? '')}
                    onChange={(e) =>
                      setFormState((prev) => ({
                        ...prev,
                        branchId: e.target.value,
                        departmentLocationId: '',
                      }))
                    }
                    style={selectStyle}
                  >
                    <option value="">Unassigned</option>
                    {(summary?.lookups.branches ?? []).map((b) => (
                      <option key={b.id} value={b.id}>{b.name}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Department
                  <select
                    value={String(formState.departmentLocationId ?? '')}
                    disabled={!canManage || !String(formState.branchId ?? '')}
                    onChange={(e) => setField('departmentLocationId', e.target.value)}
                    style={selectStyle}
                  >
                    <option value="">
                      {String(formState.branchId ?? '') ? 'Unassigned' : 'Select a branch first'}
                    </option>
                    {(summary?.lookups.departments ?? [])
                      .filter((d) => d.branchId === String(formState.branchId ?? ''))
                      .map((d) => (
                        <option key={d.id} value={d.id}>{d.name}</option>
                      ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Job title
                  <input type="text" value={String(formState.jobTitle ?? '')} onChange={(e) => setField('jobTitle', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Badge value
                  <input type="text" value={String(formState.badgeValue ?? '')} onChange={(e) => setField('badgeValue', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Work email
                  <input type="email" value={String(formState.email ?? '')} onChange={(e) => setField('email', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Left company date
                  <input type="date" value={String(formState.leftOn ?? '')} onChange={(e) => setField('leftOn', e.target.value)} style={inputStyle} />
                </label>
              </>
            )}

            {activeSlug === 'tag-types' && (
              <>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Code
                  <input type="text" value={String(formState.code ?? '')} onChange={(e) => setField('code', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Name
                  <input type="text" value={String(formState.name ?? '')} onChange={(e) => setField('name', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Width (mm)
                  <input type="number" min="1" step="0.5" value={String(formState.widthMm ?? '50')} onChange={(e) => setField('widthMm', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Height (mm)
                  <input type="number" min="1" step="0.5" value={String(formState.heightMm ?? '20')} onChange={(e) => setField('heightMm', e.target.value)} style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Surface
                  <select value={String(formState.surface ?? 'on_metal')} onChange={(e) => setField('surface', e.target.value)} style={selectStyle}>
                    {SURFACE_OPTIONS.map((o) => (
                      <option key={o.value} value={o.value}>{o.label}</option>
                    ))}
                  </select>
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600 }}>
                  Chip
                  <input type="text" value={String(formState.chip ?? '')} onChange={(e) => setField('chip', e.target.value)} placeholder="Impinj M781" style={inputStyle} />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 5, fontSize: 12, fontWeight: 600, gridColumn: '1 / -1' }}>
                  User memory (bits)
                  <input type="number" min="0" max="4096" step="1" value={String(formState.userMemoryBits ?? '')} onChange={(e) => setField('userMemoryBits', e.target.value)} placeholder="Optional" style={inputStyle} />
                </label>
              </>
            )}
          </div>
          </fieldset>

          {/* Inline Custom Fields for Categories & Sub-categories */}
          {!isCreating && activeSlug === 'categories' && selectedItem &&
            renderCustomFieldsBlock(
              'category',
              selectedItem.id,
              String(selectedItem.name),
              (selectedItem as unknown as CategoryMasterItem).customFields ?? [],
            )}
          {!isCreating && activeSlug === 'sub-categories' && selectedItem &&
            renderCustomFieldsBlock(
              'sub_category',
              selectedItem.id,
              String(selectedItem.name),
              (selectedItem as unknown as SubCategoryMasterItem).customFields ?? [],
            )}

          {activeSlug === 'tag-types' && (
            <p style={{ margin: 0, padding: '8px 10px', borderRadius: 8, background: '#FCF6E6', color: '#855A02', fontSize: 12 }}>
              Edit label ZPL layouts in <Link to="/tags/templates">Tags &amp; Printing › ZPL templates</Link>.
            </p>
          )}

          {canManage && (
            <div style={{ display: 'flex', gap: 8, paddingTop: 4 }}>
              {!isCreating && selectedItem && (
                <button
                  type="button"
                  disabled={mutating}
                  onClick={() => void handleToggleActive(activeSlug, selectedItem.id, !selectedItem.isActive)}
                  style={{
                    height: 40,
                    padding: '0 14px',
                    border: selectedItem.isActive ? '1px solid #F3C1C1' : '1px solid #16A34A',
                    borderRadius: 10,
                    background: '#FFFFFF',
                    font: '600 13px var(--font-body)',
                    color: selectedItem.isActive ? '#A61B1B' : '#126B34',
                    cursor: 'pointer',
                  }}
                >
                  {selectedItem.isActive ? 'Deactivate' : 'Reactivate'}
                </button>
              )}
              <span style={{ flex: 1 }} />
              <button
                type="button"
                disabled={mutating}
                onClick={() => {
                  if (isCreating) {
                    setIsCreating(false);
                    if (items[0]) handleSelectRow(items[0]);
                  } else if (selectedItem) {
                    populateFormFromItem(activeSlug, selectedItem);
                  }
                }}
                style={{
                  height: 40,
                  padding: '0 14px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 10,
                  background: 'var(--c-card)',
                  font: '600 13px var(--font-body)',
                  color: 'var(--c-text)',
                  cursor: 'pointer',
                }}
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={mutating}
                onClick={() => void handleSaveRecord()}
                style={{
                  height: 40,
                  padding: '0 16px',
                  border: 0,
                  borderRadius: 10,
                  background: 'var(--c-primary)',
                  font: '600 13px var(--font-body)',
                  color: '#FFFFFF',
                  cursor: 'pointer',
                }}
              >
                {mutating ? 'Saving…' : isCreating ? `Create ${activeMeta.singular}` : 'Save'}
              </button>
            </div>
          )}

          {!isCreating && selectedItem && (
            <p style={{ margin: 0, fontSize: 12, color: 'var(--c-text-faint)' }}>
              Used by {assetCount.toLocaleString('en-US')} assets, so it can be deactivated but never deleted.
            </p>
          )}
        </div>
      </aside>
    );
  }

  return (
    <AppShell activeModule="masters">
      <PageHeader
        module="masters"
        breadcrumbs={[{ label: 'Register' }, { label: 'Masters' }]}
        title="Masters"
        hideSampleLabel
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 10 }}>
            <button
              type="button"
              disabled={exporting}
              onClick={() => void handleExportCsv()}
              style={{
                height: 40,
                padding: '0 14px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 10,
                background: 'var(--c-card)',
                font: '600 14px var(--font-body)',
                color: 'var(--c-text)',
                cursor: exporting ? 'default' : 'pointer',
              }}
            >
              {exporting ? 'Exporting…' : 'Export'}
            </button>
            {canManage && activeSlug !== 'custom-fields' && activeSlug !== 'lookup-lists' && (
              <button
                type="button"
                onClick={() => {
                  setImportError(null);
                  setImportFileName(`${activeSlug}_import.csv`);
                  setImportCsvText('');
                  setImportSkipErrors(true);
                  setImportPreview(null);
                  setImportCommitted(null);
                  setRevertKeyInput('');
                  setImportRevertedCount(null);
                  setImportOpen(true);
                }}
                style={{
                  height: 40,
                  padding: '0 14px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 10,
                  background: 'var(--c-card)',
                  font: '600 14px var(--font-body)',
                  color: 'var(--c-text)',
                  cursor: 'pointer',
                }}
              >
                Import
              </button>
            )}
            {canManage && (
              <button
                type="button"
                onClick={handleStartCreate}
                style={{
                  height: 40,
                  padding: '0 16px',
                  border: 0,
                  borderRadius: 10,
                  background: 'var(--c-primary)',
                  font: '600 14px var(--font-body)',
                  color: '#FFFFFF',
                  cursor: 'pointer',
                }}
              >
                + Add {activeMeta.singular}
              </button>
            )}
          </div>
        }
      />

      {feedback && (
        <div
          role="status"
          style={{
            padding: '10px 14px',
            borderRadius: 10,
            background: '#FCF6E6',
            color: '#855A02',
            fontSize: 13,
            fontWeight: 600,
            display: 'flex',
            justifyContent: 'space-between',
            alignItems: 'center',
            gap: 12,
          }}
        >
          <span>{feedback}</span>
          <button
            type="button"
            aria-label="Dismiss notice"
            onClick={() => setFeedback(null)}
            style={{ border: 0, background: 'transparent', color: '#855A02', fontWeight: 700, cursor: 'pointer' }}
          >
            ×
          </button>
        </div>
      )}

      {error && <ErrorBanner message={error} onRetry={() => void loadList()} />}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        {/* Left 11 Master Lists Menu */}
        <nav
          aria-label="Master lists"
          style={{
            flex: '1 1 225px',
            maxWidth: 265,
            minWidth: 0,
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            borderRadius: 14,
            padding: 8,
            display: 'flex',
            flexDirection: 'column',
            gap: 2,
          }}
        >
          {DEFAULT_LISTS.map((m) => {
            const cur = m.slug === activeSlug;
            const count = summary?.lists.find((l) => l.slug === m.slug)?.activeCount;
            return (
              <button
                key={m.slug}
                type="button"
                aria-current={cur ? 'page' : undefined}
                onClick={() => {
                  if (m.slug === activeSlug) return;
                  navigate(`/masters/${m.slug}`);
                }}
                style={{
                  display: 'flex',
                  alignItems: 'center',
                  gap: 10,
                  padding: '9px 10px',
                  border: 0,
                  borderRadius: 9,
                  background: cur ? '#FCF6E6' : 'transparent',
                  color: cur ? '#855A02' : 'var(--c-text-2)',
                  font: `${cur ? 600 : 500} 13px var(--font-body)`,
                  textAlign: 'left',
                  cursor: 'pointer',
                }}
              >
                <span style={{ flex: 1 }}>{m.name}</span>
                <span
                  className="tabular-nums"
                  style={{ fontSize: 12, color: cur ? '#855A02' : 'var(--c-text-faint)' }}
                >
                  {count !== undefined ? count.toLocaleString('en-US') : '…'}
                </span>
              </button>
            );
          })}
        </nav>

        {/* Middle Live Table Card */}
        <section
          ref={tableCardRef}
          aria-label={activeMeta.name}
          style={{
            flex: '999 1 510px',
            minWidth: 0,
            background: 'var(--c-card)',
            border: '1px solid var(--c-border)',
            borderRadius: 14,
            overflow: 'hidden',
          }}
        >
          <div
            style={{
              display: 'flex',
              flexWrap: 'wrap',
              alignItems: 'center',
              gap: 10,
              padding: '14px 16px',
              borderBottom: '1px solid var(--c-row-divider)',
            }}
          >
            <h2 style={{ margin: 0, flex: 1, fontFamily: 'var(--font-heading)', fontSize: 17, fontWeight: 700 }}>
              {activeMeta.name}{' '}
              <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--c-text-faint)' }}>
                · {total.toLocaleString('en-US')} {statusFilter === 'all' ? 'total' : statusFilter}
              </span>
            </h2>
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                height: 36,
                padding: '0 10px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 10,
                color: 'var(--c-text-muted)',
                flex: '0 1 220px',
              }}
            >
              <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" aria-hidden="true">
                <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />
              </svg>
              <span className="sr-only">Search {activeMeta.name.toLowerCase()}</span>
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder={`Search ${activeMeta.name.toLowerCase()}`}
                style={{ flex: 1, minWidth: 0, border: 0, outline: 0, font: '400 13px var(--font-body)', background: 'transparent', color: 'var(--c-text)' }}
              />
            </label>
            <select
              aria-label="Filter by status"
              value={statusFilter}
              onChange={(e) => {
                setStatusFilter(e.target.value as 'active' | 'inactive' | 'all');
                setPage(1);
              }}
              style={{ height: 36, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 10, background: 'var(--c-card)', fontSize: 13 }}
            >
              <option value="active">Active</option>
              <option value="inactive">Inactive</option>
              <option value="all">All statuses</option>
            </select>
          </div>
          {renderTable()}
        </section>

        {/* Right Live Edit / Create Panel */}
        {renderRightPanel()}
      </div>

      {/* ---- MODAL 1: Add / Edit Custom Field ---- */}
      <ModalWindow
        open={cfModal !== null}
        onClose={() => !mutating && setCfModal(null)}
        module="masters"
        width={600}
        title={cfModal?.mode === 'edit' ? `Edit field: ${cfLabel}` : 'Add custom field'}
        subtitle={cfModal ? `${cfModal.scopeName}` : ''}
        footer={
          <>
            {cfModal?.mode === 'edit' && cfModal.id && (
              <button
                type="button"
                disabled={mutating}
                onClick={async () => {
                  const ok = await handleToggleActive(
                    'custom-fields',
                    cfModal.id!,
                    cfModal.isActive === false,
                    (msg) => setCfError(msg || null),
                  );
                  if (ok) setCfModal(null);
                }}
                style={{
                  marginRight: 'auto',
                  height: 40,
                  padding: '0 14px',
                  border: cfModal.isActive === false ? '1px solid #16A34A' : '1px solid #F3C1C1',
                  borderRadius: 10,
                  background: '#FFFFFF',
                  color: cfModal.isActive === false ? '#126B34' : '#A61B1B',
                  font: '600 13px var(--font-body)',
                  cursor: 'pointer',
                }}
              >
                {cfModal.isActive === false ? 'Reactivate' : 'Deactivate'}
              </button>
            )}
            <button
              type="button"
              disabled={mutating}
              onClick={() => setCfModal(null)}
              style={{ height: 40, padding: '0 16px', border: '1px solid var(--c-border-input)', borderRadius: 10, background: 'var(--c-card)', font: '600 14px var(--font-body)', cursor: 'pointer' }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={mutating}
              onClick={() => void handleSaveCustomField()}
              style={{ height: 40, padding: '0 18px', border: 0, borderRadius: 10, background: 'var(--c-primary)', color: '#FFFFFF', font: '600 14px var(--font-body)', cursor: 'pointer' }}
            >
              {mutating ? 'Saving…' : cfModal?.mode === 'edit' ? 'Save field' : 'Add field'}
            </button>
          </>
        }
      >
        {cfModal && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {cfError && (
              <div style={{ padding: 10, borderRadius: 8, background: '#FDECEC', color: '#A61B1B', fontSize: 13 }}>
                {cfError}
              </div>
            )}

            {activeSlug === 'custom-fields' && cfModal.mode === 'create' && (
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Applies to category
                <select
                  value={cfModal.scopeId}
                  onChange={(e) => {
                    const cat = summary?.lookups.categories.find((c) => c.id === e.target.value);
                    if (cat) setCfModal({ ...cfModal, scopeId: cat.id, scopeName: cat.name });
                  }}
                  style={selectStyle}
                >
                  {(summary?.lookups.categories ?? []).map((c) => (
                    <option key={c.id} value={c.id}>{c.name}</option>
                  ))}
                </select>
              </label>
            )}

            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Label shown to users
                <input
                  type="text"
                  value={cfLabel}
                  onChange={(e) => {
                    const val = e.target.value;
                    setCfLabel(val);
                    if (!cfKeyTouched) setCfKey(slugifyFieldKey(val));
                  }}
                  placeholder="e.g. Screen size"
                  style={inputStyle}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Key (for import and API)
                <input
                  type="text"
                  value={cfKey}
                  onChange={(e) => {
                    setCfKeyTouched(true);
                    setCfKey(e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, ''));
                  }}
                  className="mono"
                  style={inputStyle}
                />
              </label>
            </div>

            <fieldset style={{ margin: 0, padding: 0, border: 0 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 8 }}>Field type</legend>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 8 }}>
                {FIELD_TYPE_OPTIONS.map((t) => {
                  const on = cfType === t.value;
                  return (
                    <button
                      key={t.value}
                      type="button"
                      aria-pressed={on}
                      onClick={() => setCfType(t.value)}
                      style={{
                        height: 40,
                        border: on ? '2px solid #CA8A04' : '1px solid var(--c-border-input)',
                        borderRadius: 10,
                        background: on ? '#FCF6E6' : 'var(--c-card)',
                        font: '600 13px var(--font-body)',
                        color: on ? '#855A02' : 'var(--c-text-2)',
                        cursor: 'pointer',
                      }}
                    >
                      {t.label}
                    </button>
                  );
                })}
              </div>
            </fieldset>

            {cfType === 'dropdown' && (
              <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
                <span style={{ fontSize: 13, fontWeight: 600 }}>Dropdown options</span>
                <div style={{ display: 'flex', flexWrap: 'wrap', gap: 6, alignItems: 'center' }}>
                  {cfOptions.map((o) => (
                    <span
                      key={o}
                      style={{
                        display: 'inline-flex',
                        alignItems: 'center',
                        gap: 6,
                        padding: '4px 8px 4px 10px',
                        borderRadius: 999,
                        background: '#FCF6E6',
                        color: '#855A02',
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      {o}
                      <button
                        type="button"
                        aria-label={`Remove ${o}`}
                        onClick={() => setCfOptions((prev) => prev.filter((item) => item !== o))}
                        style={{ border: 0, background: 'transparent', color: '#855A02', cursor: 'pointer', fontWeight: 700 }}
                      >
                        ×
                      </button>
                    </span>
                  ))}
                  <input
                    type="text"
                    value={cfNewOption}
                    onChange={(e) => setCfNewOption(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === 'Enter' && cfNewOption.trim()) {
                        e.preventDefault();
                        addCfOption();
                      }
                    }}
                    placeholder="Add option + Enter"
                    aria-label="Add option"
                    style={{ height: 30, padding: '0 10px', border: '1px dashed #E3C77A', borderRadius: 999, fontSize: 12, width: 150 }}
                  />
                  <button
                    type="button"
                    disabled={!cfNewOption.trim()}
                    onClick={addCfOption}
                    style={{
                      height: 30,
                      padding: '0 10px',
                      border: 0,
                      borderRadius: 999,
                      background: '#FCF6E6',
                      color: '#855A02',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: cfNewOption.trim() ? 'pointer' : 'default',
                    }}
                  >
                    + Add
                  </button>
                </div>
              </div>
            )}

            <div style={{ display: 'flex', flexDirection: 'column', gap: 8 }}>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', border: '1px solid var(--c-row-divider)', borderRadius: 10, fontSize: 13, fontWeight: 600 }}>
                <span>Required (asset cannot be saved without it)</span>
                <input type="checkbox" checked={cfMandatory} onChange={(e) => setCfMandatory(e.target.checked)} />
              </label>
              <label style={{ display: 'flex', alignItems: 'center', justifyContent: 'space-between', padding: '10px 12px', border: '1px solid var(--c-row-divider)', borderRadius: 10, fontSize: 13, fontWeight: 600 }}>
                <span>Show on Chainway handheld</span>
                <input type="checkbox" checked={cfMobile} onChange={(e) => setCfMobile(e.target.checked)} />
              </label>
            </div>
          </div>
        )}
      </ModalWindow>

      {/* ---- MODAL 2: Live CSV Import with Dry-Run Preview & Revert Key ---- */}
      <ModalWindow
        open={importOpen}
        onClose={() => !mutating && setImportOpen(false)}
        module="masters"
        width={640}
        title={`Import ${activeMeta.name.toLowerCase()}`}
        subtitle="Dry-run checked before anything is saved · includes one-time Revert Key"
        footer={
          <>
            <button
              type="button"
              disabled={mutating}
              onClick={() => setImportOpen(false)}
              style={{ height: 40, padding: '0 16px', border: '1px solid var(--c-border-input)', borderRadius: 10, background: 'var(--c-card)', font: '600 14px var(--font-body)', cursor: 'pointer' }}
            >
              Close
            </button>
            {!importCommitted && !importPreview && (
              <button
                type="button"
                disabled={mutating || !importCsvText.trim()}
                onClick={() => void handleImportPreview()}
                style={{ height: 40, padding: '0 18px', border: 0, borderRadius: 10, background: 'var(--c-primary)', color: '#FFFFFF', font: '600 14px var(--font-body)', cursor: 'pointer' }}
              >
                {mutating ? 'Checking…' : 'Preview import'}
              </button>
            )}
            {!importCommitted && importPreview && (
              <>
                <button
                  type="button"
                  disabled={mutating}
                  onClick={() => setImportPreview(null)}
                  style={{ height: 40, padding: '0 14px', border: '1px solid var(--c-border-input)', borderRadius: 10, background: 'var(--c-card)', fontWeight: 600, fontSize: 13, cursor: 'pointer' }}
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={mutating || !importPreview.canCommit || (importPreview.errorCount > 0 && !importSkipErrors)}
                  onClick={() => void handleImportCommit()}
                  style={{ height: 40, padding: '0 18px', border: 0, borderRadius: 10, background: 'var(--c-primary)', color: '#FFFFFF', font: '600 14px var(--font-body)', cursor: 'pointer' }}
                >
                  {mutating ? 'Importing…' : `Confirm & Import (${importPreview.newCount + importPreview.updateCount})`}
                </button>
              </>
            )}
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {importError && (
            <div style={{ padding: 10, borderRadius: 8, background: '#FDECEC', color: '#A61B1B', fontSize: 13 }}>
              {importError}
            </div>
          )}

          {!importCommitted ? (
            !importPreview ? (
              <>
                <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 12, padding: 12, borderRadius: 10, background: 'var(--c-subtle)', fontSize: 13 }}>
                  <span>Download the sample CSV template for {activeMeta.name}.</span>
                  <button
                    type="button"
                    onClick={() => void handleDownloadImportTemplate()}
                    style={{ height: 34, padding: '0 12px', borderRadius: 8, border: '1px solid var(--c-border-input)', background: 'var(--c-card)', fontSize: 12, fontWeight: 600, cursor: 'pointer' }}
                  >
                    Download CSV template
                  </button>
                </div>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Upload CSV file
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.target.value = '';
                      if (!file) return;
                      setImportFileName(file.name);
                      const reader = new FileReader();
                      reader.onload = () => setImportCsvText(String(reader.result ?? ''));
                      reader.readAsText(file);
                    }}
                  />
                </label>
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Or paste CSV content
                  <textarea
                    rows={6}
                    value={importCsvText}
                    onChange={(e) => setImportCsvText(e.target.value)}
                    className="mono"
                    style={{ padding: 10, border: '1px solid var(--c-border-input)', borderRadius: 10, fontSize: 12 }}
                  />
                </label>
              </>
            ) : (
              <>
                <div style={{ display: 'grid', gridTemplateColumns: 'repeat(3, minmax(0, 1fr))', gap: 10 }}>
                  <div style={{ padding: 12, borderRadius: 12, background: '#EAF7EF' }}>
                    <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#126B34' }}>New</span>
                    <span style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}>{importPreview.newCount}</span>
                  </div>
                  <div style={{ padding: 12, borderRadius: 12, background: '#E6F3FB' }}>
                    <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#035C8F' }}>Updates</span>
                    <span style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}>{importPreview.updateCount}</span>
                  </div>
                  <div style={{ padding: 12, borderRadius: 12, background: '#FDEEEE' }}>
                    <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: '#A61B1B' }}>Errors</span>
                    <span style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}>{importPreview.errorCount}</span>
                  </div>
                </div>
                <div style={{ maxHeight: 200, overflowY: 'auto', border: '1px solid var(--c-border)', borderRadius: 10 }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                        <th style={{ padding: '7px 10px' }}>Row</th>
                        <th style={{ padding: '7px 10px' }}>Key</th>
                        <th style={{ padding: '7px 10px' }}>Name</th>
                        <th style={{ padding: '7px 10px' }}>Result</th>
                      </tr>
                    </thead>
                    <tbody>
                      {importPreview.previewRows.map((r) => (
                        <tr key={r.rowNumber} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                          <td style={{ padding: '6px 10px' }}>{r.rowNumber}</td>
                          <td className="mono" style={{ padding: '6px 10px' }}>{r.keyLabel}</td>
                          <td style={{ padding: '6px 10px' }}>{r.nameLabel}</td>
                          <td style={{ padding: '6px 10px', color: r.action === 'error' ? '#A61B1B' : '#126B34', fontWeight: 600 }}>
                            {r.message}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                {importPreview.errorCount > 0 && (
                  <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', gap: 10, fontSize: 13 }}>
                    <label style={{ display: 'flex', alignItems: 'center', gap: 6 }}>
                      <input type="checkbox" checked={importSkipErrors} onChange={(e) => setImportSkipErrors(e.target.checked)} />
                      Skip error rows
                    </label>
                    <button
                      type="button"
                      onClick={downloadErrorRowsCsv}
                      style={{ border: 0, background: 'transparent', color: 'var(--c-primary)', fontWeight: 600, cursor: 'pointer' }}
                    >
                      Download error rows CSV
                    </button>
                  </div>
                )}
              </>
            )
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ padding: 14, borderRadius: 10, background: '#E7F6EC', color: '#126B34', fontSize: 13 }}>
                <strong>
                  Imported {importCommitted.importedCount} new and {importCommitted.updatedCount} updated record(s).
                </strong>
                <div style={{ marginTop: 6 }}>
                  One-time Revert Key:{' '}
                  <strong className="mono" data-testid="master-import-revert-key">
                    {importCommitted.revertKey}
                  </strong>
                </div>
              </div>
              {importRevertedCount !== null ? (
                <div style={{ padding: 12, borderRadius: 10, background: 'var(--c-subtle)', fontSize: 13, fontWeight: 600 }}>
                  Reverted {importRevertedCount} record(s) from this batch.
                </div>
              ) : (
                <div style={{ display: 'flex', gap: 8, alignItems: 'flex-end' }}>
                  <label style={{ flex: 1, display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                    Revert this import (enter Revert Key)
                    <input
                      type="text"
                      value={revertKeyInput}
                      onChange={(e) => setRevertKeyInput(e.target.value)}
                      placeholder={importCommitted.revertKey}
                      className="mono"
                      style={inputStyle}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={mutating || !revertKeyInput.trim()}
                    onClick={() => void handleImportRevert()}
                    style={{ height: 38, padding: '0 14px', borderRadius: 10, border: '1px solid #F3C1C1', background: '#FDEEEE', color: '#A61B1B', fontWeight: 700, fontSize: 13, cursor: 'pointer' }}
                  >
                    {mutating ? 'Reverting…' : 'Revert import'}
                  </button>
                </div>
              )}
            </div>
          )}
        </div>
      </ModalWindow>
    </AppShell>
  );
}
