import type { ReaderDriver, TagRead } from '../reader/types';
import type { AuditSession, BatchResult } from './audit';
import type { Lookup, ReadClass } from './types';

/**
 * Joins the reader to one audit: the trigger starts and stops reading, tags go into the session one batch at a time in order,
 * every new tag is announced once (for the sound), and the reader is given back whenever the screen goes away.
 */
export type TriggerMode = 'hold' | 'toggle';
export type ScanEvents = {
  onBatch?: (r: BatchResult) => void;
  onNewTag?: (cls: ReadClass, epc: string) => void;
  /** Nothing new for the company's idle time: the screen shows "Complete". Called once per quiet spell. */
  onIdleComplete?: () => void;
  onProblem?: (message: string) => void;
  onReading?: (reading: boolean) => void;
};

export class ScanController {
  private queue: Promise<void> = Promise.resolve();
  private offs: Array<() => void> = [];
  private reading = false;
  private owner: string | null = null;
  private idleFired = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  constructor(private readonly reader: ReaderDriver, private readonly session: AuditSession, private readonly lookup: Lookup, private readonly ev: ScanEvents = {}, private readonly o: { mode?: TriggerMode; idleSeconds?: number; now?: () => number; ownerId?: string } = {}) {}

  get isReading() { return this.reading; }
  private now() { return (this.o.now ?? Date.now)(); }

  /** Takes the reader. False when the device has no scanner or another screen holds it. */
  async attach(): Promise<boolean> {
    this.owner = this.o.ownerId ?? `audit:${this.session.id}`;
    if (!(await this.reader.claim(this.owner))) { this.owner = null; return false; }
    this.offs.push(this.reader.onTags((reads) => this.enqueue(reads)));
    this.offs.push(this.reader.onTrigger((e) => this.trigger(e.pressed)));
    this.offs.push(this.reader.onProblem((p) => { this.setReading(false); this.ev.onProblem?.(p.message); }));
    const idle = this.o.idleSeconds ?? 0;
    if (idle > 0) this.timer = setInterval(() => this.checkIdle(idle), 1000);
    return true;
  }

  /** Gives the reader back: stops reading, forgets tags still in flight, and waits for the batch being saved. */
  async detach(): Promise<void> {
    if (this.timer) { clearInterval(this.timer); this.timer = null; }
    this.offs.splice(0).forEach((f) => f());
    await this.stop();
    await this.queue;
    if (this.owner) await this.reader.release(this.owner);
    this.owner = null;
  }

  async start(): Promise<void> {
    if (this.reading || !this.owner) return;
    // The first pull of the trigger on a fresh audit is the same as pressing Start.
    if (this.session.isFresh) await this.session.resumeScanning(this.now());
    if (this.session.status !== 'scanning') return;
    this.idleFired = false;
    this.setReading(true);
    try { await this.reader.startInventory(); } catch (e) { this.setReading(false); this.ev.onProblem?.(e instanceof Error ? e.message : 'The scanner would not start.'); }
  }

  async stop(): Promise<void> {
    if (!this.reading) return;
    this.setReading(false);
    await this.reader.stopInventory();
  }

  private trigger(pressed: boolean) {
    const mode = this.o.mode ?? 'hold';
    if (mode === 'hold') void (pressed ? this.start() : this.stop());
    else if (pressed) void (this.reading ? this.stop() : this.start());
  }

  private setReading(v: boolean) { if (this.reading !== v) { this.reading = v; this.ev.onReading?.(v); } }

  private enqueue(reads: TagRead[]) {
    if (!this.reading) return; // a batch that arrives after the person let go is not part of the audit
    this.queue = this.queue.then(async () => {
      try {
        const r = await this.session.ingest(reads.map((x) => ({ epc: x.epc, rssi: x.rssi, count: x.count, at: x.at })), this.lookup, this.now());
        for (const f of r.fresh) if (f.cls !== 'location_tag') this.ev.onNewTag?.(f.cls, f.epc);
        this.ev.onBatch?.(r);
      } catch (e) {
        // A save that failed must not look like a read that worked.
        await this.stop().catch(() => {});
        this.ev.onProblem?.('Could not save the last tags. Reading stopped; tap Start to continue.');
      }
    });
  }

  private checkIdle(limit: number) {
    if (!this.reading || this.idleFired) return;
    if (this.session.isIdleComplete(this.now(), limit)) { this.idleFired = true; void this.stop(); this.ev.onIdleComplete?.(); }
  }
}
