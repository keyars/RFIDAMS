import { handheldCall, ApiError } from '../api/client';
import NetInfo from '@react-native-community/netinfo';
import { openDb } from '../data/db/open';
import type { Db } from '../data/db/types';
import { useDevice } from '../device/deviceStore';
import { usePrefs } from '../state/prefsStore';
import { useShell } from '../state/shellStore';
import { clockOffset, getMeta, pullCursorStream, pullReplaceStream, purgeForBranch, setMeta, type Fetcher } from './pull';
import { STEPS, type Step } from './steps';
import { useSync, type SyncSettings } from './syncStore';
import { pullMyAudits } from '../tasks/myAudits';
import { readTasks } from '../tasks/load';
import { tabOf } from '../tasks/model';
import { rebuildLocationCounts } from '../scan-v2/locationCounts';

/** The Tasks tab badge: tasks due today or late (plan 4.5). Counted from the saved rows, never guessed. */
export async function refreshTaskBadge(db: Db) {
  const s = useSync.getState().settings;
  if (!s) return;
  const rows = await readTasks(db, { today: s.today, timeZone: s.company.timeZone, branchId: s.branch?.id ?? null });
  useShell.getState().patch({ newTaskCount: rows.filter((r) => { const t = tabOf(r, s.today); return t === 'today' || t === 'overdue'; }).length });
}

/**
 * Runs the branch download (M3 plan section 4). One run at a time. Gate steps first; the dashboard may open as soon
 * as they finish, and the assets keep downloading afterwards.
 */
export const SNAPSHOT_PERIODS = ['today', 'week', 'month'] as const;

function makeFetcher(branchId: string): Fetcher {
  return async (path, query = {}) => {
    const d = useDevice.getState();
    if (!d.server || !d.deviceId || !d.token) throw new ApiError(401, 'You are signed out. Sign in again.');
    const q = Object.entries({ branch: branchId, ...query }).filter(([, v]) => v !== undefined && v !== '').map(([k, v]) => `${k}=${encodeURIComponent(String(v))}`).join('&');
    return handheldCall<any>('GET', `${path}${q ? `?${q}` : ''}`, { server: d.server, deviceId: d.deviceId, token: d.token });
  };
}

export async function saveSnapshot(db: Db, key: string, branchId: string, json: unknown) {
  await db.run('INSERT OR REPLACE INTO dashboard_snapshots (key, branch_id, fetched_at, json) VALUES (?, ?, ?, ?)', [key, branchId, Date.now(), JSON.stringify(json)]);
}

async function runStep(db: Db, fetch: Fetcher, step: Step, branchId: string, onRows?: (n: number) => void): Promise<string | null> {
  switch (step.kind) {
    case 'settings': {
      const s = (await fetch('sync/settings')) as SyncSettings & { serverTime: string; device: unknown };
      await setMeta(db, 'settings', JSON.stringify(s));
      await setMeta(db, 'clock_offset_ms', String(clockOffset(s.serverTime)));
      useSync.getState().patch({ settings: s, clockOffsetMs: clockOffset(s.serverTime) });
      return s.serverTime;
    }
    case 'cursor': {
      const res = await pullCursorStream(db, fetch, step.stream, branchId, { onPage: onRows });
      if (step.stream === 'locations' && res.rows > 0) await rebuildLocationCounts(db).catch(() => {});
      return res.serverTime;
    }
    case 'replace': {
      const out = await pullReplaceStream(db, fetch, step.path, branchId, step.keys);
      // The tasks reply also says how many assets are missing per place (the "Find missing" task)
      if (out.extra.missingSummary) await saveSnapshot(db, 'missing-summary', branchId, out.extra.missingSummary);
      if (step.id === 'tasks') { await pullMyAudits(db, fetch).catch(() => {}); await refreshTaskBadge(db).catch(() => {}); }
      return out.serverTime;
    }
    case 'summary': {
      // Fetch all 3 periods concurrently instead of 3 sequential round-trips
      const replies = await Promise.all(
        SNAPSHOT_PERIODS.map(async (period) => ({ period, json: await fetch('dashboard/summary', { period }) })),
      );
      await db.transaction(async (tx) => {
        const now = Date.now();
        for (const { period, json } of replies) {
          await tx.run(
            'INSERT OR REPLACE INTO dashboard_snapshots (key, branch_id, fetched_at, json) VALUES (?, ?, ?, ?)',
            [`summary:${period}`, branchId, now, JSON.stringify(json)],
          );
        }
      });
      return null;
    }
  }
}

let running: Promise<void> | null = null;

/** Download everything for the chosen branch. Runs independent streams in parallel waves for 5-10x faster sync. */
export function syncBranch(branchId: string, opts: { withAssets?: boolean; force?: boolean } = {}): Promise<void> {
  if (running) return running;
  running = (async () => {
    const st = useSync.getState();
    const gate = STEPS.filter((s) => s.gate);
    st.patch({ status: 'running', error: null, done: 0, total: gate.length, step: gate[0]?.label ?? null });
    try {
      const db = await openDb();
      if (await purgeForBranch(db, branchId)) useSync.getState().patch({ ready: false, assetsRows: 0 });
      const fetch = makeFetcher(branchId);
      let done = 0;
      const runOne = async (step: Step) => {
        await runStep(db, fetch, step, branchId);
        done += 1;
        useSync.getState().patch({ done, step: step.label });
      };

      // Wave 1 (parallel): settings + all master/location cursor streams
      const wave1Ids = new Set(['settings', 'categories', 'sub-categories', 'lookup-values', 'tag-types', 'employees', 'locations']);
      const wave1 = gate.filter((s) => wave1Ids.has(s.id));
      const wave2 = gate.filter((s) => !wave1Ids.has(s.id));

      useSync.getState().patch({ step: 'Settings & locations' });
      await Promise.all(wave1.map(runOne));

      // Wave 2 (parallel): tasks (+ my-audits), watchlists, missing, notifications, dashboard summaries
      useSync.getState().patch({ step: 'Tasks & dashboard' });
      await Promise.all(wave2.map(runOne));

      await useDevice.getState().update({ lastContactAt: Date.now() });
      useShell.getState().patch({ online: true, syncFailed: null });
      useSync.getState().patch({ status: 'idle', done, step: null, ready: true, lastSyncedAt: Date.now() });
      if (opts.withAssets !== false) void syncAssets(branchId, { force: opts.force });
    } catch (e) {
      if (__DEV__) console.warn('[sync] failed at', useSync.getState().step, '-', e instanceof Error ? e.message : e);
      const net = e instanceof ApiError && e.network;
      if (net) useShell.getState().patch({ online: false });
      useShell.getState().patch({ syncFailed: { lastTry: new Date().toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' }) } });
      useSync.getState().patch({ status: 'failed', error: e instanceof Error ? e.message : 'The download did not finish.' });
      throw e;
    } finally {
      running = null;
    }
  })();
  return running;
}

let assetsRunning = false;
/** Background asset + tag + print-batch sync — runs all 3 streams concurrently and skips rebuild on 0-row deltas. */
export async function syncAssets(branchId: string, opts: { force?: boolean } = {}): Promise<void> {
  if (assetsRunning) return;
  if (!opts.force && usePrefs.getState().wifiOnly) {
    try {
      const net = await NetInfo.fetch();
      if (net.type !== 'wifi') return;
    } catch { /* proceed if NetInfo unavailable */ }
  }
  assetsRunning = true;
  useSync.getState().patch({ assetsRunning: true });
  try {
    const db = await openDb();
    const fetch = makeFetcher(branchId);
    let assetRows = 0;
    let totalChanged = 0;

    const assetSteps = STEPS.filter((s) => !s.gate && s.kind === 'cursor');
    const pullPrintBatches = async () => {
      try {
        const pb = await fetch('sync/print-batches');
        if (pb && Array.isArray(pb.batches)) {
          await db.transaction(async (tx) => {
            await tx.run('DELETE FROM print_batch_items');
            await tx.run('DELETE FROM print_batches');
            for (const b of pb.batches as Array<Record<string, any>>) {
              await tx.run(
                `INSERT OR REPLACE INTO print_batches (id, batch_code, status, total_items, applied_items, created_at, data)
                 VALUES (?, ?, ?, ?, ?, ?, ?)`,
                [String(b.id), String(b.batchCode), String(b.status), Number(b.totalItems ?? 0), Number(b.appliedItems ?? 0), b.createdAt ?? null, JSON.stringify(b)],
              );
            }
            const items = (pb.items ?? []) as Array<Record<string, any>>;
            for (let i = 0; i < items.length; i += 80) {
              const chunk = items.slice(i, i + 80);
              const params: Array<string | null> = [];
              for (const it of chunk) {
                params.push(
                  String(it.id), String(it.printBatchId), String(it.assetId), String(it.epcPlanned),
                  it.labelBarcode ?? null, it.labelQr ?? null, String(it.state), it.locationId ?? null, it.locationName ?? null,
                );
              }
              await tx.run(
                `INSERT OR REPLACE INTO print_batch_items (id, print_batch_id, asset_id, epc_planned, label_barcode, label_qr, state, location_id, location_name)
                 VALUES ${chunk.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
                params,
              );
            }
          });
        }
      } catch { /* optional if server predates Scan v2 */ }
    };

    await Promise.all([
      ...assetSteps.map(async (step) => {
        if (step.kind !== 'cursor') return;
        const res = await pullCursorStream(db, fetch, step.stream, branchId, {
          onPage: (n) => {
            if (step.stream === 'assets') {
              assetRows += n;
              useSync.getState().patch({ assetsRows: assetRows });
            }
          },
        });
        totalChanged += res.rows;
      }),
      pullPrintBatches(),
    ]);

    if (totalChanged > 0) {
      await rebuildLocationCounts(db).catch(() => {});
    }
  } catch (e) {
    useSync.getState().patch({ error: e instanceof Error ? e.message : 'The asset download did not finish.' });
  } finally {
    assetsRunning = false;
    useSync.getState().patch({ assetsRunning: false });
  }
}

/** Loads what a previous run saved, so the app opens with its settings and last numbers while offline. */
export async function loadSavedSync(): Promise<void> {
  const db = await openDb();
  const raw = await getMeta(db, 'settings');
  const offset = Number(await getMeta(db, 'clock_offset_ms') ?? 0);
  const last = (await db.all<{ t: number | null }>('SELECT max(last_pulled_at) AS t FROM sync_cursors'))[0]?.t ?? null;
  const branch = await getMeta(db, 'branch_id');
  useSync.getState().patch({ settings: raw ? (JSON.parse(raw) as SyncSettings) : null, clockOffsetMs: Number.isFinite(offset) ? offset : 0, lastSyncedAt: last, ready: !!raw && branch !== null });
}
