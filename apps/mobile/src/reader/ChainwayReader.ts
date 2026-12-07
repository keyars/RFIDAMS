import type { ReaderDriver, ReaderProblem, ReaderStatus, TagRead, TriggerEvent } from './types';

/**
 * The Chainway C72 / C66 behind the contract. It talks to the native module `RfidHalModule`, which batches tags every 100 ms
 * and sends five events. Everything about the hardware stays on the other side of that module.
 * The module and its event source are passed in, so the same code runs in tests against a fake.
 */
export type NativeReader = {
  initializeReader(): Promise<unknown>;
  startInventory(): Promise<unknown>;
  stopInventory(): Promise<unknown>;
  setPowerLevel(level: number): Promise<unknown>;
  getBatteryPercentage(): Promise<{ percentage?: number; level?: number; charging?: boolean } | number>;
  claimWorkflow(owner: string): Promise<unknown>;
  revokeWorkflow(owner: string): Promise<unknown>;
  /** Present when the module was built with the imager (barcode / QR). */
  scanBarcode?(timeoutMs: number): Promise<string | null>;
};
export type EventSource = { addListener(event: string, fn: (payload: any) => void): { remove(): void } };

type Batch = { reads?: Array<{ epc?: string; rssi?: string | number | null; count?: number; timestamp?: number }> };

/** The reader gives signal strength as text like "-52.3"; anything else is "unknown". */
export function parseRssi(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v.trim()) : NaN;
  return Number.isFinite(n) ? n : null;
}

export class ChainwayReader implements ReaderDriver {
  readonly integrated = true;
  private st: ReaderStatus = { connected: false, rfidReady: false, batteryPct: null, charging: false };
  private statusFns = new Set<(s: ReaderStatus) => void>();
  private tagFns = new Set<(r: TagRead[]) => void>();
  private triggerFns = new Set<(e: TriggerEvent) => void>();
  private problemFns = new Set<(p: ReaderProblem) => void>();
  private owner: string | null = null;
  private reading = false;
  private subs: Array<{ remove(): void }>;
  private opened = false;
  /** Strongest-first tags of the current run: used for the live count shown by the status bar. */
  private seen = new Set<string>();

  constructor(private readonly native: NativeReader, events: EventSource, private readonly now: () => number = Date.now) {
    this.subs = [
      events.addListener('rfid_read_batch', (b: Batch) => this.onBatch(b)),
      events.addListener('rfid_connection_status', (p: { connected?: boolean }) => this.patch({ connected: !!p?.connected, rfidReady: !!p?.connected })),
      events.addListener('rfid_scanning_status', (p: { scanning?: boolean; state?: string }) => {
        if (!p?.scanning) this.reading = false;
        this.patch({ readingTags: p?.scanning ? this.seen.size : undefined, overheated: p?.state === 'OVERHEATED' });
      }),
      events.addListener('hardware_gun_trigger', (p: { action?: string }) => { const e = { pressed: p?.action === 'DOWN' }; this.triggerFns.forEach((f) => f(e)); }),
      events.addListener('rfid_error', (p: { code?: string; message?: string }) => {
        const problem = { code: p?.code ?? 'READER_ERROR', message: p?.message ?? 'The scanner reported a problem.' };
        if (problem.code === 'READER_ERROR' || problem.code === 'RELEASED') this.patch({ rfidReady: false });
        this.problemFns.forEach((f) => f(problem));
      }),
    ];
  }

  status() { return this.st; }
  subscribe(fn: (s: ReaderStatus) => void) { this.statusFns.add(fn); return () => { this.statusFns.delete(fn); }; }
  onTags(fn: (r: TagRead[]) => void) { this.tagFns.add(fn); return () => { this.tagFns.delete(fn); }; }
  onTrigger(fn: (e: TriggerEvent) => void) { this.triggerFns.add(fn); return () => { this.triggerFns.delete(fn); }; }
  onProblem(fn: (p: ReaderProblem) => void) { this.problemFns.add(fn); return () => { this.problemFns.delete(fn); }; }

  private patch(p: Partial<ReaderStatus>) {
    this.st = { ...this.st, ...p };
    this.statusFns.forEach((f) => f(this.st));
  }

  private onBatch(b: Batch) {
    // Tags only count while someone owns the reader and reading was asked for: a late batch after Stop is dropped.
    if (!this.owner || !this.reading) return;
    const reads: TagRead[] = [];
    for (const r of b?.reads ?? []) {
      if (typeof r?.epc !== 'string' || !r.epc) continue;
      this.seen.add(r.epc);
      reads.push({ epc: r.epc, rssi: parseRssi(r.rssi), count: Math.max(1, Math.floor(r.count ?? 1)), at: typeof r.timestamp === 'number' ? r.timestamp : this.now() });
    }
    if (!reads.length) return;
    this.patch({ readingTags: this.seen.size });
    this.tagFns.forEach((f) => f(reads));
  }

  async reconnect() {
    try { await this.native.initializeReader(); this.opened = true; this.patch({ connected: true, rfidReady: true }); await this.refreshBattery(); }
    catch (e) { this.opened = false; this.patch({ connected: false, rfidReady: false }); throw e; }
  }

  private async refreshBattery() {
    try {
      const b = await this.native.getBatteryPercentage();
      const pct = typeof b === 'number' ? b : b?.percentage ?? b?.level;
      if (typeof pct === 'number' && Number.isFinite(pct)) this.patch({ batteryPct: Math.max(0, Math.min(100, Math.round(pct))), charging: typeof b === 'object' ? !!b.charging : false });
    } catch { /* battery is optional */ }
  }

  async claim(owner: string): Promise<boolean> {
    if (this.owner && this.owner !== owner) return false;
    try {
      if (!this.opened) await this.reconnect();
      await this.native.claimWorkflow(owner);
      this.owner = owner;
      return true;
    } catch { return false; }
  }

  async release(owner: string) {
    if (this.owner !== owner) return;
    this.owner = null; this.reading = false; this.seen.clear();
    this.patch({ readingTags: undefined });
    try { await this.native.revokeWorkflow(owner); } catch { /* already released */ }
  }

  async startInventory() {
    if (!this.owner) throw new Error('The scanner is not claimed by a screen.');
    if (this.reading) return;
    this.reading = true;
    try { await this.native.startInventory(); } catch (e) { this.reading = false; throw e; }
  }

  async scanBarcode(timeoutMs: number): Promise<string | null> {
    if (!this.owner) throw new Error('The scanner is not claimed by a screen.');
    if (!this.native.scanBarcode) return null;
    try { const v = await this.native.scanBarcode(timeoutMs); return typeof v === 'string' && v.trim() ? v.trim() : null; } catch { return null; }
  }

  async stopInventory() {
    // Stop listening first: tags in flight must not reach the screen after the person let go.
    this.reading = false;
    this.patch({ readingTags: undefined });
    try { await this.native.stopInventory(); } catch { /* not reading */ }
  }

  async setPower(dbm: number) {
    if (!Number.isFinite(dbm)) return;
    await this.native.setPowerLevel(Math.max(5, Math.min(30, Math.round(dbm))));
  }

  dispose() { this.subs.forEach((s) => s.remove()); this.subs = []; }
}
