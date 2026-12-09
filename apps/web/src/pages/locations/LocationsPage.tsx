import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams } from 'react-router-dom';
import { useAuth } from '../../context/AuthContext';
import { useBranch } from '../../context/BranchContext';
import { useJobs } from '../../context/JobsContext';
import { apiFetch, SessionExpiredError } from '../../lib/apiClient';
import { AppShell } from '../../components/shell/AppShell';
import { PageHeader } from '../../components/shell/PageHeader';
import { ModalWindow } from '../../components/overlay/ModalWindow';
import { ErrorBanner } from '../../components/feedback/ErrorBanner';
import { TableSkeleton } from '../../components/feedback/Skeleton';
import {
  formatDateShort,
  formatEpcChunks,
  formatRelativeAudit,
  type LocationDetailResponse,
  type LocationImportCommitResponse,
  type LocationImportPreviewResponse,
  type LocationTreeItem,
  type LocationTypeValue,
  type LocationsTreeResponse,
} from './locationsApi';
import { qrSvg } from '../../lib/codes';

type LocModal = 'add' | 'branch' | 'edit' | 'move' | 'levels' | 'tag' | 'import' | null;

const ICON_PATHS: Record<string, string> = {
  branch: 'M3 21h18M5 21V8l7-5 7 5v13M9 21v-6h6v6',
  building: 'M4 21V4h10v17M14 9h6v12M7 8h4M7 12h4M7 16h4',
  floor: 'M12 3l9 4.5-9 4.5-9-4.5zM3 12l9 4.5 9-4.5',
  department: 'M3 21h18M5 21V7l7-4 7 4v14M9 10h6M9 14h6',
  room: 'M4 4h16v16H4zM4 12h7M11 4v16',
  store: 'M3 9l9-6 9 6v11a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9zM9 21v-7h6v7',
  rack: 'M6 3h12v18H6zM6 9h12M6 15h12',
  shelf: 'M4 6h16M4 12h16M4 18h16M6 3v18M18 3v18',
  cabinet: 'M5 3h14v18H5zM5 12h14M10 7h4M10 16h4',
  yard: 'M3 18h18M5 18V9l4-3 4 3v9M15 18v-6h4v6',
  other: 'M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11z',
};

function iconPathForNode(node: { isBranchRoot?: boolean; type: string }): string {
  if (node.isBranchRoot) return ICON_PATHS.branch;
  return ICON_PATHS[node.type] ?? ICON_PATHS.room;
}

function defaultChildTypeForDepth(parentDepth: number): LocationTypeValue {
  if (parentDepth === 1) return 'building';
  if (parentDepth === 2) return 'floor';
  if (parentDepth === 3) return 'room';
  if (parentDepth === 4) return 'rack';
  return 'shelf';
}

function flattenTree(
  nodes: LocationTreeItem[],
  expanded: Set<string>,
  forceExpandAll: boolean,
): LocationTreeItem[] {
  const result: LocationTreeItem[] = [];
  const walk = (list: LocationTreeItem[]) => {
    for (const n of list) {
      result.push(n);
      if (n.children.length > 0 && (forceExpandAll || expanded.has(n.id))) {
        walk(n.children);
      }
    }
  };
  walk(nodes);
  return result;
}

function findNodeAndAncestors(
  nodes: LocationTreeItem[],
  predicate: (n: LocationTreeItem) => boolean,
  ancestors: string[] = [],
): { node: LocationTreeItem; ancestorIds: string[] } | null {
  for (const n of nodes) {
    if (predicate(n)) {
      return { node: n, ancestorIds: ancestors };
    }
    const found = findNodeAndAncestors(n.children, predicate, [...ancestors, n.id]);
    if (found) return found;
  }
  return null;
}

function collectSubtreeIds(node: LocationTreeItem | null): Set<string> {
  const ids = new Set<string>();
  if (!node) return ids;
  const walk = (n: LocationTreeItem) => {
    ids.add(n.id);
    for (const c of n.children) walk(c);
  };
  walk(node);
  return ids;
}

export function LocationsPage() {
  const { locationId: routeParam } = useParams<{ locationId?: string }>();
  const navigate = useNavigate();
  const { hasPermission } = useAuth();
  const { selectedBranch, branches, setBranchId, refreshBranches } = useBranch();
  const canViewAll = branches.some((b) => b.id === 'all');
  const canViewAssets = hasPermission('view_assets');
  const canViewAudits = hasPermission('view_audits');
  const { enqueueJob } = useJobs();

  const [searchInput, setSearchInput] = useState('');
  const [debouncedQ, setDebouncedQ] = useState('');
  const [includeInactive, setIncludeInactive] = useState(false);

  const [treeData, setTreeData] = useState<LocationsTreeResponse | null>(null);
  const [treeLoading, setTreeLoading] = useState(true);
  const [selectedKey, setSelectedKey] = useState<string>(routeParam ?? '');
  const [expandedIds, setExpandedIds] = useState<Set<string>>(() => new Set());

  const [detail, setDetail] = useState<LocationDetailResponse | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [toast, setToast] = useState<string | null>(null);
  const [modalError, setModalError] = useState<string | null>(null);
  const [mutating, setMutating] = useState(false);

  // Modal state
  const [modal, setModal] = useState<LocModal>(null);

  // Add / Branch / Edit form fields
  const [formType, setFormType] = useState<LocationTypeValue>('room');
  const [formCode, setFormCode] = useState('');
  const [formName, setFormName] = useState('');
  const [formCustodianId, setFormCustodianId] = useState('');
  const [formAuditFreq, setFormAuditFreq] = useState('');
  const [formTimeZone, setFormTimeZone] = useState('Asia/Dubai');
  const [formNotes, setFormNotes] = useState('');
  const [formCreateTag, setFormCreateTag] = useState(true);
  const [formEditTagAction, setFormEditTagAction] = useState<'keep' | 'create' | 'remove'>('keep');

  // Move modal state
  const [moveSource, setMoveSource] = useState<LocationDetailResponse | null>(null);
  const [moveTargetId, setMoveTargetId] = useState('');
  const [confirmCode, setConfirmCode] = useState('');
  const [draggedNodeId, setDraggedNodeId] = useState<string | null>(null);
  const [dragOverNodeId, setDragOverNodeId] = useState<string | null>(null);

  // Level names modal state
  const [levelDrafts, setLevelDrafts] = useState<Array<{ level: number; name: string; count: number }>>([]);

  // Replace tag modal state
  const [tagReason, setTagReason] = useState('Tag damaged or unreadable');
  const [tagMode, setTagMode] = useState<'rfid_qr' | 'qr_only'>('rfid_qr');

  // CSV Import modal state
  const [importFileName, setImportFileName] = useState('locations_import.csv');
  const [importCsvText, setImportCsvText] = useState('');
  const [importSkipErrors, setImportSkipErrors] = useState(true);
  const [importPreview, setImportPreview] = useState<LocationImportPreviewResponse | null>(null);
  const [importCommitted, setImportCommitted] = useState<LocationImportCommitResponse | null>(null);
  const [revertKeyInput, setRevertKeyInput] = useState('');
  const [importRevertedCount, setImportRevertedCount] = useState<number | null>(null);

  const treeSeqRef = useRef(0);
  const detailSeqRef = useRef(0);
  const toastTimerRef = useRef<number | null>(null);
  const selectedKeyRef = useRef(selectedKey);
  selectedKeyRef.current = selectedKey;
  const routeParamRef = useRef(routeParam);
  routeParamRef.current = routeParam;

  const canManage =
    treeData?.canManage ??
    (hasPermission('manage_locations') || hasPermission('location.manage'));

  function showToast(msg: string) {
    if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    setToast(msg);
    toastTimerRef.current = window.setTimeout(() => {
      setToast(null);
      toastTimerRef.current = null;
    }, 5000);
  }
  useEffect(() => {
    return () => {
      if (toastTimerRef.current !== null) window.clearTimeout(toastTimerRef.current);
    };
  }, []);

  // Debounce tree search
  useEffect(() => {
    const t = window.setTimeout(() => {
      setDebouncedQ(searchInput.trim());
    }, 200);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  // Sync URL param into selectedKey
  useEffect(() => {
    if (routeParam) {
      setSelectedKey(routeParam);
    }
  }, [routeParam]);

  // Fetch live location tree (does NOT depend on routeParam so clicking nodes never re-fetches the full tree!)
  const loadTree = useCallback(
    async (signal?: AbortSignal, overrides?: { includeInactive?: boolean; preferredKey?: string }) => {
      const seq = ++treeSeqRef.current;
      setTreeLoading(true);
      setError(null);
      try {
        const effectiveInactive = overrides?.includeInactive ?? includeInactive;
        const qs = new URLSearchParams();
        if (selectedBranch.id !== 'all') qs.set('branch', selectedBranch.id);
        if (debouncedQ) qs.set('q', debouncedQ);
        if (effectiveInactive) qs.set('includeInactive', 'true');

        const res = await apiFetch(`/api/locations/tree?${qs.toString()}`, { signal });
        if (!res.ok) {
          const b = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(b.error || 'Failed to load locations from PostgreSQL.');
        }
        const json = (await res.json()) as LocationsTreeResponse;
        if (seq !== treeSeqRef.current) return;
        setTreeData(json);

        // Compute next selection & expanded ancestors cleanly (no nested setState inside updater)
        const wanted = overrides?.preferredKey || selectedKeyRef.current || routeParamRef.current;
        let nextCode = '';
        const toExpand: string[] = [];

        if (wanted) {
          const match = findNodeAndAncestors(
            json.tree,
            (n) => n.id === wanted || n.code.toLowerCase() === wanted.toLowerCase(),
          );
          if (match) {
            nextCode = match.node.code;
            toExpand.push(...match.ancestorIds);
            if (match.node.children.length > 0) toExpand.push(match.node.id);
          }
        }
        if (!nextCode && json.tree[0]) {
          nextCode = json.tree[0].code;
          toExpand.push(json.tree[0].id);
        }

        if (toExpand.length > 0) {
          setExpandedIds((ex) => {
            const next = new Set(ex);
            for (const id of toExpand) next.add(id);
            return next;
          });
        }
        setSelectedKey(nextCode);
        if (nextCode && nextCode.toLowerCase() !== (routeParamRef.current ?? '').toLowerCase()) {
          navigate(`/locations/${encodeURIComponent(nextCode)}`, { replace: true });
        }
      } catch (err) {
        if (err instanceof SessionExpiredError) return;
        if ((err as DOMException)?.name === 'AbortError') return;
        if (seq === treeSeqRef.current) {
          setError((err as Error).message || 'Could not load location tree.');
        }
      } finally {
        if (seq === treeSeqRef.current) setTreeLoading(false);
      }
    },
    [selectedBranch.id, debouncedQ, includeInactive, navigate],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadTree(controller.signal);
    return () => controller.abort();
  }, [loadTree]);

  // Fetch live detail for selected location
  const loadDetail = useCallback(
    async (key: string, signal?: AbortSignal) => {
      if (!key) {
        setDetail(null);
        return;
      }
      const seq = ++detailSeqRef.current;
      setDetailLoading(true);
      setError(null);
      try {
        const res = await apiFetch(`/api/locations/${encodeURIComponent(key)}`, { signal });
        if (!res.ok) {
          if (res.status === 404) {
            if (seq === detailSeqRef.current) {
              setDetail(null);
              setError('Location not found or outside your branch scope.');
            }
            return;
          }
          const b = (await res.json().catch(() => ({}))) as { error?: string };
          throw new Error(b.error || 'Failed to load location details.');
        }
        const json = (await res.json()) as LocationDetailResponse;
        if (seq === detailSeqRef.current) {
          setDetail(json);
        }
      } catch (err) {
        if (err instanceof SessionExpiredError) return;
        if ((err as DOMException)?.name === 'AbortError') return;
        if (seq === detailSeqRef.current) {
          setError((err as Error).message || 'Could not load location details.');
        }
      } finally {
        if (seq === detailSeqRef.current) setDetailLoading(false);
      }
    },
    [],
  );

  useEffect(() => {
    const controller = new AbortController();
    void loadDetail(selectedKey, controller.signal);
    return () => controller.abort();
  }, [selectedKey, loadDetail]);

  function selectLocation(code: string, idToExpand?: string) {
    setSelectedKey(code);
    navigate(`/locations/${encodeURIComponent(code)}`, { replace: true });
    if (treeData) {
      const match = findNodeAndAncestors(
        treeData.tree,
        (n) => n.code.toLowerCase() === code.toLowerCase() || n.id === idToExpand,
      );
      if (match) {
        setExpandedIds((prev) => {
          const next = new Set(prev);
          for (const aid of match.ancestorIds) next.add(aid);
          if (match.node.children.length > 0) next.add(match.node.id);
          return next;
        });
      }
    }
  }

  function toggleExpand(id: string) {
    setExpandedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const flatVisibleNodes = useMemo(
    () => flattenTree(treeData?.tree ?? [], expandedIds, Boolean(debouncedQ)),
    [treeData?.tree, expandedIds, debouncedQ],
  );

  // Build flat move targets list (all active locations in tree)
  const moveTargets = useMemo(() => {
    if (!treeData || !moveSource) return [];
    const sourceNodeMatch = findNodeAndAncestors(treeData.tree, (n) => n.id === moveSource.id);
    const forbiddenIds = collectSubtreeIds(sourceNodeMatch?.node ?? null);
    const allNodes = flattenTree(treeData.tree, new Set(), true).filter((n) => n.isActive);
    return allNodes.map((n) => {
      const isSelf = n.id === moveSource.id;
      const isDescendant = !isSelf && forbiddenIds.has(n.id);
      const isCurrentParent = n.id === moveSource.parentId;
      const disabled = isSelf || isDescendant || isCurrentParent;
      const note = isSelf
        ? 'Selected location'
        : isDescendant
          ? 'Can’t move into itself'
          : isCurrentParent
            ? 'Current parent'
            : n.typeLabel;
      return {
        node: n,
        disabled,
        note,
      };
    });
  }, [treeData, moveSource]);

  const selectedMoveTargetNode = useMemo(
    () => moveTargets.find((t) => t.node.id === moveTargetId)?.node ?? null,
    [moveTargets, moveTargetId],
  );

  const selectedMoveTargetBreadcrumb = useMemo(() => {
    if (!treeData || !selectedMoveTargetNode || !moveSource) return '';
    const found = findNodeAndAncestors(treeData.tree, (n) => n.id === selectedMoveTargetNode.id);
    if (!found) return `${selectedMoveTargetNode.name} › ${moveSource.name}`;
    const allFlat = flattenTree(treeData.tree, new Set(), true);
    const nameById = new Map(allFlat.map((n) => [n.id, n.name]));
    const parts = found.ancestorIds.map((id) => nameById.get(id)).filter(Boolean);
    return [...parts, selectedMoveTargetNode.name, moveSource.name].join(' › ');
  }, [treeData, selectedMoveTargetNode, moveSource]);

  // Open modal helpers
  function openAddBranchModal() {
    setModalError(null);
    setFormCode('');
    setFormName('');
    setFormTimeZone('Asia/Dubai');
    setFormCustodianId('');
    setFormAuditFreq('30');
    setFormNotes('');
    setFormCreateTag(true);
    setModal('branch');
  }

  function openAddChildModal() {
    if (!detail) return;
    setModalError(null);
    setFormType(defaultChildTypeForDepth(detail.depth));
    setFormCode(`${detail.code.replace(/-ROOT$/i, '')}-`);
    setFormName('');
    setFormCustodianId('');
    setFormAuditFreq('');
    setFormNotes('');
    setFormCreateTag(true);
    setModal('add');
  }

  function openEditModal() {
    if (!detail) return;
    setModalError(null);
    setFormType(detail.type);
    setFormCode(detail.code);
    setFormName(detail.name);
    setFormCustodianId(detail.custodian?.id ?? '');
    setFormAuditFreq(detail.auditFrequencyDays ? String(detail.auditFrequencyDays) : '');
    setFormTimeZone(detail.timeZone || 'Asia/Dubai');
    setFormNotes(detail.notes ?? '');
    setFormEditTagAction('keep');
    setModal('edit');
  }

  function openMoveModal(source: LocationDetailResponse, preselectedTargetId?: string) {
    setModalError(null);
    setMoveSource(source);
    setConfirmCode('');
    if (preselectedTargetId) {
      setMoveTargetId(preselectedTargetId);
    } else if (treeData) {
      const sourceMatch = findNodeAndAncestors(treeData.tree, (n) => n.id === source.id);
      const forbidden = collectSubtreeIds(sourceMatch?.node ?? null);
      const firstValid = flattenTree(treeData.tree, new Set(), true).find(
        (n) => n.isActive && !forbidden.has(n.id) && n.id !== source.parentId,
      );
      setMoveTargetId(firstValid?.id ?? '');
    }
    setModal('move');
  }

  function openLevelsModal() {
    setModalError(null);
    setLevelDrafts((treeData?.levels ?? []).map((l) => ({ ...l })));
    setModal('levels');
  }

  function openTagModal() {
    setModalError(null);
    setTagReason('Tag damaged or unreadable');
    setTagMode('rfid_qr');
    setModal('tag');
  }

  function openImportModal() {
    setModalError(null);
    setImportFileName('locations_import.csv');
    setImportCsvText('');
    setImportSkipErrors(true);
    setImportPreview(null);
    setImportCommitted(null);
    setRevertKeyInput('');
    setImportRevertedCount(null);
    setModal('import');
  }

  const draggedInvalidTargets = useMemo(() => {
    const set = new Set<string>();
    if (!draggedNodeId || !treeData) return set;
    const match = findNodeAndAncestors(treeData.tree, (n) => n.id === draggedNodeId);
    if (!match) return set;
    for (const id of collectSubtreeIds(match.node)) set.add(id);
    if (match.node.parentId) set.add(match.node.parentId);
    return set;
  }, [draggedNodeId, treeData]);

  // Drag-and-drop initiation on tree
  async function handleDropLocation(dragId: string, targetNode: LocationTreeItem) {
    setDraggedNodeId(null);
    setDragOverNodeId(null);
    if (!canManage || !targetNode.isActive || dragId === targetNode.id || !treeData) return;

    const dragMatch = findNodeAndAncestors(treeData.tree, (n) => n.id === dragId);
    if (!dragMatch || dragMatch.node.isBranchRoot) return;
    const forbidden = collectSubtreeIds(dragMatch.node);
    if (forbidden.has(targetNode.id) || targetNode.id === dragMatch.node.parentId) return;

    try {
      const res = await apiFetch(`/api/locations/${encodeURIComponent(dragId)}`);
      if (!res.ok) {
        const b = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(b.error || 'Could not load location details for move.');
      }
      const srcDetail = (await res.json()) as LocationDetailResponse;
      openMoveModal(srcDetail, targetNode.id);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message || 'Could not start location move.');
    }
  }

  // Live API downloads (ZPL, Export CSV, Import Template CSV)
  async function handleDownloadTagZpl(targetId?: string, targetCode?: string) {
    const id = targetId ?? detail?.id;
    const code = targetCode ?? detail?.code;
    if (!id || !code) return;
    try {
      const res = await apiFetch(`/api/locations/${encodeURIComponent(id)}/tag/zpl`);
      if (!res.ok) throw new Error('Failed to generate ZPL label.');
      const blob = await res.blob();
      const fileName = `LOC-${code}.zpl`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);

      enqueueJob({
        title: `Location tag ZPL · ${code}`,
        kind: 'zpl',
        status: 'ready',
        progress: 100,
        detail: `${fileName} · Zebra ZPL II (RFID + QR)`,
        format: 'ZPL',
        fileName,
      });
      showToast(`Downloaded ${fileName} (ready for Zebra RFID printer).`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    }
  }

  async function handleExportCsv() {
    try {
      const qs = new URLSearchParams();
      if (selectedBranch.id !== 'all') qs.set('branch', selectedBranch.id);
      if (includeInactive) qs.set('includeInactive', 'true');
      const res = await apiFetch(`/api/locations/export?${qs.toString()}`);
      if (!res.ok) throw new Error('Failed to export locations CSV.');
      const blob = await res.blob();
      const fileName = `rfidams-locations-${new Date().toISOString().slice(0, 10)}.csv`;
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);

      enqueueJob({
        title: `Locations hierarchy export`,
        kind: 'export',
        status: 'ready',
        progress: 100,
        detail: `${fileName} · UTF-8 CSV`,
        format: 'CSV',
        fileName,
      });
      showToast(`Exported live locations to ${fileName}.`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setError((err as Error).message);
    }
  }

  async function handleDownloadImportTemplate() {
    try {
      const res = await apiFetch('/api/locations/import/template');
      if (!res.ok) throw new Error('Failed to download template.');
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = 'rfidams-locations-import-template.csv';
      document.body.appendChild(a);
      a.click();
      a.remove();
      window.setTimeout(() => URL.revokeObjectURL(url), 5000);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setModalError((err as Error).message);
    }
  }

  // Modal submit handlers
  async function handleCreateBranch() {
    setModalError(null);
    if (!formCode.trim() || !formName.trim()) {
      setModalError('Branch code and name are required.');
      return;
    }
    setMutating(true);
    try {
      const res = await apiFetch('/api/locations/branches', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: formCode.trim(),
          name: formName.trim(),
          timeZone: formTimeZone.trim() || 'Asia/Dubai',
          custodianEmployeeId: formCustodianId || null,
          auditFrequencyDays: formAuditFreq ? Number(formAuditFreq) : null,
          createTag: formCreateTag,
          notes: formNotes.trim() || null,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        branch?: { branchId?: string; code: string; name: string; locationId: string };
      };
      if (!res.ok) throw new Error(body.error || 'Failed to create branch.');

      setModal(null);
      await refreshBranches();
      if (body.branch?.code) {
        selectedKeyRef.current = body.branch.code;
        setSelectedKey(body.branch.code);
        navigate(`/locations/${encodeURIComponent(body.branch.code)}`, { replace: true });
      }
      if (selectedBranch.id !== 'all') {
        setBranchId(body.branch?.branchId ?? 'all');
      } else {
        await loadTree(undefined, { preferredKey: body.branch?.code });
      }
      showToast(`Created branch "${body.branch?.name}" in PostgreSQL.`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setModalError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleCreateChildLocation() {
    if (!detail) return;
    setModalError(null);
    if (!formCode.trim() || !formName.trim()) {
      setModalError('Location code and name are required.');
      return;
    }
    setMutating(true);
    try {
      const res = await apiFetch('/api/locations', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          parentId: detail.id,
          type: formType,
          code: formCode.trim(),
          name: formName.trim(),
          custodianEmployeeId: formCustodianId || null,
          auditFrequencyDays: formAuditFreq ? Number(formAuditFreq) : null,
          createTag: formCreateTag,
          notes: formNotes.trim() || null,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        location?: { id: string; code: string; name: string };
      };
      if (!res.ok) throw new Error(body.error || 'Failed to create location.');

      setModal(null);
      await loadTree();
      if (body.location?.code) {
        selectLocation(body.location.code, body.location.id);
      }
      showToast(`Added "${body.location?.name}" (${body.location?.code}) inside ${detail.name}.`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setModalError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleSaveEdit() {
    if (!detail) return;
    setModalError(null);
    if (!formCode.trim() || !formName.trim()) {
      setModalError('Location code and name are required.');
      return;
    }
    setMutating(true);
    try {
      const res = await apiFetch(`/api/locations/${detail.id}`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          code: formCode.trim(),
          name: formName.trim(),
          type: formType,
          custodianEmployeeId: formCustodianId || null,
          auditFrequencyDays: formAuditFreq ? Number(formAuditFreq) : null,
          timeZone: detail.isBranchRoot ? formTimeZone.trim() || 'Asia/Dubai' : undefined,
          notes: formNotes.trim() || null,
          tagAction: formEditTagAction,
          version: detail.version,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        location?: { id: string; code: string; name: string };
      };
      if (!res.ok) throw new Error(body.error || 'Failed to update location.');

      setModal(null);
      if (detail.isBranchRoot) await refreshBranches();
      const nextCode = body.location?.code ?? detail.code;
      const codeChanged = nextCode.toLowerCase() !== detail.code.toLowerCase();
      selectedKeyRef.current = nextCode;
      if (codeChanged) {
        setSelectedKey(nextCode);
        navigate(`/locations/${encodeURIComponent(nextCode)}`, { replace: true });
      }
      await loadTree(undefined, { preferredKey: nextCode });
      if (!codeChanged) {
        await loadDetail(nextCode);
      }
      showToast(`Saved changes to ${body.location?.name}.`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setModalError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleToggleActive(activate: boolean, inModal = true) {
    if (!detail) return;
    if (inModal) setModalError(null);
    else setError(null);
    setMutating(true);
    try {
      const res = await apiFetch(
        `/api/locations/${detail.id}/${activate ? 'reactivate' : 'deactivate'}`,
        { method: 'POST' },
      );
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error || 'Action failed.');

      setModal(null);
      if (detail.isBranchRoot) await refreshBranches();
      if (!activate && !includeInactive) {
        setIncludeInactive(true);
        await loadTree(undefined, { includeInactive: true, preferredKey: detail.code });
      } else {
        await loadTree(undefined, { preferredKey: detail.code });
      }
      await loadDetail(detail.code);
      showToast(
        activate
          ? `Reactivated ${detail.name} (${detail.code}).`
          : `Deactivated ${detail.name} (${detail.code}). You can reactivate it anytime via "Show inactive".`,
      );
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      const msg = (err as Error).message;
      if (inModal) setModalError(msg);
      else setError(msg);
    } finally {
      setMutating(false);
    }
  }

  async function handleConfirmMove() {
    if (!moveSource || !moveTargetId) return;
    setModalError(null);
    setMutating(true);
    try {
      const res = await apiFetch(`/api/locations/${moveSource.id}/move`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          targetParentId: moveTargetId,
          confirmCode: confirmCode.trim(),
        }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        movedAssets?: number;
        movedChildren?: number;
        targetParentName?: string;
      };
      if (!res.ok) throw new Error(body.error || 'Move failed.');

      enqueueJob({
        title: `Moved ${moveSource.name} (${(body.movedAssets ?? 0).toLocaleString('en-US')} assets) → ${body.targetParentName ?? 'new parent'}`,
        kind: 'move',
        status: 'ready',
        progress: 100,
        detail: `${body.movedChildren ?? 0} sub-location(s) & ${(body.movedAssets ?? 0).toLocaleString('en-US')} asset(s) updated in PostgreSQL`,
      });
      setModal(null);
      const movedCode = moveSource.code;
      const movedId = moveSource.id;
      const wasSelected = movedCode.toLowerCase() === selectedKeyRef.current.toLowerCase();
      selectedKeyRef.current = movedCode;
      if (!wasSelected) {
        setSelectedKey(movedCode);
        navigate(`/locations/${encodeURIComponent(movedCode)}`, { replace: true });
      }
      await loadTree(undefined, { preferredKey: movedCode });
      if (wasSelected) {
        await loadDetail(movedCode);
      } else {
        selectLocation(movedCode, movedId);
      }
      showToast(
        `Moved ${moveSource.name} into ${body.targetParentName} (${(body.movedAssets ?? 0).toLocaleString('en-US')} asset paths updated).`,
      );
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setModalError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleSaveLevels() {
    setModalError(null);
    const cleaned = levelDrafts.map((l) => ({ level: l.level, name: l.name.trim() }));
    if (cleaned.some((l) => !l.name)) {
      setModalError('Every level must have a name.');
      return;
    }
    setMutating(true);
    try {
      const res = await apiFetch('/api/locations/levels', {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ levels: cleaned }),
      });
      const body = (await res.json().catch(() => ({}))) as { error?: string };
      if (!res.ok) throw new Error(body.error || 'Failed to save level names.');

      setModal(null);
      await loadTree();
      if (detail) await loadDetail(detail.code);
      showToast('Saved location level names across the company.');
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setModalError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleReplaceTag() {
    if (!detail) return;
    setModalError(null);
    setMutating(true);
    try {
      const res = await apiFetch(`/api/locations/${detail.id}/tag/replace`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ reason: tagReason, mode: tagMode }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        tag?: { newEpc: string | null; newQr: string };
      };
      if (!res.ok) throw new Error(body.error || 'Failed to replace location tag.');

      setModal(null);
      await loadTree();
      await loadDetail(detail.code);
      showToast(
        `Updated location tag for ${detail.code}. Click "Download tag ZPL" to print the new label.`,
      );
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setModalError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleImportPreview() {
    setModalError(null);
    if (!importCsvText.trim()) {
      setModalError('Upload a CSV file or paste CSV rows first.');
      return;
    }
    setMutating(true);
    try {
      const res = await apiFetch('/api/locations/import/preview', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ fileName: importFileName, csvText: importCsvText }),
      });
      const body = (await res.json().catch(() => ({}))) as LocationImportPreviewResponse & {
        error?: string;
      };
      if (!res.ok) throw new Error(body.error || 'Preview failed.');
      setImportPreview(body);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setModalError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleImportCommit() {
    setModalError(null);
    setMutating(true);
    try {
      const res = await apiFetch('/api/locations/import/commit', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          fileName: importFileName,
          csvText: importCsvText,
          skipErrors: importSkipErrors,
        }),
      });
      const body = (await res.json().catch(() => ({}))) as LocationImportCommitResponse & {
        error?: string;
      };
      if (!res.ok) throw new Error(body.error || 'Import commit failed.');
      setImportCommitted(body);
      await loadTree();
      if (detail) await loadDetail(detail.code);
      showToast(`Imported ${body.importedCount} location(s). Save your Revert Key: ${body.revertKey}`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setModalError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  async function handleImportRevert() {
    if (!importCommitted || !revertKeyInput.trim()) return;
    setModalError(null);
    setMutating(true);
    try {
      const res = await apiFetch(`/api/locations/import/${importCommitted.batchId}/revert`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ revertKey: revertKeyInput.trim() }),
      });
      const body = (await res.json().catch(() => ({}))) as {
        error?: string;
        revertedCount?: number;
      };
      if (!res.ok) throw new Error(body.error || 'Revert failed.');
      setImportRevertedCount(body.revertedCount ?? 0);
      await loadTree();
      if (detail) await loadDetail(detail.code);
      showToast(`Reverted ${body.revertedCount ?? 0} imported location(s).`);
    } catch (err) {
      if (err instanceof SessionExpiredError) return;
      setModalError((err as Error).message);
    } finally {
      setMutating(false);
    }
  }

  const summaryText = treeData
    ? `${treeData.summary.branchCount} branches · ${treeData.summary.locationCount.toLocaleString('en-US')} locations`
    : 'Loading…';

  const moveDisabled =
    !moveSource ||
    !moveTargetId ||
    confirmCode.trim().toUpperCase() !== moveSource.code.toUpperCase() ||
    moveSource.inProgressAudits.liveScanningCount > 0 ||
    mutating;

  const lastAuditBadge = formatRelativeAudit(detail?.stats.lastAuditedAt);
  const qrValue = detail?.locationTag.qrPayload ?? detail?.locationTag.qr ?? (detail ? `LOC:${detail.code}` : 'LOC:NONE');
  const qr = useMemo(() => qrSvg(qrValue), [qrValue]);

  return (
    <AppShell activeModule="locations">
      <PageHeader
        module="locations"
        breadcrumbs={[{ label: 'Register' }, { label: 'Locations' }]}
        title="Locations"
        count={summaryText}
        hideSampleLabel
        actions={
          <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
            {canManage && canViewAll && (
              <button
                type="button"
                onClick={openLevelsModal}
                style={{
                  height: 40,
                  padding: '0 14px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-card)',
                  font: '600 14px var(--font-body)',
                  color: 'var(--c-text)',
                  cursor: 'pointer',
                }}
              >
                Level names
              </button>
            )}
            <button
              type="button"
              onClick={() => void handleExportCsv()}
              style={{
                height: 40,
                padding: '0 14px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 14px var(--font-body)',
                color: 'var(--c-text)',
                cursor: 'pointer',
              }}
            >
              Export CSV
            </button>
            {canManage && (
              <button
                type="button"
                onClick={openImportModal}
                style={{
                  height: 40,
                  padding: '0 14px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-card)',
                  font: '600 14px var(--font-body)',
                  color: 'var(--c-text)',
                  cursor: 'pointer',
                }}
              >
                Import locations
              </button>
            )}
            {canManage && canViewAll && (
              <button
                type="button"
                onClick={openAddBranchModal}
                style={{
                  height: 40,
                  padding: '0 16px',
                  border: 0,
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-primary)',
                  font: '600 14px var(--font-body)',
                  color: '#FFFFFF',
                  cursor: 'pointer',
                }}
              >
                + Add branch
              </button>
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

      {error && <ErrorBanner message={error} onRetry={() => void loadTree()} />}

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16, alignItems: 'flex-start' }}>
        {/* Left Collapsible Location Tree */}
        <section
          aria-label="Location tree"
          style={{
            flex: '1 1 340px',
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
              padding: 14,
              borderBottom: '1px solid var(--c-row-divider)',
              display: 'flex',
              flexDirection: 'column',
              gap: 10,
            }}
          >
            <label
              style={{
                display: 'flex',
                alignItems: 'center',
                gap: 8,
                height: 38,
                padding: '0 12px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                color: 'var(--c-text-muted)',
              }}
            >
              <svg
                width="16"
                height="16"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="2"
                strokeLinecap="round"
                aria-hidden="true"
              >
                <path d="M11 18a7 7 0 1 0 0-14 7 7 0 0 0 0 14zM20 20l-4-4" />
              </svg>
              <span className="sr-only">Find a location</span>
              <input
                type="search"
                value={searchInput}
                onChange={(e) => setSearchInput(e.target.value)}
                placeholder="Find a location, code or tag"
                style={{
                  flex: 1,
                  minWidth: 0,
                  border: 0,
                  outline: 0,
                  font: '400 13px var(--font-body)',
                  color: 'var(--c-text)',
                  background: 'transparent',
                }}
              />
            </label>

            <div
              style={{
                display: 'flex',
                gap: 6,
                fontSize: 12,
                color: 'var(--c-text-muted)',
                alignItems: 'center',
                flexWrap: 'wrap',
              }}
            >
              Levels:
              {(treeData?.levels ?? []).map((lvl, idx) => (
                <span key={lvl.level} style={{ display: 'inline-flex', alignItems: 'center', gap: 5 }}>
                  {idx > 0 && <span aria-hidden="true">›</span>}
                  <span
                    style={{
                      padding: '2px 8px',
                      borderRadius: 'var(--r-pill)',
                      background: 'var(--m-locations-tint)',
                      color: 'var(--m-locations-text)',
                      fontWeight: 600,
                    }}
                  >
                    {lvl.name}
                  </span>
                </span>
              ))}
            </div>

            {((treeData?.summary.inactiveCount ?? 0) > 0 || includeInactive) && (
              <label
                style={{
                  display: 'inline-flex',
                  alignItems: 'center',
                  gap: 6,
                  fontSize: 12,
                  color: 'var(--c-text-muted)',
                  cursor: 'pointer',
                }}
              >
                <input
                  type="checkbox"
                  checked={includeInactive}
                  onChange={(e) => setIncludeInactive(e.target.checked)}
                />
                Show inactive ({treeData?.summary.inactiveCount ?? 0})
              </label>
            )}
          </div>

          <nav
            aria-label="Locations"
            style={{
              padding: 8,
              display: 'flex',
              flexDirection: 'column',
              gap: 1,
              maxHeight: 620,
              overflowY: 'auto',
            }}
          >
            {treeLoading && !treeData ? (
              <div style={{ padding: 12, fontSize: 13, color: 'var(--c-text-muted)' }}>
                Loading live location hierarchy…
              </div>
            ) : flatVisibleNodes.length === 0 ? (
              <div style={{ padding: 16, fontSize: 13, color: 'var(--c-text-muted)', textAlign: 'center' }}>
                {searchInput.trim() ? `No locations match "${searchInput.trim()}".` : 'No locations yet.'}
              </div>
            ) : (
              flatVisibleNodes.map((n) => {
                const isSelected =
                  detail?.id === n.id ||
                  n.code.toLowerCase() === selectedKey.toLowerCase() ||
                  n.id === selectedKey;
                const hasChildren = n.children.length > 0;
                const isExpanded = Boolean(debouncedQ) || expandedIds.has(n.id);
                const isDropTarget = dragOverNodeId === n.id && draggedNodeId !== n.id;

                return (
                  <div
                    key={n.id}
                    draggable={canManage && !n.isBranchRoot && n.isActive}
                    onDragStart={(e) => {
                      setDraggedNodeId(n.id);
                      e.dataTransfer.effectAllowed = 'move';
                      e.dataTransfer.setData('text/plain', n.id);
                    }}
                    onDragOver={(e) => {
                      if (draggedNodeId && !draggedInvalidTargets.has(n.id) && n.isActive) {
                        e.preventDefault();
                        setDragOverNodeId(n.id);
                      }
                    }}
                    onDragLeave={() => {
                      if (dragOverNodeId === n.id) setDragOverNodeId(null);
                    }}
                    onDrop={(e) => {
                      e.preventDefault();
                      const dragId = draggedNodeId || e.dataTransfer.getData('text/plain');
                      if (dragId) void handleDropLocation(dragId, n);
                    }}
                    onDragEnd={() => {
                      setDraggedNodeId(null);
                      setDragOverNodeId(null);
                    }}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 4,
                      padding: `4px 6px 4px ${6 + (n.depth - 1) * 16}px`,
                      borderRadius: 'var(--r-btn-sm)',
                      background: isDropTarget
                        ? '#CCFBF1'
                        : isSelected
                          ? 'var(--m-locations-tint)'
                          : 'transparent',
                      outline: isDropTarget ? '2px dashed var(--m-locations)' : undefined,
                      opacity: n.isActive ? 1 : 0.65,
                    }}
                  >
                    {hasChildren ? (
                      <button
                        type="button"
                        aria-label={isExpanded ? `Collapse ${n.name}` : `Expand ${n.name}`}
                        aria-expanded={isExpanded}
                        onClick={() => toggleExpand(n.id)}
                        style={{
                          width: 20,
                          height: 24,
                          border: 0,
                          background: 'transparent',
                          color: 'var(--c-text-muted)',
                          fontSize: 10,
                          cursor: 'pointer',
                          padding: 0,
                          flex: 'none',
                        }}
                      >
                        {isExpanded ? '▼' : '▶'}
                      </button>
                    ) : (
                      <span aria-hidden="true" style={{ width: 20, flex: 'none' }} />
                    )}

                    <button
                      type="button"
                      aria-current={isSelected ? 'location' : undefined}
                      onClick={() => selectLocation(n.code, n.id)}
                      style={{
                        flex: 1,
                        minWidth: 0,
                        display: 'flex',
                        alignItems: 'center',
                        gap: 8,
                        border: 0,
                        background: 'transparent',
                        padding: '3px 2px',
                        textAlign: 'left',
                        cursor: 'pointer',
                        color: isSelected ? 'var(--m-locations-text)' : 'var(--c-text)',
                        fontSize: 13,
                        fontWeight: isSelected || n.depth === 1 ? 600 : 500,
                      }}
                    >
                      <span
                        style={{
                          width: 22,
                          height: 22,
                          borderRadius: 6,
                          background: isSelected ? 'var(--m-locations)' : 'var(--m-locations-tint)',
                          flex: 'none',
                          display: 'flex',
                          alignItems: 'center',
                          justifyContent: 'center',
                        }}
                      >
                        <svg
                          width="13"
                          height="13"
                          viewBox="0 0 24 24"
                          fill="none"
                          stroke={isSelected ? '#FFFFFF' : '#0D9488'}
                          strokeWidth="2.2"
                          strokeLinecap="round"
                          strokeLinejoin="round"
                          aria-hidden="true"
                        >
                          <path d={iconPathForNode(n)} />
                        </svg>
                      </span>
                      <span
                        style={{
                          flex: 1,
                          minWidth: 0,
                          whiteSpace: 'nowrap',
                          overflow: 'hidden',
                          textOverflow: 'ellipsis',
                        }}
                      >
                        {n.name}
                        {!n.isActive && (
                          <span
                            style={{
                              marginLeft: 6,
                              fontSize: 10,
                              padding: '1px 5px',
                              borderRadius: 'var(--r-pill)',
                              background: '#FDECEC',
                              color: '#A61B1B',
                              fontWeight: 700,
                            }}
                          >
                            Inactive
                          </span>
                        )}
                      </span>
                      <span
                        className="tabular-nums"
                        style={{ fontSize: 12, color: 'var(--c-text-faint)' }}
                      >
                        {n.assetCount.toLocaleString('en-US')}
                      </span>
                    </button>
                  </div>
                );
              })
            )}
          </nav>
          <p
            style={{
              margin: 0,
              padding: '10px 14px 14px',
              fontSize: 12,
              color: 'var(--c-text-faint)',
              borderTop: '1px solid var(--c-row-divider)',
            }}
          >
            Drag a location onto another to move it with everything inside. Moves rewrite all asset
            paths atomically and are logged.
          </p>
        </section>

        {/* Right Selected Location Detail Workspace */}
        <div
          style={{
            flex: '999 1 600px',
            minWidth: 0,
            display: 'flex',
            flexDirection: 'column',
            gap: 16,
          }}
        >
          {detailLoading && !detail ? (
            <TableSkeleton rows={6} columns={5} />
          ) : !detail ? (
            <section
              style={{
                background: 'var(--c-card)',
                border: '1px solid var(--c-border)',
                borderRadius: 'var(--r-card)',
                padding: 24,
                fontSize: 14,
                color: 'var(--c-text-muted)',
              }}
            >
              Select a location from the tree to view its live assets, tags, settings, and
              sub-locations.
            </section>
          ) : (
            <>
              {/* Header + 4 Live KPI Cards */}
              <section
                style={{
                  background: 'var(--c-card)',
                  border: '1px solid var(--c-border)',
                  borderRadius: 'var(--r-card)',
                  padding: 18,
                  display: 'flex',
                  flexDirection: 'column',
                  gap: 16,
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    flexWrap: 'wrap',
                    justifyContent: 'space-between',
                    alignItems: 'flex-start',
                    gap: 12,
                  }}
                >
                  <div style={{ display: 'flex', flexDirection: 'column', gap: 4 }}>
                    <div
                      style={{
                        display: 'flex',
                        flexWrap: 'wrap',
                        alignItems: 'center',
                        gap: 6,
                        fontSize: 12,
                        color: 'var(--c-text-muted)',
                      }}
                    >
                      {detail.breadcrumbs.map((b, idx) => {
                        const isLast = idx === detail.breadcrumbs.length - 1;
                        return (
                          <span
                            key={b.id}
                            style={{ display: 'inline-flex', alignItems: 'center', gap: 6 }}
                          >
                            {idx > 0 && <span aria-hidden="true">›</span>}
                            {isLast ? (
                              <span style={{ color: 'var(--c-text)', fontWeight: 600 }}>
                                {b.name}
                              </span>
                            ) : (
                              <button
                                type="button"
                                onClick={() => selectLocation(b.code, b.id)}
                                style={{
                                  border: 0,
                                  background: 'transparent',
                                  padding: 0,
                                  color: 'var(--c-primary)',
                                  font: '500 12px var(--font-body)',
                                  cursor: 'pointer',
                                }}
                              >
                                {b.name}
                              </button>
                            )}
                          </span>
                        );
                      })}
                    </div>
                    <div style={{ display: 'flex', alignItems: 'center', gap: 10, flexWrap: 'wrap' }}>
                      <h2
                        style={{
                          margin: 0,
                          fontFamily: 'var(--font-heading)',
                          fontSize: 22,
                          fontWeight: 800,
                        }}
                      >
                        {detail.name}
                      </h2>
                      <span
                        style={{
                          padding: '3px 8px',
                          borderRadius: 'var(--r-pill)',
                          background: 'var(--m-locations-tint)',
                          color: 'var(--m-locations-text)',
                          fontSize: 12,
                          fontWeight: 600,
                        }}
                      >
                        {detail.typeLabel}
                      </span>
                      {!detail.isActive && (
                        <span
                          style={{
                            padding: '3px 8px',
                            borderRadius: 'var(--r-pill)',
                            background: '#FDECEC',
                            color: '#A61B1B',
                            fontSize: 12,
                            fontWeight: 700,
                          }}
                        >
                          Inactive
                        </span>
                      )}
                      <span
                        className="tabular-nums mono"
                        style={{ fontSize: 12, color: 'var(--c-text-faint)' }}
                      >
                        {detail.code}
                      </span>
                    </div>
                  </div>

                  <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
                    {canManage && (
                      <button
                        type="button"
                        onClick={openEditModal}
                        style={{
                          height: 36,
                          padding: '0 12px',
                          border: '1px solid var(--c-border-input)',
                          borderRadius: 'var(--r-md)',
                          background: 'var(--c-card)',
                          font: '600 13px var(--font-body)',
                          color: 'var(--c-text)',
                          cursor: 'pointer',
                        }}
                      >
                        Edit
                      </button>
                    )}
                    {canManage && !detail.isBranchRoot && detail.isActive && (
                      <button
                        type="button"
                        onClick={() => openMoveModal(detail)}
                        style={{
                          height: 36,
                          padding: '0 12px',
                          border: '1px solid var(--c-border-input)',
                          borderRadius: 'var(--r-md)',
                          background: 'var(--c-card)',
                          font: '600 13px var(--font-body)',
                          color: 'var(--c-text)',
                          cursor: 'pointer',
                        }}
                      >
                        Move to…
                      </button>
                    )}
                    {canViewAssets && (
                      <Link
                        to={`/assets?departmentId=${encodeURIComponent(detail.id)}`}
                        style={{
                          height: 36,
                          padding: '0 12px',
                          border: '1px solid var(--c-border-input)',
                          borderRadius: 'var(--r-md)',
                          background: 'var(--c-card)',
                          font: '600 13px var(--font-body)',
                          color: 'var(--c-text)',
                          display: 'flex',
                          alignItems: 'center',
                          textDecoration: 'none',
                        }}
                      >
                        View assets
                      </Link>
                    )}
                    {canManage && detail.isActive && (
                      <button
                        type="button"
                        onClick={openAddChildModal}
                        style={{
                          height: 36,
                          padding: '0 12px',
                          border: 0,
                          borderRadius: 'var(--r-md)',
                          background: 'var(--c-primary)',
                          font: '600 13px var(--font-body)',
                          color: '#FFFFFF',
                          cursor: 'pointer',
                        }}
                      >
                        + Add {detail.nextLevelName.toLowerCase()}
                      </button>
                    )}
                    {canManage && !detail.isActive && (
                      <button
                        type="button"
                        disabled={mutating}
                        onClick={() => void handleToggleActive(true, false)}
                        style={{
                          height: 36,
                          padding: '0 12px',
                          border: 0,
                          borderRadius: 'var(--r-md)',
                          background: '#16A34A',
                          font: '600 13px var(--font-body)',
                          color: '#FFFFFF',
                          cursor: 'pointer',
                        }}
                      >
                        Reactivate
                      </button>
                    )}
                  </div>
                </div>

                {/* 4 Live KPI Tiles */}
                <div
                  style={{
                    display: 'grid',
                    gridTemplateColumns: 'repeat(auto-fit, minmax(150px, 1fr))',
                    gap: 12,
                  }}
                >
                  <div
                    style={{
                      padding: 14,
                      borderRadius: 'var(--r-lg)',
                      background: '#E8F6F4',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 600, color: '#0B6E66' }}>
                      Assets inside
                    </span>
                    <span
                      className="tabular-nums"
                      style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}
                    >
                      {detail.stats.assetsInside.toLocaleString('en-US')}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                      {detail.stats.subLocationCount > 0
                        ? `incl. ${detail.stats.subLocationCount} sub-location${detail.stats.subLocationCount === 1 ? '' : 's'}`
                        : 'Direct assets in this location'}
                    </span>
                  </div>

                  <div
                    style={{
                      padding: 14,
                      borderRadius: 'var(--r-lg)',
                      background: '#F3EEFE',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 600, color: '#5B21B6' }}>Tagged</span>
                    <span
                      className="tabular-nums"
                      style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}
                    >
                      {detail.stats.taggedPct}%
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                      {detail.stats.notTaggedCount.toLocaleString('en-US')} not tagged
                    </span>
                  </div>

                  <div
                    style={{
                      padding: 14,
                      borderRadius: 'var(--r-lg)',
                      background: '#EAF7EF',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 600, color: '#126B34' }}>
                      Last full audit
                    </span>
                    <span
                      className="tabular-nums"
                      style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}
                    >
                      {lastAuditBadge.label}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                      {detail.stats.lastAuditedAt ? formatDateShort(detail.stats.lastAuditedAt) : 'No audit yet'}
                      {detail.stats.lastAuditDevice ? ` · ${detail.stats.lastAuditDevice}` : ''}
                    </span>
                  </div>

                  <div
                    style={{
                      padding: 14,
                      borderRadius: 'var(--r-lg)',
                      background: '#FDEEEE',
                      display: 'flex',
                      flexDirection: 'column',
                      gap: 4,
                    }}
                  >
                    <span style={{ fontSize: 12, fontWeight: 600, color: '#A61B1B' }}>Missing</span>
                    <span
                      className="tabular-nums"
                      style={{ fontFamily: 'var(--font-heading)', fontSize: 22, fontWeight: 800 }}
                    >
                      {detail.stats.missingCount.toLocaleString('en-US')}
                    </span>
                    <span style={{ fontSize: 12, color: 'var(--c-text-muted)' }}>
                      {detail.stats.missingValue !== null
                        ? `${detail.stats.currency} ${Math.round(detail.stats.missingValue).toLocaleString('en-US')}`
                        : 'Missing in subtree'}
                    </span>
                  </div>
                </div>
              </section>

              {/* Location Tag + Settings Row */}
              <div style={{ display: 'flex', flexWrap: 'wrap', gap: 16 }}>
                <section
                  style={{
                    flex: '1 1 300px',
                    background: 'var(--c-card)',
                    border: '1px solid var(--c-border)',
                    borderRadius: 'var(--r-card)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 14,
                  }}
                >
                  <div
                    style={{
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                    }}
                  >
                    <h3
                      style={{
                        margin: 0,
                        fontFamily: 'var(--font-heading)',
                        fontSize: 16,
                        fontWeight: 700,
                      }}
                    >
                      Location tag
                    </h3>
                    <span
                      style={{
                        padding: '3px 8px',
                        borderRadius: 'var(--r-pill)',
                        background: detail.locationTag.isActive ? 'var(--c-success-bg)' : '#FDECEC',
                        color: detail.locationTag.isActive ? 'var(--c-success-fg)' : '#A61B1B',
                        fontSize: 12,
                        fontWeight: 600,
                      }}
                    >
                      {detail.locationTag.isActive ? detail.locationTag.summary : 'Not set'}
                    </span>
                  </div>
                  <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
                    Fixed at the entrance. Scanning it on a Chainway handheld opens this
                    location&apos;s audit straight away.
                  </p>
                  <div style={{ display: 'flex', gap: 14, alignItems: 'center' }}>
                    <div
                      style={{
                        width: 124,
                        height: 124,
                        border: '1px solid var(--c-border)',
                        borderRadius: 'var(--r-lg)',
                        display: 'flex',
                        alignItems: 'center',
                        justifyContent: 'center',
                        flex: 'none',
                        opacity: detail.locationTag.isActive ? 1 : 0.35,
                      }}
                    >
                      <svg
                        width="112"
                        height="112"
                        viewBox={`-2 -2 ${qr.size + 4} ${qr.size + 4}`}
                        role="img"
                        aria-label={`QR code for location ${detail.code}`}
                        shapeRendering="crispEdges"
                      >
                        <rect x="-2" y="-2" width={qr.size + 4} height={qr.size + 4} fill="#FFFFFF" />
                        <path d={qr.path} fill="#0B1B3F" />
                      </svg>
                    </div>
                    <dl
                      style={{
                        margin: 0,
                        display: 'flex',
                        flexDirection: 'column',
                        gap: 8,
                        minWidth: 0,
                      }}
                    >
                      <div>
                        <dt
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            letterSpacing: '0.04em',
                            textTransform: 'uppercase',
                            color: 'var(--c-text-faint)',
                          }}
                        >
                          RFID EPC
                        </dt>
                        <dd className="mono" style={{ margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}>
                          {formatEpcChunks(detail.locationTag.epc)}
                        </dd>
                      </div>
                      <div>
                        <dt
                          style={{
                            fontSize: 11,
                            fontWeight: 600,
                            letterSpacing: '0.04em',
                            textTransform: 'uppercase',
                            color: 'var(--c-text-faint)',
                          }}
                        >
                          QR value
                        </dt>
                        <dd className="mono" style={{ margin: 0, fontSize: 13, overflowWrap: 'anywhere' }}>
                          {detail.locationTag.qrPayload ?? detail.locationTag.qr ?? 'Not assigned'}
                        </dd>
                      </div>
                    </dl>
                  </div>
                  <div style={{ display: 'flex', gap: 8 }}>
                    {canManage && (
                      <button
                        type="button"
                        onClick={openTagModal}
                        style={{
                          flex: 1,
                          height: 38,
                          border: '1px solid var(--c-border-input)',
                          borderRadius: 'var(--r-md)',
                          background: 'var(--c-card)',
                          font: '600 13px var(--font-body)',
                          color: 'var(--c-text)',
                          cursor: 'pointer',
                        }}
                      >
                        {detail.locationTag.isActive ? 'Replace tag' : 'Create tag'}
                      </button>
                    )}
                    <button
                      type="button"
                      disabled={!detail.locationTag.isActive}
                      title={!detail.locationTag.isActive ? 'Create a location tag first to download ZPL' : undefined}
                      onClick={() => void handleDownloadTagZpl()}
                      style={{
                        flex: 1,
                        height: 38,
                        border: 0,
                        borderRadius: 'var(--r-md)',
                        background: 'var(--c-primary-tint-2)',
                        font: '600 13px var(--font-body)',
                        color: 'var(--c-primary-hover)',
                        cursor: detail.locationTag.isActive ? 'pointer' : 'not-allowed',
                        opacity: detail.locationTag.isActive ? 1 : 0.5,
                      }}
                    >
                      Download tag ZPL
                    </button>
                  </div>
                </section>

                <section
                  style={{
                    flex: '1 1 300px',
                    background: 'var(--c-card)',
                    border: '1px solid var(--c-border)',
                    borderRadius: 'var(--r-card)',
                    padding: 18,
                    display: 'flex',
                    flexDirection: 'column',
                    gap: 12,
                  }}
                >
                  <h3
                    style={{
                      margin: 0,
                      fontFamily: 'var(--font-heading)',
                      fontSize: 16,
                      fontWeight: 700,
                    }}
                  >
                    Settings for this location
                  </h3>
                  <dl
                    style={{
                      margin: 0,
                      display: 'grid',
                      gridTemplateColumns: 'repeat(2, minmax(0, 1fr))',
                      gap: '12px 16px',
                    }}
                  >
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>
                        Custodian
                      </dt>
                      <dd style={{ margin: 0, fontSize: 13 }}>
                        {detail.custodian
                          ? `${detail.custodian.name}${detail.custodian.code ? ` · ${detail.custodian.code}` : ''}`
                          : 'Unassigned'}
                      </dd>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>
                        Audit frequency
                      </dt>
                      <dd style={{ margin: 0, fontSize: 13 }}>
                        {detail.auditFrequencyDays
                          ? `Every ${detail.auditFrequencyDays} days`
                          : detail.inheritedFrequencyDays
                            ? `Every ${detail.inheritedFrequencyDays} days (from ${detail.inheritedFromName})`
                            : 'Company default (30 days)'}
                      </dd>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>
                        Branch
                      </dt>
                      <dd style={{ margin: 0, fontSize: 13 }}>{detail.branchName}</dd>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>
                        Time zone
                      </dt>
                      <dd style={{ margin: 0, fontSize: 13 }}>{detail.timeZone}</dd>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>
                        Created
                      </dt>
                      <dd style={{ margin: 0, fontSize: 13 }}>
                        {formatDateShort(detail.createdAt)} · {detail.createdByName}
                      </dd>
                    </div>
                    <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                      <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>
                        Status
                      </dt>
                      <dd style={{ margin: 0, fontSize: 13, fontWeight: 600, color: detail.isActive ? '#126B34' : '#A61B1B' }}>
                        {detail.isActive ? 'Active' : 'Inactive'}
                      </dd>
                    </div>
                    {detail.notes && (
                      <div style={{ display: 'flex', flexDirection: 'column', gap: 2, gridColumn: '1 / -1' }}>
                        <dt style={{ fontSize: 11, fontWeight: 600, letterSpacing: '0.04em', textTransform: 'uppercase', color: 'var(--c-text-faint)' }}>
                          Notes
                        </dt>
                        <dd style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
                          {detail.notes}
                        </dd>
                      </div>
                    )}
                  </dl>
                </section>
              </div>

              {/* Direct Child Locations Table */}
              <section
                aria-label={`Locations inside ${detail.name}`}
                style={{
                  background: 'var(--c-card)',
                  border: '1px solid var(--c-border)',
                  borderRadius: 'var(--r-card)',
                  overflow: 'hidden',
                }}
              >
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 10,
                    padding: '14px 16px',
                  }}
                >
                  <h3
                    style={{
                      margin: 0,
                      fontFamily: 'var(--font-heading)',
                      fontSize: 16,
                      fontWeight: 700,
                    }}
                  >
                    Inside {detail.name}{' '}
                    <span style={{ fontSize: 13, fontWeight: 500, color: 'var(--c-text-faint)' }}>
                      · {detail.children.length}{' '}
                      {detail.children.length === 1
                        ? detail.nextLevelName.toLowerCase()
                        : `${detail.nextLevelName.toLowerCase()}s`}
                    </span>
                  </h3>
                  {canViewAudits && (
                    <Link to="/audits/plans" style={{ fontSize: 13, fontWeight: 600 }}>
                      Plan audits for these
                    </Link>
                  )}
                </div>

                {detail.children.length === 0 ? (
                  <div
                    style={{
                      padding: '20px 16px',
                      borderTop: '1px solid var(--c-row-divider)',
                      fontSize: 13,
                      color: 'var(--c-text-muted)',
                      display: 'flex',
                      justifyContent: 'space-between',
                      alignItems: 'center',
                      flexWrap: 'wrap',
                      gap: 10,
                    }}
                  >
                    <span>
                      No child locations inside {detail.name} yet. Assets placed directly here
                      appear in{' '}
                      <Link to={`/assets?departmentId=${encodeURIComponent(detail.id)}`}>
                        View assets
                      </Link>
                      .
                    </span>
                    {canManage && detail.isActive && (
                      <button
                        type="button"
                        onClick={openAddChildModal}
                        style={{
                          height: 32,
                          padding: '0 12px',
                          borderRadius: 'var(--r-sm)',
                          border: '1px solid var(--c-border-input)',
                          background: 'var(--c-card)',
                          fontSize: 12,
                          fontWeight: 600,
                          cursor: 'pointer',
                        }}
                      >
                        + Add {detail.nextLevelName.toLowerCase()}
                      </button>
                    )}
                  </div>
                ) : (
                  <div style={{ overflowX: 'auto' }}>
                    <table
                      style={{
                        width: '100%',
                        minWidth: 640,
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
                          <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>
                            Location
                          </th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>
                            Type
                          </th>
                          <th
                            style={{
                              padding: '10px 12px',
                              fontSize: 12,
                              fontWeight: 600,
                              textAlign: 'right',
                            }}
                          >
                            Assets
                          </th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>
                            Tagged
                          </th>
                          <th style={{ padding: '10px 12px', fontSize: 12, fontWeight: 600 }}>
                            Last audit
                          </th>
                          <th style={{ padding: '10px 16px', fontSize: 12, fontWeight: 600 }}>
                            Location tag
                          </th>
                        </tr>
                      </thead>
                      <tbody>
                        {detail.children.map((c) => {
                          const auditPill = formatRelativeAudit(c.lastAuditedAt);
                          return (
                            <tr
                              key={c.id}
                              style={{ borderTop: '1px solid var(--c-row-divider)' }}
                            >
                              <td style={{ padding: '10px 16px' }}>
                                <div style={{ display: 'flex', flexDirection: 'column', gap: 2 }}>
                                  <button
                                    type="button"
                                    onClick={() => selectLocation(c.code, c.id)}
                                    style={{
                                      border: 0,
                                      background: 'transparent',
                                      padding: 0,
                                      textAlign: 'left',
                                      fontWeight: 600,
                                      color: 'var(--c-primary)',
                                      cursor: 'pointer',
                                      fontSize: 13,
                                    }}
                                  >
                                    {c.name}
                                  </button>
                                  <span className="mono" style={{ fontSize: 11, color: 'var(--c-text-faint)' }}>
                                    {c.code}
                                  </span>
                                </div>
                              </td>
                              <td style={{ padding: '10px 12px', color: 'var(--c-text-2)' }}>
                                {c.typeLabel}
                              </td>
                              <td
                                className="tabular-nums"
                                style={{ padding: '10px 12px', textAlign: 'right' }}
                              >
                                {c.assetCount.toLocaleString('en-US')}
                              </td>
                              <td style={{ padding: '10px 12px' }}>
                                <div style={{ display: 'flex', alignItems: 'center', gap: 8 }}>
                                  <div
                                    style={{
                                      width: 80,
                                      height: 8,
                                      borderRadius: 'var(--r-pill)',
                                      background: 'var(--c-row-divider)',
                                    }}
                                  >
                                    <div
                                      style={{
                                        height: 8,
                                        borderRadius: 'var(--r-pill)',
                                        width: `${c.taggedPct}%`,
                                        background: 'var(--m-locations)',
                                      }}
                                    />
                                  </div>
                                  <span className="tabular-nums" style={{ fontSize: 12 }}>
                                    {c.taggedPct}%
                                  </span>
                                </div>
                              </td>
                              <td style={{ padding: '10px 12px' }}>
                                <span
                                  style={{
                                    padding: '3px 8px',
                                    borderRadius: 'var(--r-pill)',
                                    background: auditPill.bg,
                                    color: auditPill.fg,
                                    fontSize: 12,
                                    fontWeight: 600,
                                    whiteSpace: 'nowrap',
                                  }}
                                >
                                  {auditPill.label}
                                </span>
                              </td>
                              <td
                                style={{
                                  padding: '10px 16px',
                                  color:
                                    c.tagSummary === 'Not set' ? '#A61B1B' : 'var(--c-text-2)',
                                  fontSize: 12,
                                  fontWeight: 600,
                                }}
                              >
                                {c.tagSummary}
                              </td>
                            </tr>
                          );
                        })}
                      </tbody>
                    </table>
                  </div>
                )}
              </section>
            </>
          )}
        </div>
      </div>

      {/* ---- MODAL 1: Add Branch ---- */}
      <ModalWindow
        open={modal === 'branch'}
        onClose={() => !mutating && setModal(null)}
        module="locations"
        width={580}
        title="Add branch"
        subtitle="A branch is the top level of the location tree"
        footer={
          <>
            <button
              type="button"
              disabled={mutating}
              onClick={() => setModal(null)}
              style={{
                height: 40,
                padding: '0 16px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 14px var(--font-body)',
                color: 'var(--c-text)',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={mutating}
              onClick={() => void handleCreateBranch()}
              style={{
                height: 40,
                padding: '0 18px',
                border: 0,
                borderRadius: 'var(--r-md)',
                background: 'var(--c-primary)',
                font: '600 14px var(--font-body)',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              {mutating ? 'Creating…' : 'Add branch'}
            </button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {modalError && (
            <div style={{ padding: 10, borderRadius: 'var(--r-md)', background: '#FDECEC', color: '#A61B1B', fontSize: 13 }}>
              {modalError}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              <span>
                Code <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span>
              </span>
              <input
                type="text"
                value={formCode}
                onChange={(e) => setFormCode(e.target.value)}
                placeholder="e.g. RAK"
                className="mono"
                style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Time zone
              <input
                type="text"
                value={formTimeZone}
                onChange={(e) => setFormTimeZone(e.target.value)}
                placeholder="Asia/Dubai"
                style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600, gridColumn: '1 / -1' }}>
              <span>
                Name <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span>
              </span>
              <input
                type="text"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="e.g. Ras Al Khaimah Site"
                style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Custodian
              <select
                value={formCustodianId}
                onChange={(e) => setFormCustodianId(e.target.value)}
                style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}
              >
                <option value="">Unassigned</option>
                {(treeData?.employees ?? []).map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} ({e.code})
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Audit frequency
              <select
                value={formAuditFreq}
                onChange={(e) => setFormAuditFreq(e.target.value)}
                style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}
              >
                <option value="">Company default (30 days)</option>
                <option value="7">Every 7 days</option>
                <option value="14">Every 14 days</option>
                <option value="30">Every 30 days</option>
                <option value="90">Every 90 days</option>
              </select>
            </label>
          </div>
          <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Location tag</legend>
            <label
              style={{
                display: 'flex',
                gap: 10,
                alignItems: 'center',
                padding: '10px 12px',
                border: formCreateTag ? '2px solid #0D9488' : '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: formCreateTag ? '#F0FAF8' : 'var(--c-card)',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              <input
                type="radio"
                name="branch-tag"
                checked={formCreateTag}
                onChange={() => setFormCreateTag(true)}
              />
              Create RFID + QR tag now (download ZPL after saving)
            </label>
            <label
              style={{
                display: 'flex',
                gap: 10,
                alignItems: 'center',
                padding: '10px 12px',
                border: !formCreateTag ? '2px solid #0D9488' : '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: !formCreateTag ? '#F0FAF8' : 'var(--c-card)',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              <input
                type="radio"
                name="branch-tag"
                checked={!formCreateTag}
                onChange={() => setFormCreateTag(false)}
              />
              No location tag for now
            </label>
          </fieldset>
        </div>
      </ModalWindow>

      {/* ---- MODAL 2: Add Child Location ---- */}
      <ModalWindow
        open={modal === 'add' && Boolean(detail)}
        onClose={() => !mutating && setModal(null)}
        module="locations"
        width={580}
        title={detail ? `Add ${detail.nextLevelName.toLowerCase()} in ${detail.name}` : 'Add location'}
        subtitle={detail ? detail.breadcrumbs.map((b) => b.name).join(' › ') : ''}
        footer={
          <>
            <button
              type="button"
              disabled={mutating}
              onClick={() => setModal(null)}
              style={{
                height: 40,
                padding: '0 16px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 14px var(--font-body)',
                color: 'var(--c-text)',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={mutating}
              onClick={() => void handleCreateChildLocation()}
              style={{
                height: 40,
                padding: '0 18px',
                border: 0,
                borderRadius: 'var(--r-md)',
                background: 'var(--c-primary)',
                font: '600 14px var(--font-body)',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              {mutating ? 'Adding…' : `Add ${detail?.nextLevelName.toLowerCase() ?? 'location'}`}
            </button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {modalError && (
            <div style={{ padding: 10, borderRadius: 'var(--r-md)', background: '#FDECEC', color: '#A61B1B', fontSize: 13 }}>
              {modalError}
            </div>
          )}
          <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Type
              <select
                value={formType}
                onChange={(e) => setFormType(e.target.value as LocationTypeValue)}
                style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}
              >
                {(treeData?.locationTypes ?? []).map((lt) => (
                  <option key={lt.value} value={lt.value}>
                    {lt.label}
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              <span>
                Code <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span>
              </span>
              <input
                type="text"
                value={formCode}
                onChange={(e) => setFormCode(e.target.value)}
                className="mono"
                style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600, gridColumn: '1 / -1' }}>
              <span>
                Name <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span>
              </span>
              <input
                type="text"
                value={formName}
                onChange={(e) => setFormName(e.target.value)}
                placeholder="e.g. Room 315"
                style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }}
              />
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Custodian
              <select
                value={formCustodianId}
                onChange={(e) => setFormCustodianId(e.target.value)}
                style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}
              >
                <option value="">Unassigned</option>
                {(treeData?.employees ?? []).map((e) => (
                  <option key={e.id} value={e.id}>
                    {e.name} ({e.code})
                  </option>
                ))}
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Audit frequency
              <select
                value={formAuditFreq}
                onChange={(e) => setFormAuditFreq(e.target.value)}
                style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}
              >
                <option value="">
                  Same as {detail?.name} ({detail?.auditFrequencyDays ?? detail?.inheritedFrequencyDays ?? 30} days)
                </option>
                <option value="7">Every 7 days</option>
                <option value="14">Every 14 days</option>
                <option value="30">Every 30 days</option>
                <option value="90">Every 90 days</option>
              </select>
            </label>
          </div>
          <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 8 }}>
            <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Location tag</legend>
            <label
              style={{
                display: 'flex',
                gap: 10,
                alignItems: 'center',
                padding: '10px 12px',
                border: formCreateTag ? '2px solid #0D9488' : '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: formCreateTag ? '#F0FAF8' : 'var(--c-card)',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              <input
                type="radio"
                name="child-tag"
                checked={formCreateTag}
                onChange={() => setFormCreateTag(true)}
              />
              Create RFID + QR tag now (download ZPL after saving)
            </label>
            <label
              style={{
                display: 'flex',
                gap: 10,
                alignItems: 'center',
                padding: '10px 12px',
                border: !formCreateTag ? '2px solid #0D9488' : '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: !formCreateTag ? '#F0FAF8' : 'var(--c-card)',
                fontSize: 13,
                cursor: 'pointer',
              }}
            >
              <input
                type="radio"
                name="child-tag"
                checked={!formCreateTag}
                onChange={() => setFormCreateTag(false)}
              />
              No location tag for now
            </label>
          </fieldset>
        </div>
      </ModalWindow>

      {/* ---- MODAL 3: Edit Location (+ Deactivate / Reactivate) ---- */}
      <ModalWindow
        open={modal === 'edit' && Boolean(detail)}
        onClose={() => !mutating && setModal(null)}
        module="locations"
        width={580}
        title={detail ? `Edit ${detail.name}` : 'Edit location'}
        subtitle={detail ? detail.breadcrumbs.slice(0, -1).map((b) => b.name).join(' › ') || 'Top-level branch' : ''}
        footer={
          <>
            <button
              type="button"
              disabled={mutating}
              onClick={() => setModal(null)}
              style={{
                height: 40,
                padding: '0 16px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 14px var(--font-body)',
                color: 'var(--c-text)',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={mutating}
              onClick={() => void handleSaveEdit()}
              style={{
                height: 40,
                padding: '0 18px',
                border: 0,
                borderRadius: 'var(--r-md)',
                background: 'var(--c-primary)',
                font: '600 14px var(--font-body)',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              {mutating ? 'Saving…' : 'Save changes'}
            </button>
          </>
        }
      >
        {detail && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {modalError && (
              <div style={{ padding: 10, borderRadius: 'var(--r-md)', background: '#FDECEC', color: '#A61B1B', fontSize: 13 }}>
                {modalError}
              </div>
            )}
            <div style={{ display: 'grid', gridTemplateColumns: 'repeat(2, minmax(0, 1fr))', gap: 12 }}>
              {!detail.isBranchRoot ? (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Type
                  <select
                    value={formType}
                    onChange={(e) => setFormType(e.target.value as LocationTypeValue)}
                    style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}
                  >
                    {(treeData?.locationTypes ?? []).map((lt) => (
                      <option key={lt.value} value={lt.value}>
                        {lt.label}
                      </option>
                    ))}
                  </select>
                </label>
              ) : (
                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Time zone
                  <input
                    type="text"
                    value={formTimeZone}
                    onChange={(e) => setFormTimeZone(e.target.value)}
                    style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }}
                  />
                </label>
              )}
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                <span>
                  Code <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span>
                </span>
                <input
                  type="text"
                  value={formCode}
                  onChange={(e) => setFormCode(e.target.value)}
                  className="mono"
                  style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600, gridColumn: '1 / -1' }}>
                <span>
                  Name <span style={{ fontWeight: 400, color: 'var(--c-danger-fg)' }}>Required</span>
                </span>
                <input
                  type="text"
                  value={formName}
                  onChange={(e) => setFormName(e.target.value)}
                  style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }}
                />
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Custodian
                <select
                  value={formCustodianId}
                  onChange={(e) => setFormCustodianId(e.target.value)}
                  style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}
                >
                  <option value="">Unassigned</option>
                  {(treeData?.employees ?? []).map((e) => (
                    <option key={e.id} value={e.id}>
                      {e.name} ({e.code})
                    </option>
                  ))}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                Audit frequency
                <select
                  value={formAuditFreq}
                  onChange={(e) => setFormAuditFreq(e.target.value)}
                  style={{ height: 40, padding: '0 8px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', background: 'var(--c-card)' }}
                >
                  <option value="">Inherit parent / company default</option>
                  <option value="7">Every 7 days</option>
                  <option value="14">Every 14 days</option>
                  <option value="30">Every 30 days</option>
                  <option value="90">Every 90 days</option>
                  {formAuditFreq && !['7', '14', '30', '90'].includes(formAuditFreq) && (
                    <option value={formAuditFreq}>Every {formAuditFreq} days (custom)</option>
                  )}
                </select>
              </label>
              <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600, gridColumn: '1 / -1' }}>
                Notes
                <input
                  type="text"
                  value={formNotes}
                  onChange={(e) => setFormNotes(e.target.value)}
                  placeholder="Optional access or audit instructions"
                  style={{ height: 40, padding: '0 10px', border: '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)' }}
                />
              </label>
            </div>

            <fieldset style={{ margin: 0, padding: 0, border: 0, display: 'flex', flexDirection: 'column', gap: 6 }}>
              <legend style={{ fontSize: 13, fontWeight: 600, marginBottom: 6 }}>Location tag</legend>
              <label style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 12px', border: formEditTagAction === 'keep' ? '2px solid #0D9488' : '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', fontSize: 13, cursor: 'pointer' }}>
                <input type="radio" name="edit-tag" checked={formEditTagAction === 'keep'} onChange={() => setFormEditTagAction('keep')} />
                Keep current tag ({detail.locationTag.summary})
              </label>
              {!detail.locationTag.isActive && (
                <label style={{ display: 'flex', gap: 10, alignItems: 'center', padding: '8px 12px', border: formEditTagAction === 'create' ? '2px solid #0D9488' : '1px solid var(--c-border-input)', borderRadius: 'var(--r-md)', fontSize: 13, cursor: 'pointer' }}>
                  <input type="radio" name="edit-tag" checked={formEditTagAction === 'create'} onChange={() => setFormEditTagAction('create')} />
                  Create RFID + QR location tag
                </label>
              )}
            </fieldset>

            {/* Deactivate / Reactivate panel */}
            <div
              style={{
                display: 'flex',
                justifyContent: 'space-between',
                alignItems: 'center',
                gap: 12,
                padding: 12,
                borderRadius: 'var(--r-md)',
                background: 'var(--c-subtle)',
                fontSize: 13,
              }}
            >
              <span>{detail.isActive ? 'Deactivate this location' : 'Reactivate this location'}</span>
              {detail.isActive ? (
                detail.canDeactivate ? (
                  <button
                    type="button"
                    disabled={mutating}
                    onClick={() => void handleToggleActive(false)}
                    style={{
                      height: 32,
                      padding: '0 12px',
                      borderRadius: 'var(--r-sm)',
                      border: '1px solid #F4C7C7',
                      background: '#FDEEEE',
                      color: '#A61B1B',
                      fontSize: 12,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
                  >
                    Deactivate
                  </button>
                ) : (
                  <span style={{ color: 'var(--c-text-faint)', fontSize: 12 }}>
                    {detail.deactivateBlockReason}
                  </span>
                )
              ) : (
                <button
                  type="button"
                  disabled={mutating}
                  onClick={() => void handleToggleActive(true)}
                  style={{
                    height: 32,
                    padding: '0 12px',
                    borderRadius: 'var(--r-sm)',
                    border: '1px solid #16A34A',
                    background: '#E7F6EC',
                    color: '#126B34',
                    fontSize: 12,
                    fontWeight: 700,
                    cursor: 'pointer',
                  }}
                >
                  Reactivate
                </button>
              )}
            </div>
          </div>
        )}
      </ModalWindow>

      {/* ---- MODAL 4: Move to… (Typed Code Confirmation + Live In-Progress Audit Check) ---- */}
      <ModalWindow
        open={modal === 'move' && Boolean(moveSource)}
        onClose={() => !mutating && setModal(null)}
        module="locations"
        width={580}
        title={moveSource ? `Move ${moveSource.name}` : 'Move location'}
        subtitle="Choose the new parent location"
        footer={
          <>
            <button
              type="button"
              disabled={mutating}
              onClick={() => setModal(null)}
              style={{
                height: 40,
                padding: '0 16px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 14px var(--font-body)',
                color: 'var(--c-text)',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={moveDisabled}
              onClick={() => void handleConfirmMove()}
              style={{
                height: 40,
                padding: '0 18px',
                border: 0,
                borderRadius: 'var(--r-md)',
                background: moveDisabled ? '#94A3B8' : 'var(--c-primary)',
                font: '600 14px var(--font-body)',
                color: '#FFFFFF',
                cursor: moveDisabled ? 'not-allowed' : 'pointer',
              }}
            >
              {mutating
                ? 'Moving…'
                : `Move with ${(moveSource?.stats.assetsInside ?? 0).toLocaleString('en-US')} assets`}
            </button>
          </>
        }
      >
        {moveSource && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {modalError && (
              <div style={{ padding: 10, borderRadius: 'var(--r-md)', background: '#FDECEC', color: '#A61B1B', fontSize: 13 }}>
                {modalError}
              </div>
            )}
            <div
              role="radiogroup"
              aria-label="New parent"
              style={{
                border: '1px solid var(--c-border)',
                borderRadius: 'var(--r-lg)',
                padding: 6,
                display: 'flex',
                flexDirection: 'column',
                gap: 2,
                maxHeight: 220,
                overflowY: 'auto',
              }}
            >
              {moveTargets.map(({ node, disabled, note }) => {
                const sel = moveTargetId === node.id;
                return (
                  <label
                    key={node.id}
                    style={{
                      display: 'flex',
                      alignItems: 'center',
                      gap: 10,
                      padding: `7px 10px 7px ${10 + (node.depth - 1) * 18}px`,
                      borderRadius: 'var(--r-sm)',
                      background: sel ? 'var(--m-locations-tint)' : 'transparent',
                      fontSize: 13,
                      color: disabled
                        ? 'var(--c-text-disabled)'
                        : sel
                          ? 'var(--m-locations-text)'
                          : 'var(--c-text)',
                      cursor: disabled ? 'not-allowed' : 'pointer',
                    }}
                  >
                    <input
                      type="radio"
                      name="move-parent"
                      checked={sel}
                      disabled={disabled}
                      onChange={() => setMoveTargetId(node.id)}
                    />
                    <span>{node.name}</span>
                    <span style={{ marginLeft: 'auto', fontSize: 11, color: 'var(--c-text-faint)' }}>
                      {note}
                    </span>
                  </label>
                );
              })}
            </div>

            <div
              style={{
                padding: 12,
                borderRadius: 'var(--r-md)',
                background: 'var(--c-subtle)',
                display: 'flex',
                flexDirection: 'column',
                gap: 6,
                fontSize: 13,
              }}
            >
              <strong>What will change</strong>
              <span>
                {moveSource.name}
                {moveSource.stats.subLocationCount > 0
                  ? ` and its ${moveSource.stats.subLocationCount} sub-location(s)`
                  : ''}{' '}
                move to {selectedMoveTargetNode?.name ?? 'selected parent'}, with all{' '}
                {moveSource.stats.assetsInside.toLocaleString('en-US')} assets.
              </span>
              {selectedMoveTargetBreadcrumb && (
                <span>New path: {selectedMoveTargetBreadcrumb}</span>
              )}
              <span>Codes, tags, and asset history stay the same.</span>
            </div>

            {moveSource.inProgressAudits.items.length > 0 && (
              <div
                style={{
                  padding: '10px 12px',
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-warning-bg)',
                  color: 'var(--c-warning-fg)',
                  fontSize: 13,
                }}
              >
                {moveSource.inProgressAudits.liveScanningCount > 0
                  ? `Blocked: ${moveSource.inProgressAudits.liveScanningCount} live handheld scan session(s) are actively scanning here (${moveSource.inProgressAudits.items[0].label}${moveSource.inProgressAudits.items[0].deviceCode ? `, ${moveSource.inProgressAudits.items[0].deviceCode}` : ''}). Wait until submitted.`
                  : `${moveSource.inProgressAudits.inProgressTaskCount} audit task(s) are in progress inside this subtree (${moveSource.inProgressAudits.items[0].label}). Paths will update automatically.`}
              </div>
            )}

            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              <span>
                Type the location code <span className="mono">{moveSource.code}</span> to confirm
              </span>
              <input
                type="text"
                autoComplete="off"
                value={confirmCode}
                onChange={(e) => setConfirmCode(e.target.value)}
                className="mono"
                style={{
                  height: 40,
                  padding: '0 10px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 'var(--r-md)',
                }}
              />
            </label>
          </div>
        )}
      </ModalWindow>

      {/* ---- MODAL 5: Location Level Names ---- */}
      <ModalWindow
        open={modal === 'levels'}
        onClose={() => !mutating && setModal(null)}
        module="locations"
        width={540}
        title="Location level names"
        subtitle="Applies to the whole company"
        footer={
          <>
            <button
              type="button"
              disabled={mutating}
              onClick={() => setModal(null)}
              style={{
                height: 40,
                padding: '0 16px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 14px var(--font-body)',
                color: 'var(--c-text)',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={mutating}
              onClick={() => void handleSaveLevels()}
              style={{
                height: 40,
                padding: '0 18px',
                border: 0,
                borderRadius: 'var(--r-md)',
                background: 'var(--c-primary)',
                font: '600 14px var(--font-body)',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              {mutating ? 'Saving…' : 'Save names'}
            </button>
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 10 }}>
          {modalError && (
            <div style={{ padding: 10, borderRadius: 'var(--r-md)', background: '#FDECEC', color: '#A61B1B', fontSize: 13 }}>
              {modalError}
            </div>
          )}
          <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
            Names used across the web admin and Chainway handhelds. Changing a name doesn&apos;t
            move any locations.
          </p>
          {levelDrafts.map((l, idx) => (
            <div key={l.level} style={{ display: 'flex', alignItems: 'center', gap: 10 }}>
              <span
                style={{
                  width: 28,
                  height: 28,
                  borderRadius: 'var(--r-sm)',
                  background: 'var(--m-locations-tint)',
                  color: 'var(--m-locations-text)',
                  fontSize: 13,
                  fontWeight: 700,
                  display: 'flex',
                  alignItems: 'center',
                  justifyContent: 'center',
                  flex: 'none',
                }}
              >
                {l.level}
              </span>
              <label htmlFor={`lvl-${l.level}`} className="sr-only">
                Level {l.level} name
              </label>
              <input
                id={`lvl-${l.level}`}
                type="text"
                value={l.name}
                onChange={(e) => {
                  const val = e.target.value;
                  setLevelDrafts((prev) =>
                    prev.map((item, i) => (i === idx ? { ...item, name: val } : item)),
                  );
                }}
                style={{
                  flex: 1,
                  height: 38,
                  padding: '0 10px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 'var(--r-md)',
                }}
              />
              <span style={{ width: 110, fontSize: 12, color: 'var(--c-text-faint)', textAlign: 'right' }}>
                {l.count.toLocaleString('en-US')} locations
              </span>
            </div>
          ))}
          {levelDrafts.length < 8 && (
            <button
              type="button"
              onClick={() => {
                const nextNum = (levelDrafts[levelDrafts.length - 1]?.level ?? 0) + 1;
                setLevelDrafts((prev) => [...prev, { level: nextNum, name: `Level ${nextNum}`, count: 0 }]);
              }}
              style={{
                alignSelf: 'flex-start',
                height: 34,
                padding: '0 12px',
                border: '1px dashed #9FD8CF',
                borderRadius: 'var(--r-btn-sm)',
                background: 'var(--c-card)',
                font: '600 13px var(--font-body)',
                color: 'var(--m-locations-text)',
                cursor: 'pointer',
              }}
            >
              + Add level {(levelDrafts[levelDrafts.length - 1]?.level ?? 0) + 1}
            </button>
          )}
        </div>
      </ModalWindow>

      {/* ---- MODAL 6: Replace / Create Location Tag ---- */}
      <ModalWindow
        open={modal === 'tag' && Boolean(detail)}
        onClose={() => !mutating && setModal(null)}
        module="locations"
        width={540}
        title={detail?.locationTag.isActive ? 'Replace location tag' : 'Create location tag'}
        subtitle={detail ? `${detail.name} · ${detail.code}` : ''}
        footer={
          <>
            <button
              type="button"
              disabled={mutating}
              onClick={() => setModal(null)}
              style={{
                height: 40,
                padding: '0 16px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 14px var(--font-body)',
                color: 'var(--c-text)',
                cursor: 'pointer',
              }}
            >
              Cancel
            </button>
            <button
              type="button"
              disabled={mutating}
              onClick={() => void handleReplaceTag()}
              style={{
                height: 40,
                padding: '0 18px',
                border: 0,
                borderRadius: 'var(--r-md)',
                background: 'var(--c-primary)',
                font: '600 14px var(--font-body)',
                color: '#FFFFFF',
                cursor: 'pointer',
              }}
            >
              {mutating
                ? 'Saving…'
                : detail?.locationTag.isActive
                  ? 'Replace tag'
                  : 'Create tag'}
            </button>
          </>
        }
      >
        {detail && (
          <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
            {modalError && (
              <div style={{ padding: 10, borderRadius: 'var(--r-md)', background: '#FDECEC', color: '#A61B1B', fontSize: 13 }}>
                {modalError}
              </div>
            )}
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Reason
              <select
                value={tagReason}
                onChange={(e) => setTagReason(e.target.value)}
                style={{
                  height: 40,
                  padding: '0 8px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-card)',
                }}
              >
                <option value="Tag damaged or unreadable">Tag damaged or unreadable</option>
                <option value="Tag removed">Tag removed</option>
                <option value="Upgrade to RFID + QR">Upgrade to RFID + QR</option>
                <option value="Initial location tag setup">Initial location tag setup</option>
              </select>
            </label>
            <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
              Tag format
              <select
                value={tagMode}
                onChange={(e) => setTagMode(e.target.value as 'rfid_qr' | 'qr_only')}
                style={{
                  height: 40,
                  padding: '0 8px',
                  border: '1px solid var(--c-border-input)',
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-card)',
                }}
              >
                <option value="rfid_qr">RFID + QR (UHF EPC + QR label)</option>
                <option value="qr_only">QR only</option>
              </select>
            </label>
            <div style={{ display: 'flex', gap: 12, flexWrap: 'wrap', fontSize: 13 }}>
              <div style={{ flex: '1 1 200px', padding: 12, borderRadius: 'var(--r-md)', background: '#FDF6F6' }}>
                <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--c-danger-fg)' }}>
                  Current tag {detail.locationTag.isActive ? '(will be voided)' : ''}
                </span>
                <span className="mono" style={{ fontSize: 12 }}>
                  {detail.locationTag.epc ? `…${detail.locationTag.epc.slice(-8)}` : 'None'}
                </span>
              </div>
              <div style={{ flex: '1 1 200px', padding: 12, borderRadius: 'var(--r-md)', background: '#F0FAF8' }}>
                <span style={{ display: 'block', fontSize: 12, fontWeight: 600, color: 'var(--m-locations-text)' }}>
                  New tag
                </span>
                <span className="mono" style={{ fontSize: 12 }}>
                  {tagMode === 'rfid_qr' ? 'Auto UHF EPC · ' : ''}QR LOC:{detail.code}
                </span>
              </div>
            </div>
            <p style={{ margin: 0, fontSize: 13, color: 'var(--c-text-muted)' }}>
              After saving, download the new tag ZPL and fix it at the entrance. Until then,
              handhelds can still start audits from the location list.
            </p>
          </div>
        )}
      </ModalWindow>

      {/* ---- MODAL 7: Import Locations (Template -> Dry-Run Preview -> Commit + Revert Key) ---- */}
      <ModalWindow
        open={modal === 'import'}
        onClose={() => !mutating && setModal(null)}
        module="locations"
        width={680}
        title="Import locations (CSV)"
        subtitle="Download template, preview validation before committing, and receive a time-limited Revert Key"
        footer={
          <>
            <button
              type="button"
              disabled={mutating}
              onClick={() => setModal(null)}
              style={{
                height: 40,
                padding: '0 16px',
                border: '1px solid var(--c-border-input)',
                borderRadius: 'var(--r-md)',
                background: 'var(--c-card)',
                font: '600 14px var(--font-body)',
                color: 'var(--c-text)',
                cursor: 'pointer',
              }}
            >
              Close
            </button>
            {!importCommitted && !importPreview && (
              <button
                type="button"
                disabled={mutating || !importCsvText.trim()}
                onClick={() => void handleImportPreview()}
                style={{
                  height: 40,
                  padding: '0 18px',
                  border: 0,
                  borderRadius: 'var(--r-md)',
                  background: 'var(--c-primary)',
                  font: '600 14px var(--font-body)',
                  color: '#FFFFFF',
                  cursor: 'pointer',
                }}
              >
                {mutating ? 'Validating…' : 'Preview import'}
              </button>
            )}
            {!importCommitted && importPreview && (
              <>
                <button
                  type="button"
                  disabled={mutating}
                  onClick={() => {
                    setImportPreview(null);
                    setModalError(null);
                  }}
                  style={{
                    height: 40,
                    padding: '0 14px',
                    border: '1px solid var(--c-border-input)',
                    borderRadius: 'var(--r-md)',
                    background: 'var(--c-card)',
                    font: '600 13px var(--font-body)',
                    cursor: 'pointer',
                  }}
                >
                  Back
                </button>
                <button
                  type="button"
                  disabled={
                    mutating ||
                    !importPreview.canCommit ||
                    (importPreview.errorCount > 0 && !importSkipErrors)
                  }
                  onClick={() => void handleImportCommit()}
                  style={{
                    height: 40,
                    padding: '0 18px',
                    border: 0,
                    borderRadius: 'var(--r-md)',
                    background: 'var(--c-primary)',
                    font: '600 14px var(--font-body)',
                    color: '#FFFFFF',
                    cursor: 'pointer',
                  }}
                >
                  {mutating
                    ? 'Committing…'
                    : `Confirm & Import (${importPreview.validCount + importPreview.warningCount})`}
                </button>
              </>
            )}
          </>
        }
      >
        <div style={{ display: 'flex', flexDirection: 'column', gap: 14 }}>
          {modalError && (
            <div style={{ padding: 10, borderRadius: 'var(--r-md)', background: '#FDECEC', color: '#A61B1B', fontSize: 13 }}>
              {modalError}
            </div>
          )}

          {!importCommitted ? (
            !importPreview ? (
              <>
                <div
                  style={{
                    display: 'flex',
                    justifyContent: 'space-between',
                    alignItems: 'center',
                    gap: 12,
                    padding: 12,
                    borderRadius: 'var(--r-md)',
                    background: 'var(--c-subtle)',
                    fontSize: 13,
                  }}
                >
                  <span>Use the live sample CSV template with real parent codes from your tree.</span>
                  <button
                    type="button"
                    onClick={() => void handleDownloadImportTemplate()}
                    style={{
                      height: 34,
                      padding: '0 12px',
                      borderRadius: 'var(--r-sm)',
                      border: '1px solid var(--c-border-input)',
                      background: 'var(--c-card)',
                      fontSize: 12,
                      fontWeight: 600,
                      cursor: 'pointer',
                      whiteSpace: 'nowrap',
                    }}
                  >
                    Download sample CSV
                  </button>
                </div>

                <label style={{ display: 'flex', flexDirection: 'column', gap: 6, fontSize: 13, fontWeight: 600 }}>
                  Upload CSV file
                  <input
                    type="file"
                    accept=".csv,text/csv"
                    onChange={(e) => {
                      const file = e.target.files?.[0];
                      e.currentTarget.value = '';
                      if (!file) return;
                      setImportFileName(file.name);
                      const reader = new FileReader();
                      reader.onload = () => setImportCsvText(String(reader.result ?? ''));
                      reader.onerror = () => setModalError('Could not read the selected CSV file.');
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
                    placeholder={'Code,Name,Type,Parent Code,Audit Frequency Days,Create Tag,Notes\nDXB-TA-F03-315,Room 315,room,DXB-TA-F03,14,yes,New office'}
                    className="mono"
                    style={{
                      padding: 10,
                      border: '1px solid var(--c-border-input)',
                      borderRadius: 'var(--r-md)',
                      fontSize: 12,
                    }}
                  />
                </label>
              </>
            ) : (
              <>
                <div style={{ display: 'flex', gap: 10, flexWrap: 'wrap', fontSize: 13 }}>
                  <span style={{ padding: '4px 10px', borderRadius: 'var(--r-pill)', background: '#E7F6EC', color: '#126B34', fontWeight: 700 }}>
                    {importPreview.validCount} valid
                  </span>
                  <span style={{ padding: '4px 10px', borderRadius: 'var(--r-pill)', background: '#FFF4E0', color: '#8A4B00', fontWeight: 700 }}>
                    {importPreview.warningCount} warnings
                  </span>
                  <span style={{ padding: '4px 10px', borderRadius: 'var(--r-pill)', background: '#FDECEC', color: '#A61B1B', fontWeight: 700 }}>
                    {importPreview.errorCount} errors
                  </span>
                </div>

                <div style={{ maxHeight: 220, overflowY: 'auto', border: '1px solid var(--c-border)', borderRadius: 'var(--r-md)' }}>
                  <table style={{ width: '100%', borderCollapse: 'collapse', fontSize: 12 }}>
                    <thead>
                      <tr style={{ background: 'var(--c-subtle)', textAlign: 'left' }}>
                        <th style={{ padding: '8px 10px' }}>Row</th>
                        <th style={{ padding: '8px 10px' }}>Code</th>
                        <th style={{ padding: '8px 10px' }}>Name</th>
                        <th style={{ padding: '8px 10px' }}>Parent</th>
                        <th style={{ padding: '8px 10px' }}>Status</th>
                      </tr>
                    </thead>
                    <tbody>
                      {importPreview.previewRows.map((r) => (
                        <tr key={r.rowNumber} style={{ borderTop: '1px solid var(--c-row-divider)' }}>
                          <td style={{ padding: '6px 10px' }}>{r.rowNumber}</td>
                          <td className="mono" style={{ padding: '6px 10px' }}>{r.code}</td>
                          <td style={{ padding: '6px 10px' }}>{r.name}</td>
                          <td className="mono" style={{ padding: '6px 10px' }}>{r.parentCode}</td>
                          <td style={{ padding: '6px 10px' }}>
                            <span
                              style={{
                                fontWeight: 700,
                                color:
                                  r.status === 'error'
                                    ? '#A61B1B'
                                    : r.status === 'warning'
                                      ? '#8A4B00'
                                      : '#126B34',
                              }}
                            >
                              {r.status}
                            </span>
                            {r.messages.length > 0 && (
                              <div style={{ fontSize: 11, color: 'var(--c-text-muted)' }}>
                                {r.messages.join(' ')}
                              </div>
                            )}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>

                {importPreview.errorCount > 0 && (
                  <label style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13 }}>
                    <input
                      type="checkbox"
                      checked={importSkipErrors}
                      onChange={(e) => setImportSkipErrors(e.target.checked)}
                    />
                    Skip error rows and import the {importPreview.validCount + importPreview.warningCount} valid row(s)
                  </label>
                )}
              </>
            )
          ) : (
            <div style={{ display: 'flex', flexDirection: 'column', gap: 12 }}>
              <div style={{ padding: 14, borderRadius: 'var(--r-md)', background: '#E7F6EC', color: '#126B34', fontSize: 13 }}>
                <strong>
                  Imported {importCommitted.importedCount} location(s) into PostgreSQL.
                </strong>
                <div style={{ marginTop: 6 }}>
                  One-time Revert Key (expires in {Math.round(importCommitted.revertWindowMinutes / 60)} hours):{' '}
                  <strong className="mono" data-testid="location-import-revert-key">
                    {importCommitted.revertKey}
                  </strong>
                </div>
              </div>

              {importRevertedCount !== null ? (
                <div style={{ padding: 12, borderRadius: 'var(--r-md)', background: 'var(--c-subtle)', fontSize: 13, fontWeight: 600 }}>
                  Reverted {importRevertedCount} location(s) from this batch.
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
                      style={{
                        height: 38,
                        padding: '0 10px',
                        border: '1px solid var(--c-border-input)',
                        borderRadius: 'var(--r-md)',
                      }}
                    />
                  </label>
                  <button
                    type="button"
                    disabled={mutating || !revertKeyInput.trim()}
                    onClick={() => void handleImportRevert()}
                    style={{
                      height: 38,
                      padding: '0 14px',
                      borderRadius: 'var(--r-md)',
                      border: '1px solid #F4C7C7',
                      background: '#FDEEEE',
                      color: '#A61B1B',
                      fontSize: 13,
                      fontWeight: 700,
                      cursor: 'pointer',
                    }}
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
