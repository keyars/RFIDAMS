/**
 * Pure Transfer scan engine for TR-02 (Scan out / Dispatch) and TR-03 (Scan in / Receive).
 * Zero React or SQLite dependencies; O(1) per read so 500+ asset transfers stay instant.
 */

export type TransferMode = 'dispatch' | 'receive';
export type TransferSelectionMode = 'register' | 'on_handheld';

export interface TransferItem {
  assetId: string;
  code: string;
  name: string;
  epc: string | null;
  barcode: string | null;
  locationName: string | null;
  categoryName: string | null;
  dispatched?: boolean;
  received?: boolean;
  result?: string | null;
}

export interface ExtraScan {
  key: string; // EPC or assetId
  epc: string | null;
  assetId: string | null;
  code: string | null;
  name: string | null;
  scannedAt: number;
}

export interface TransferScanState {
  assetId: string;
  epc: string | null;
  damaged: boolean;
  scannedAt: number;
}

export interface TransferCounts {
  expected: number;
  scanned: number;
  remaining: number;
  extra: number;
  damaged: number;
  percent: number;
}

export type ScanHit =
  | { kind: 'matched'; item: TransferItem; repeated: boolean }
  | { kind: 'extra'; extra: ExtraScan; repeated: boolean }
  | { kind: 'added_open'; item: TransferItem };

const norm = (s: string) => s.trim().toUpperCase();

export class TransferScanEngine {
  readonly mode: TransferMode;
  readonly selectionMode: TransferSelectionMode;

  private readonly byAsset = new Map<string, TransferItem>();
  private readonly byEpc = new Map<string, string>();
  private readonly byBarcode = new Map<string, string>();
  private readonly order: string[] = [];

  private readonly scanned = new Map<string, TransferScanState>();
  private readonly extras = new Map<string, ExtraScan>();

  constructor(
    items: TransferItem[],
    opts: { mode: TransferMode; selectionMode: TransferSelectionMode; restored?: TransferScanState[]; restoredExtras?: ExtraScan[] },
  ) {
    this.mode = opts.mode;
    this.selectionMode = opts.selectionMode;
    for (const raw of items) {
      const epc = raw.epc ? norm(raw.epc) : null;
      const item: TransferItem = { ...raw, epc };
      this.byAsset.set(item.assetId, item);
      this.order.push(item.assetId);
      if (epc) this.byEpc.set(epc, item.assetId);
      if (item.barcode) this.byBarcode.set(norm(item.barcode), item.assetId);
      this.byBarcode.set(norm(item.code), item.assetId);
    }
    if (opts.restored) {
      for (const s of opts.restored) {
        if (this.byAsset.has(s.assetId)) this.scanned.set(s.assetId, { ...s });
      }
    }
    if (opts.restoredExtras) {
      for (const ex of opts.restoredExtras) this.extras.set(ex.key, { ...ex });
    }
  }

  /** Processes one RFID EPC read (with optional known asset lookup for extra/open-mode items). */
  readEpc(rawEpc: string, lookup?: { assetId: string; code: string; name: string } | null, now = Date.now()): ScanHit {
    const epc = norm(rawEpc);
    const id = this.byEpc.get(epc);
    if (id) {
      const repeated = this.scanned.has(id);
      if (!repeated) this.scanned.set(id, { assetId: id, epc, damaged: false, scannedAt: now });
      return { kind: 'matched', item: this.byAsset.get(id)!, repeated };
    }
    if (this.selectionMode === 'on_handheld' && this.mode === 'dispatch' && lookup) {
      if (!this.byAsset.has(lookup.assetId)) {
        const added: TransferItem = {
          assetId: lookup.assetId,
          code: lookup.code,
          name: lookup.name,
          epc,
          barcode: null,
          locationName: null,
          categoryName: null,
        };
        this.byAsset.set(added.assetId, added);
        this.byEpc.set(epc, added.assetId);
        this.byBarcode.set(norm(added.code), added.assetId);
        this.order.push(added.assetId);
        this.scanned.set(added.assetId, { assetId: added.assetId, epc, damaged: false, scannedAt: now });
        return { kind: 'added_open', item: added };
      }
    }
    const repeated = this.extras.has(epc);
    const ex: ExtraScan = this.extras.get(epc) ?? {
      key: epc,
      epc,
      assetId: lookup?.assetId ?? null,
      code: lookup?.code ?? null,
      name: lookup?.name ?? null,
      scannedAt: now,
    };
    this.extras.set(epc, ex);
    return { kind: 'extra', extra: ex, repeated };
  }

  /** Verifies an expected item by barcode/QR or manual tap (supports untagged assets). */
  verifyByCode(code: string, now = Date.now()): TransferItem | null {
    const id = this.byBarcode.get(norm(code));
    if (!id) return null;
    return this.verifyAsset(id, now);
  }

  verifyAsset(assetId: string, now = Date.now()): TransferItem | null {
    const item = this.byAsset.get(assetId);
    if (!item) return null;
    if (!this.scanned.has(assetId)) {
      this.scanned.set(assetId, { assetId, epc: item.epc, damaged: false, scannedAt: now });
    }
    return item;
  }

  unverifyAsset(assetId: string) {
    this.scanned.delete(assetId);
  }

  toggleDamaged(assetId: string): boolean {
    const s = this.scanned.get(assetId);
    if (!s) return false;
    s.damaged = !s.damaged;
    return s.damaged;
  }

  dismissExtra(key: string) {
    this.extras.delete(key);
  }

  getCounts(): TransferCounts {
    const expected = this.order.length;
    const scanned = this.scanned.size;
    const remaining = Math.max(0, expected - scanned);
    let damaged = 0;
    for (const s of this.scanned.values()) if (s.damaged) damaged++;
    const percent = expected === 0 ? (scanned > 0 ? 100 : 0) : scanned >= expected ? 100 : Math.min(99, Math.floor((100 * scanned) / expected));
    return { expected, scanned, remaining, extra: this.extras.size, damaged, percent };
  }

  scannedList(): Array<{ item: TransferItem; scan: TransferScanState }> {
    const out: Array<{ item: TransferItem; scan: TransferScanState }> = [];
    for (const scan of this.scanned.values()) {
      const item = this.byAsset.get(scan.assetId);
      if (item) out.push({ item, scan });
    }
    out.sort((a, b) => b.scan.scannedAt - a.scan.scannedAt);
    return out;
  }

  remainingList(): TransferItem[] {
    const out: TransferItem[] = [];
    for (const id of this.order) {
      if (!this.scanned.has(id)) out.push(this.byAsset.get(id)!);
    }
    return out;
  }

  extraList(): ExtraScan[] {
    return Array.from(this.extras.values()).sort((a, b) => b.scannedAt - a.scannedAt);
  }

  /** Builds the exact payload arrays (`epcs`, `assetIds`, `damagedEpcs`, `damagedAssetIds`) for dispatch/receive. */
  buildSubmission(): { epcs: string[]; assetIds: string[]; damagedEpcs: string[]; damagedAssetIds: string[] } {
    const epcs: string[] = [];
    const assetIds: string[] = [];
    const damagedEpcs: string[] = [];
    const damagedAssetIds: string[] = [];
    for (const s of this.scanned.values()) {
      if (s.epc) epcs.push(s.epc);
      assetIds.push(s.assetId);
      if (s.damaged) {
        if (s.epc) damagedEpcs.push(s.epc);
        damagedAssetIds.push(s.assetId);
      }
    }
    return { epcs, assetIds, damagedEpcs, damagedAssetIds };
  }
}
