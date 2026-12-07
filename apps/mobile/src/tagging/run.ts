/**
 * Pure tagging-run engine for M6 Tag assign (bulk).
 * Zero React or SQLite dependencies; O(1) per read so 5,000-asset runs stay well under 50 ms per read.
 */

export type TagMethod = 'batch_confirm' | 'guided_queue' | 'scan_to_bind';
export type TagItemState = 'pending' | 'done' | 'skipped' | 'problem';
export type TagRunStatus = 'ready' | 'tagging' | 'paused' | 'finished';
export type ProblemKind = 'already_used' | 'wrong_type' | 'weak_read' | 'other_label' | 'other';

export const SKIP_REASONS = [
  'Not found here',
  'Cannot reach',
  'Needs a different tag',
  'Damaged',
  'Other',
] as const;

export const MULTIPLE_TAG_MARGIN_DB = 6;
export const DEFAULT_WEAK_READ_DBM = -70;

export interface NeededTagType {
  id: string;
  name: string;
  prefixes: string[];
}

export interface RunItem {
  assetId: string;
  sequence: number;
  code: string;
  name: string;
  place: string | null;
  path: string | null;
  barcode: string | null;
  qr: string | null;
  plannedEpc: string | null;
  printBatchItemId: string | null;
  neededTagType: NeededTagType | null;
  state: TagItemState;
  epc: string | null;
  problemKind: ProblemKind | null;
  reason: string | null;
  note: string | null;
  updatedAt: number | null;
  sent: boolean;
  outboxId: string | null;
}

export interface TagRead {
  epc: string;
  rssi: number;
}

export interface EpcHolder {
  assetId: string;
  code: string;
  name: string;
  place: string | null;
}

export interface RunCounts {
  total: number;
  done: number;
  skipped: number;
  problem: number;
  pending: number;
  percent: number;
}

export type ReadOutcome =
  | { kind: 'no_tag'; message: string }
  | { kind: 'multiple_tags'; message: string; count: number }
  | { kind: 'no_target'; message: string }
  | { kind: 'duplicate_ignore'; epc: string; assetId: string }
  | {
      kind: 'problem';
      problem: ProblemKind;
      epc: string;
      rssi: number;
      assetId: string;
      holder?: EpcHolder;
      otherAsset?: { assetId: string; code: string; name: string };
      neededTagType?: string;
      weakLimitDbm?: number;
    }
  | { kind: 'assigned'; item: RunItem; epc: string; rssi: number };

export function normalizeEpc(epc: string): string {
  return epc.trim().toUpperCase();
}

/** Percent is never 100 until every asset in the run is bound. */
export function computePercent(done: number, total: number): number {
  if (total <= 0) return 0;
  if (done >= total) return 100;
  return Math.min(99, Math.floor((100 * done) / total));
}

/** Queue order: print-batch sequence for batch_confirm; otherwise walk the building (path, then code). */
export function sortRunItems(items: RunItem[], method: TagMethod): RunItem[] {
  const copy = [...items];
  if (method === 'batch_confirm') {
    copy.sort((a, b) => a.sequence - b.sequence || a.code.localeCompare(b.code));
  } else {
    copy.sort((a, b) => {
      const pa = a.path ?? '\uffff';
      const pb = b.path ?? '\uffff';
      if (pa !== pb) return pa < pb ? -1 : 1;
      if (a.code !== b.code) return a.code.localeCompare(b.code);
      return a.sequence - b.sequence;
    });
  }
  return copy;
}

export class TagRunEngine {
  readonly method: TagMethod;
  readonly weakLimitDbm: number;

  private readonly byAsset = new Map<string, RunItem>();
  private readonly orderedIds: string[] = [];
  private readonly byPlannedEpc = new Map<string, string>();
  private readonly byBarcode = new Map<string, string>();
  private readonly assignedEpcs = new Map<string, EpcHolder>();
  private readonly localEpcs = new Map<string, EpcHolder>();

  private doneCount = 0;
  private skippedCount = 0;
  private problemCount = 0;
  private pendingCount = 0;
  private currentId: string | null = null;
  private lockedForBarcode = false;

  constructor(
    items: RunItem[],
    opts: { method: TagMethod; weakLimitDbm?: number; localActiveTags?: Map<string, EpcHolder> },
  ) {
    this.method = opts.method;
    this.weakLimitDbm = opts.weakLimitDbm ?? DEFAULT_WEAK_READ_DBM;
    if (opts.localActiveTags) {
      for (const [k, v] of opts.localActiveTags) this.localEpcs.set(normalizeEpc(k), v);
    }
    const sorted = sortRunItems(items, opts.method);
    for (const raw of sorted) {
      const item: RunItem = { ...raw, epc: raw.epc ? normalizeEpc(raw.epc) : null, plannedEpc: raw.plannedEpc ? normalizeEpc(raw.plannedEpc) : null };
      this.byAsset.set(item.assetId, item);
      this.orderedIds.push(item.assetId);
      if (item.plannedEpc) this.byPlannedEpc.set(item.plannedEpc, item.assetId);
      if (item.barcode) this.byBarcode.set(item.barcode.trim().toUpperCase(), item.assetId);
      if (item.qr) this.byBarcode.set(item.qr.trim().toUpperCase(), item.assetId);
      this.byBarcode.set(item.code.trim().toUpperCase(), item.assetId);
      this.bumpCount(item.state, 1);
      if (item.state === 'done' && item.epc) {
        this.assignedEpcs.set(item.epc, { assetId: item.assetId, code: item.code, name: item.name, place: item.place });
      }
    }
    this.currentId = this.method === 'scan_to_bind' ? null : this.nextPendingFrom(0);
  }

  private bumpCount(state: TagItemState, delta: number) {
    if (state === 'done') this.doneCount += delta;
    else if (state === 'skipped') this.skippedCount += delta;
    else if (state === 'problem') this.problemCount += delta;
    else this.pendingCount += delta;
  }

  private setState(item: RunItem, next: TagItemState) {
    if (item.state === next) return;
    this.bumpCount(item.state, -1);
    item.state = next;
    this.bumpCount(next, 1);
  }

  private nextPendingFrom(startIdx: number): string | null {
    const n = this.orderedIds.length;
    for (let i = startIdx; i < n; i++) {
      const it = this.byAsset.get(this.orderedIds[i]!)!;
      if (it.state === 'pending') return it.assetId;
    }
    for (let i = 0; i < startIdx && i < n; i++) {
      const it = this.byAsset.get(this.orderedIds[i]!)!;
      if (it.state === 'pending') return it.assetId;
    }
    return null;
  }

  getCounts(): RunCounts {
    const total = this.orderedIds.length;
    return {
      total,
      done: this.doneCount,
      skipped: this.skippedCount,
      problem: this.problemCount,
      pending: this.pendingCount,
      percent: computePercent(this.doneCount, total),
    };
  }

  getItem(assetId: string): RunItem | null {
    return this.byAsset.get(assetId) ?? null;
  }

  getCurrent(): RunItem | null {
    return this.currentId ? (this.byAsset.get(this.currentId) ?? null) : null;
  }

  setCurrent(assetId: string | null, lockedForBarcode = false): RunItem | null {
    if (!assetId) {
      this.currentId = null;
      this.lockedForBarcode = false;
      return null;
    }
    const it = this.byAsset.get(assetId);
    if (!it) return null;
    this.currentId = it.assetId;
    this.lockedForBarcode = lockedForBarcode;
    return it;
  }

  /** Picks an asset in this run by its barcode, QR, or asset code (used by scan_to_bind or batch_confirm fallback). */
  selectByBarcode(code: string): RunItem | null {
    const key = code.trim().toUpperCase();
    const id = this.byBarcode.get(key);
    if (!id) return null;
    return this.setCurrent(id, true);
  }

  /** Returns items in a given tab, newest updated first for done/skipped/problem, queue order for pending. */
  listByState(state: TagItemState): RunItem[] {
    const out: RunItem[] = [];
    for (const id of this.orderedIds) {
      const it = this.byAsset.get(id)!;
      if (it.state === state) out.push(it);
    }
    if (state !== 'pending') {
      out.sort((a, b) => (b.updatedAt ?? 0) - (a.updatedAt ?? 0) || a.sequence - b.sequence);
    }
    return out;
  }

  allItems(): RunItem[] {
    return this.orderedIds.map((id) => this.byAsset.get(id)!);
  }

  /**
   * Evaluates one trigger pull (list of tag reads) in exact section 1.4 order.
   * When valid, assigns the tag to the target asset immediately and advances the queue.
   */
  handleReads(
    reads: TagRead[],
    opts: { now?: number; allowWeak?: boolean; allowWrongType?: boolean; outboxId?: string | null } = {},
  ): ReadOutcome {
    const now = opts.now ?? Date.now();

    // 1. No tag
    if (reads.length === 0) {
      return { kind: 'no_tag', message: 'No tag answered. Hold the tag closer.' };
    }

    // Deduplicate by uppercase EPC keeping strongest RSSI
    const best = new Map<string, number>();
    for (const r of reads) {
      const epc = normalizeEpc(r.epc);
      if (!epc) continue;
      const prev = best.get(epc);
      if (prev === undefined || r.rssi > prev) best.set(epc, r.rssi);
    }
    const unique = Array.from(best.entries()).sort((a, b) => b[1] - a[1]);
    if (unique.length === 0) {
      return { kind: 'no_tag', message: 'No tag answered. Hold the tag closer.' };
    }

    // 2. Several tags (strongest must be at least 6 dB stronger than second)
    const [strongestEpc, strongestRssi] = unique[0]!;
    if (unique.length >= 2) {
      const secondRssi = unique[1]![1];
      if (strongestRssi - secondRssi < MULTIPLE_TAG_MARGIN_DB) {
        return {
          kind: 'multiple_tags',
          message: 'More than one tag is near the reader. Hold only one.',
          count: unique.length,
        };
      }
    }

    // Resolve target asset for this method
    const plannedOwnerId = this.byPlannedEpc.get(strongestEpc) ?? null;
    let target: RunItem | null = null;
    if (this.method === 'batch_confirm') {
      if (this.lockedForBarcode && this.currentId) {
        target = this.byAsset.get(this.currentId) ?? null;
      } else if (plannedOwnerId) {
        target = this.byAsset.get(plannedOwnerId) ?? null;
      } else {
        target = this.currentId ? (this.byAsset.get(this.currentId) ?? null) : null;
      }
    } else {
      target = this.currentId ? (this.byAsset.get(this.currentId) ?? null) : null;
    }

    if (!target) {
      return {
        kind: 'no_target',
        message: this.method === 'scan_to_bind' ? 'Scan an asset QR or barcode first.' : 'Every asset in this run is already handled.',
      };
    }

    // Double pull of the same tag on the same already-done asset is ignored
    if (target.state === 'done' && target.epc === strongestEpc) {
      return { kind: 'duplicate_ignore', epc: strongestEpc, assetId: target.assetId };
    }

    // 3. Weak read (strictly weaker than weakLimitDbm; e.g. -70 is OK, -71 is weak)
    if (!opts.allowWeak && strongestRssi < this.weakLimitDbm) {
      return {
        kind: 'problem',
        problem: 'weak_read',
        epc: strongestEpc,
        rssi: strongestRssi,
        assetId: target.assetId,
        weakLimitDbm: this.weakLimitDbm,
      };
    }

    // 4. Already used on another asset (in this run or in local DB)
    const holder = this.assignedEpcs.get(strongestEpc) ?? this.localEpcs.get(strongestEpc);
    if (holder && holder.assetId !== target.assetId) {
      return {
        kind: 'problem',
        problem: 'already_used',
        epc: strongestEpc,
        rssi: strongestRssi,
        assetId: target.assetId,
        holder,
      };
    }

    // 5. Label belongs to another asset (pre-printed label method)
    if (this.method === 'batch_confirm') {
      if (plannedOwnerId && plannedOwnerId !== target.assetId) {
        const other = this.byAsset.get(plannedOwnerId)!;
        return {
          kind: 'problem',
          problem: 'other_label',
          epc: strongestEpc,
          rssi: strongestRssi,
          assetId: target.assetId,
          otherAsset: { assetId: other.assetId, code: other.code, name: other.name },
        };
      }
      if (target.plannedEpc && target.plannedEpc !== strongestEpc) {
        return {
          kind: 'problem',
          problem: 'other_label',
          epc: strongestEpc,
          rssi: strongestRssi,
          assetId: target.assetId,
        };
      }
    }

    // 6. Wrong tag type (only when the category's default tag type has EPC prefixes configured)
    if (!opts.allowWrongType && target.neededTagType && target.neededTagType.prefixes.length > 0) {
      const ok = target.neededTagType.prefixes.some((p) => strongestEpc.startsWith(normalizeEpc(p)));
      if (!ok) {
        return {
          kind: 'problem',
          problem: 'wrong_type',
          epc: strongestEpc,
          rssi: strongestRssi,
          assetId: target.assetId,
          neededTagType: target.neededTagType.name,
        };
      }
    }

    // 7. Assigned
    const assigned = this.assign(target.assetId, strongestEpc, now, opts.outboxId ?? null);
    return { kind: 'assigned', item: assigned, epc: strongestEpc, rssi: strongestRssi };
  }

  assign(assetId: string, epcRaw: string, now = Date.now(), outboxId: string | null = null): RunItem {
    const item = this.byAsset.get(assetId);
    if (!item) throw new Error('Asset is not in this tagging run.');
    const epc = normalizeEpc(epcRaw);
    if (item.epc && item.epc !== epc) this.assignedEpcs.delete(item.epc);
    this.setState(item, 'done');
    item.epc = epc;
    item.problemKind = null;
    item.reason = null;
    item.note = null;
    item.updatedAt = now;
    item.sent = false;
    item.outboxId = outboxId;
    this.assignedEpcs.set(epc, { assetId: item.assetId, code: item.code, name: item.name, place: item.place });
    this.advanceAfter(assetId);
    return item;
  }

  skip(assetId: string, reason: string, note: string | null = null, now = Date.now()): RunItem {
    const item = this.byAsset.get(assetId);
    if (!item) throw new Error('Asset is not in this tagging run.');
    if (item.state === 'done') return item;
    this.setState(item, 'skipped');
    item.problemKind = null;
    item.reason = reason.trim();
    item.note = note?.trim() || null;
    item.updatedAt = now;
    item.sent = false;
    this.advanceAfter(assetId);
    return item;
  }

  recordProblem(assetId: string, kind: ProblemKind, reason: string, note: string | null = null, now = Date.now(), epc: string | null = null): RunItem {
    const item = this.byAsset.get(assetId);
    if (!item) throw new Error('Asset is not in this tagging run.');
    if (item.state === 'done') return item;
    this.setState(item, 'problem');
    item.problemKind = kind;
    item.reason = reason.trim();
    item.note = note?.trim() || null;
    if (epc) item.epc = normalizeEpc(epc);
    item.updatedAt = now;
    item.sent = false;
    this.advanceAfter(assetId);
    return item;
  }

  /** Moves an item back to pending and makes it current ("Tag now"). */
  reset(assetId: string, now = Date.now()): RunItem {
    const item = this.byAsset.get(assetId);
    if (!item) throw new Error('Asset is not in this tagging run.');
    if (item.state === 'done') return item;
    this.setState(item, 'pending');
    item.problemKind = null;
    item.reason = null;
    item.note = null;
    item.epc = null;
    item.updatedAt = now;
    item.sent = false;
    this.currentId = assetId;
    this.lockedForBarcode = false;
    return item;
  }

  /** Undo an assigned row only while its bind has not yet been sent to the server. */
  undo(assetId: string, now = Date.now()): { ok: true; item: RunItem; outboxId: string | null } | { ok: false; message: string } {
    const item = this.byAsset.get(assetId);
    if (!item || item.state !== 'done') return { ok: false, message: 'This asset is not assigned.' };
    if (item.sent) return { ok: false, message: 'Use Replace tag to change it.' };
    const outboxId = item.outboxId;
    if (item.epc) this.assignedEpcs.delete(item.epc);
    this.setState(item, 'pending');
    item.epc = null;
    item.updatedAt = now;
    item.outboxId = null;
    this.currentId = assetId;
    this.lockedForBarcode = false;
    return { ok: true, item, outboxId };
  }

  /** Moves an active EPC off another asset onto `toAssetId` (TA-04 "Move this tag"). */
  moveTag(epcRaw: string, fromAssetId: string, toAssetId: string, now = Date.now(), outboxId: string | null = null): RunItem {
    const epc = normalizeEpc(epcRaw);
    this.assignedEpcs.delete(epc);
    this.localEpcs.delete(epc);
    const oldItem = this.byAsset.get(fromAssetId);
    if (oldItem && oldItem.state === 'done') {
      this.setState(oldItem, 'pending');
      oldItem.epc = null;
      oldItem.sent = false;
      oldItem.outboxId = null;
      oldItem.updatedAt = now;
    }
    return this.assign(toAssetId, epc, now, outboxId);
  }

  markSent(assetId: string) {
    const item = this.byAsset.get(assetId);
    if (item) {
      item.sent = true;
      item.outboxId = null;
    }
  }

  /** Called when the server gives a final 4xx refusal for a queued bind: never silently lost. */
  markRefused(assetId: string, serverReason: string, now = Date.now()): RunItem | null {
    const item = this.byAsset.get(assetId);
    if (!item) return null;
    if (item.epc) this.assignedEpcs.delete(item.epc);
    this.setState(item, 'problem');
    item.problemKind = 'other';
    item.reason = serverReason.slice(0, 200);
    item.sent = false;
    item.outboxId = null;
    item.updatedAt = now;
    return item;
  }

  private advanceAfter(assetId: string) {
    this.lockedForBarcode = false;
    if (this.method === 'scan_to_bind') {
      if (this.currentId === assetId) this.currentId = null;
      return;
    }
    if (this.currentId === assetId) {
      const idx = this.orderedIds.indexOf(assetId);
      this.currentId = this.nextPendingFrom(idx >= 0 ? idx + 1 : 0);
    }
  }
}
