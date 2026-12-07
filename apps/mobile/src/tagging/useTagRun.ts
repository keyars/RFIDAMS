import { useCallback, useEffect, useRef, useState } from 'react';
import { AppState, Vibration } from 'react-native';
import { openDb } from '../data/db/open';
import { useDevice } from '../device/deviceStore';
import { restore } from '../ops/store';
import { cancelOutboxItem, enqueue, flushOutbox } from '../outbox/outbox';
import { reader, requireScanner } from '../reader';
import { lookupTagOnline } from './api';
import {
  DEFAULT_WEAK_READ_DBM,
  TagRunEngine,
  type ProblemKind,
  type ReadOutcome,
  type RunCounts,
  type RunItem,
  type TagItemState,
  type TagRead,
  type TagRunStatus,
} from './run';
import {
  applyLocalBind,
  applyLocalMove,
  loadLocalActiveTags,
  loadRun,
  saveRunItem,
  saveRunProgress,
  type TagRunRow,
} from './store';

const OWNER = 'tag-assign';

export interface ActiveProblem {
  problem: ProblemKind;
  epc: string;
  rssi: number;
  assetId: string;
  holder?: { assetId: string; code: string; name: string; place: string | null };
  otherAsset?: { assetId: string; code: string; name: string };
  neededTagType?: string;
  weakLimitDbm?: number;
}

export function useTagRun(runId: string | null) {
  const [run, setRun] = useState<TagRunRow | null>(null);
  const [status, setStatus] = useState<TagRunStatus>('ready');
  const [counts, setCounts] = useState<RunCounts>({ total: 0, done: 0, skipped: 0, problem: 0, pending: 0, percent: 0 });
  const [current, setCurrent] = useState<RunItem | null>(null);
  const [version, setVersion] = useState(0);
  const [strip, setStrip] = useState<string | null>(null);
  const [activeProblem, setActiveProblem] = useState<ActiveProblem | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const engineRef = useRef<TagRunEngine | null>(null);
  const runRef = useRef<TagRunRow | null>(null);
  const statusRef = useRef<TagRunStatus>('ready');
  const mountedRef = useRef(true);
  const offsRef = useRef<Array<() => void>>([]);
  const snapMapRef = useRef(new Map<string, Awaited<ReturnType<typeof applyLocalBind>>>());

  const syncUi = useCallback(() => {
    const eng = engineRef.current;
    if (!eng || !mountedRef.current) return;
    setCounts(eng.getCounts());
    setCurrent(eng.getCurrent());
    setVersion((v) => v + 1);
  }, []);

  const reload = useCallback(async () => {
    if (!runId) { setLoading(false); return; }
    setLoading(true);
    setError(null);
    try {
      const db = await openDb();
      const loaded = await loadRun(db, runId);
      if (!loaded) { setError('This tagging run was not found on the handheld.'); setLoading(false); return; }
      const localTags = await loadLocalActiveTags(db);
      const settings = useDevice.getState().settings as { weakReadDbm?: number } | null;
      const eng = new TagRunEngine(loaded.items, {
        method: loaded.run.method,
        weakLimitDbm: settings?.weakReadDbm ?? DEFAULT_WEAK_READ_DBM,
        localActiveTags: localTags,
      });
      if (!mountedRef.current) return;
      engineRef.current = eng;
      runRef.current = loaded.run;
      statusRef.current = loaded.run.status;
      setRun(loaded.run);
      setStatus(loaded.run.status);
      syncUi();
    } catch (e) {
      if (mountedRef.current) setError(e instanceof Error ? e.message : 'Could not open tagging run.');
    } finally {
      if (mountedRef.current) setLoading(false);
    }
  }, [runId, syncUi]);

  useEffect(() => {
    mountedRef.current = true;
    void reload();
    return () => {
      mountedRef.current = false;
      offsRef.current.forEach((f) => f());
      offsRef.current = [];
      void reader.stopInventory().catch(() => {});
      void reader.release(OWNER).catch(() => {});
    };
  }, [reload]);

  const stopReader = useCallback(async () => {
    offsRef.current.forEach((f) => f());
    offsRef.current = [];
    await reader.stopInventory().catch(() => {});
    await reader.release(OWNER).catch(() => {});
  }, []);

  const pause = useCallback(async () => {
    await stopReader();
    if (!mountedRef.current) return;
    statusRef.current = 'paused';
    setStatus('paused');
    const r = runRef.current;
    const eng = engineRef.current;
    if (r && eng) {
      const db = await openDb();
      await saveRunProgress(db, r.id, 'paused', eng.getCounts());
    }
  }, [stopReader]);

  // Release reader when app goes to background
  useEffect(() => {
    const sub = AppState.addEventListener('change', (next) => {
      if (next !== 'active' && statusRef.current === 'tagging') void pause();
    });
    return () => sub.remove();
  }, [pause]);

  const persistBind = useCallback(async (item: RunItem, epc: string) => {
    const r = runRef.current;
    const eng = engineRef.current;
    if (!r || !eng) return;
    const db = await openDb();
    const snap = await applyLocalBind(db, item.assetId, epc);
    const outboxId = await enqueue(db, {
      kind: 'tag_bind',
      entityId: item.assetId,
      payload: {
        runId: r.id,
        assetId: item.assetId,
        path: 'tags/bind',
        body: {
          assetId: item.assetId,
          epc,
          method: r.method,
          printBatchItemId: item.printBatchItemId ?? undefined,
          jobId: r.jobId ?? r.clientJobId,
        },
        snap,
      },
    });
    item.outboxId = outboxId;
    snapMapRef.current.set(item.assetId, snap);
    await saveRunItem(db, r.id, item);
    await saveRunProgress(db, r.id, statusRef.current, eng.getCounts());
    void flushOutbox();
  }, []);

  const processReads = useCallback(
    async (reads: TagRead[], opts: { allowWeak?: boolean; allowWrongType?: boolean; fromPreview?: boolean } = {}): Promise<ReadOutcome | null> => {
      const eng = engineRef.current;
      const r = runRef.current;
      if (!eng || !r) return null;
      if (!opts.fromPreview && statusRef.current !== 'tagging') return null;

      const out = eng.handleReads(reads, { allowWeak: opts.allowWeak, allowWrongType: opts.allowWrongType });
      if (out.kind === 'no_tag' || out.kind === 'multiple_tags' || out.kind === 'no_target') {
        if (mountedRef.current) setStrip(out.message);
        return out;
      }
      if (out.kind === 'duplicate_ignore') return out;
      if (out.kind === 'problem') {
        if (mountedRef.current) {
          setStrip(null);
          setActiveProblem({
            problem: out.problem,
            epc: out.epc,
            rssi: out.rssi,
            assetId: out.assetId,
            holder: out.holder,
            otherAsset: out.otherAsset,
            neededTagType: out.neededTagType,
            weakLimitDbm: out.weakLimitDbm,
          });
        }
        return out;
      }

      // Assigned! Best-effort online holder check for tags not in local DB
      const onlineHolder = await lookupTagOnline(out.epc);
      if (onlineHolder && onlineHolder.assetId !== out.item.assetId) {
        eng.undo(out.item.assetId);
        if (mountedRef.current) {
          syncUi();
          setActiveProblem({
            problem: 'already_used',
            epc: out.epc,
            rssi: out.rssi,
            assetId: out.item.assetId,
            holder: onlineHolder,
          });
        }
        return { kind: 'problem', problem: 'already_used', epc: out.epc, rssi: out.rssi, assetId: out.item.assetId, holder: onlineHolder };
      }

      if (mountedRef.current) {
        setStrip(null);
        setActiveProblem(null);
        try { Vibration.vibrate(40); } catch { /* ignore */ }
      }
      await persistBind(out.item, out.epc);
      syncUi();
      return out;
    },
    [persistBind, syncUi],
  );

  const start = useCallback(async () => {
    if (!requireScanner()) return;
    if (!(await reader.claim(OWNER))) {
      setStrip('The scanner is busy with another screen.');
      return;
    }
    setStrip(null);
    offsRef.current.push(
      reader.onTags((batch) => {
        if (statusRef.current !== 'tagging') return;
        const reads: TagRead[] = batch
          .filter((x) => x.epc)
          .map((x) => ({ epc: x.epc, rssi: typeof x.rssi === 'number' ? x.rssi : -60 }));
        void processReads(reads);
      }),
    );
    offsRef.current.push(reader.onProblem((p) => { if (mountedRef.current) setStrip(p.message); }));
    try {
      await reader.startInventory();
      statusRef.current = 'tagging';
      setStatus('tagging');
      const r = runRef.current;
      const eng = engineRef.current;
      if (r && eng) {
        const db = await openDb();
        await saveRunProgress(db, r.id, 'tagging', eng.getCounts());
      }
    } catch (e) {
      setStrip(e instanceof Error ? e.message : 'The scanner did not start.');
      await stopReader();
    }
  }, [processReads, stopReader]);

  const skipAsset = useCallback(async (assetId: string, reason: string, note: string | null = null) => {
    const eng = engineRef.current;
    const r = runRef.current;
    if (!eng || !r) return;
    const item = eng.skip(assetId, reason, note);
    const db = await openDb();
    await saveRunItem(db, r.id, item);
    await saveRunProgress(db, r.id, statusRef.current, eng.getCounts());
    await enqueue(db, {
      kind: 'tag_skip',
      entityId: assetId,
      payload: {
        runId: r.id,
        assetId,
        path: `tagging-jobs/${encodeURIComponent(r.jobId ?? r.clientJobId)}/assets/${encodeURIComponent(assetId)}/skip`,
        body: { reason, note: note ?? undefined },
      },
    });
    void flushOutbox();
    setActiveProblem(null);
    syncUi();
  }, [syncUi]);

  const recordProblem = useCallback(async (assetId: string, kind: ProblemKind, reason: string, note: string | null = null, epc: string | null = null) => {
    const eng = engineRef.current;
    const r = runRef.current;
    if (!eng || !r) return;
    const item = eng.recordProblem(assetId, kind, reason, note, Date.now(), epc);
    const db = await openDb();
    await saveRunItem(db, r.id, item);
    await saveRunProgress(db, r.id, statusRef.current, eng.getCounts());
    await enqueue(db, {
      kind: 'tag_problem',
      entityId: assetId,
      payload: {
        runId: r.id,
        assetId,
        path: `tagging-jobs/${encodeURIComponent(r.jobId ?? r.clientJobId)}/assets/${encodeURIComponent(assetId)}/problem`,
        body: { kind, reason, note: note ?? undefined },
      },
    });
    void flushOutbox();
    setActiveProblem(null);
    syncUi();
  }, [syncUi]);

  const resetAsset = useCallback(async (assetId: string) => {
    const eng = engineRef.current;
    const r = runRef.current;
    if (!eng || !r) return;
    const item = eng.reset(assetId);
    const db = await openDb();
    await saveRunItem(db, r.id, item);
    await saveRunProgress(db, r.id, statusRef.current, eng.getCounts());
    await enqueue(db, {
      kind: 'tag_reset',
      entityId: assetId,
      payload: {
        runId: r.id,
        assetId,
        path: `tagging-jobs/${encodeURIComponent(r.jobId ?? r.clientJobId)}/assets/${encodeURIComponent(assetId)}/reset`,
        body: {},
      },
    });
    void flushOutbox();
    syncUi();
  }, [syncUi]);

  const undoAsset = useCallback(async (assetId: string): Promise<{ ok: boolean; message?: string }> => {
    const eng = engineRef.current;
    const r = runRef.current;
    if (!eng || !r) return { ok: false, message: 'No active run.' };
    const item = eng.getItem(assetId);
    if (!item || item.state !== 'done') return { ok: false, message: 'Not assigned.' };
    if (item.sent) return { ok: false, message: 'Use Replace tag to change it.' };
    const db = await openDb();
    if (item.outboxId) {
      const cancelled = await cancelOutboxItem(db, item.outboxId);
      if (!cancelled) {
        eng.markSent(assetId);
        syncUi();
        return { ok: false, message: 'Use Replace tag to change it.' };
      }
    }
    const res = eng.undo(assetId);
    if (!res.ok) return res;
    const snap = snapMapRef.current.get(assetId);
    if (snap) {
      await restore(db, snap);
      snapMapRef.current.delete(assetId);
    }
    await saveRunItem(db, r.id, res.item);
    await saveRunProgress(db, r.id, statusRef.current, eng.getCounts());
    syncUi();
    return { ok: true };
  }, [syncUi]);

  const moveTagToAsset = useCallback(async (epc: string, fromAssetId: string, toAssetId: string, reason = 'Moved during tagging') => {
    const eng = engineRef.current;
    const r = runRef.current;
    if (!eng || !r) return;
    const db = await openDb();
    const snap = await applyLocalMove(db, fromAssetId, toAssetId, epc);
    const outboxId = await enqueue(db, {
      kind: 'tag_move',
      entityId: toAssetId,
      payload: {
        runId: r.id,
        assetId: toAssetId,
        path: 'tags/move',
        body: { epc, toAssetId, reason, jobId: r.jobId ?? r.clientJobId },
        snap,
      },
    });
    const moved = eng.moveTag(epc, fromAssetId, toAssetId, Date.now(), outboxId);
    await saveRunItem(db, r.id, moved);
    const oldItem = eng.getItem(fromAssetId);
    if (oldItem) await saveRunItem(db, r.id, oldItem);
    await saveRunProgress(db, r.id, statusRef.current, eng.getCounts());
    void flushOutbox();
    setActiveProblem(null);
    syncUi();
  }, [syncUi]);

  const finish = useCallback(async () => {
    await stopReader();
    const r = runRef.current;
    const eng = engineRef.current;
    if (!r || !eng) return;
    const now = Date.now();
    statusRef.current = 'finished';
    setStatus('finished');
    const db = await openDb();
    await saveRunProgress(db, r.id, 'finished', eng.getCounts(), now);
    await enqueue(db, {
      kind: 'tag_finish',
      entityId: r.jobId ?? r.clientJobId,
      payload: {
        runId: r.id,
        path: `tagging-jobs/${encodeURIComponent(r.jobId ?? r.clientJobId)}/finish`,
        body: { summary: eng.getCounts() },
      },
    });
    void flushOutbox();
  }, [stopReader]);

  const selectCurrent = useCallback((assetId: string) => {
    engineRef.current?.setCurrent(assetId);
    setActiveProblem(null);
    syncUi();
  }, [syncUi]);

  const selectByBarcode = useCallback((code: string) => {
    const found = engineRef.current?.selectByBarcode(code) ?? null;
    if (!found) setStrip(`No asset in this run matches "${code}".`);
    else setStrip(null);
    syncUi();
    return found;
  }, [syncUi]);

  const listByState = useCallback((st: TagItemState): RunItem[] => {
    return engineRef.current ? engineRef.current.listByState(st) : [];
  }, [version]);

  return {
    run,
    status,
    counts,
    current,
    strip,
    activeProblem,
    clearProblem: () => setActiveProblem(null),
    loading,
    error,
    reload,
    start,
    pause,
    finish,
    processReads,
    skipAsset,
    recordProblem,
    resetAsset,
    undoAsset,
    moveTagToAsset,
    selectCurrent,
    selectByBarcode,
    listByState,
  };
}
