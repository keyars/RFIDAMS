import type { Db, SqlValue } from '../data/db/types';
import { cleanEpc } from './epc';
import { ALLOWED_ACTIONS, type AuditAction, type Counts, type Decision, type ItemRow, type Lookup, type RawRead, type ReadClass, type ResultKind, type SessionStatus } from './types';

/**
 * One audit, kept on the phone as it happens (MOBILE_APP.md section 9).
 * Every batch of reads is saved in one transaction before anything else, so a crash, a flat battery or a lock never loses a tag.
 * The lists and numbers are held in memory for speed and can always be rebuilt from the saved rows (`resume`).
 */
type Rec = { epc: string; cls: ReadClass; assetId: string | null; home: string | null; first: number; last: number; rssi: number | null; reads: number; barcode?: string | null };
type Expected = { assetId: string; epc: string | null; home: string | null };
export type StartOptions = { id: string; locationId: string; locationPath: string; locationName: string; taskId?: string | null; power?: number | null; readMode?: string | null; chosenBy?: string; branchId?: string | null; partial?: boolean; now: number };
export type BatchResult = { fresh: Array<{ epc: string; cls: ReadClass }>; repeats: number; rejected: number; counts: Counts; /** Decisions thrown away because the item turned out to be something else (for example a missing asset that was then read). */ dropped: number };

const DEAD_STATUS = ['disposed', 'reverted', 'in_transit'];
export const isUnder = (path: string | null, ancestor: string) => !!path && (path === ancestor || path.startsWith(`${ancestor}.`));

export class AuditSession {
  private recs = new Map<string, Rec>();
  private expected = new Map<string, Expected>();
  private seenAssets = new Set<string>();
  private decisions = new Map<string, Decision>();
  status: SessionStatus = 'scanning';
  note = '';
  placeConfirmed = false;
  private activeMs = 0;
  private resumedAt: number | null = null;
  private lastNewAt: number | null = null;
  private finishedAt: number | null = null;
  private totalReads = 0;

  private constructor(readonly db: Db, readonly id: string, readonly locationId: string, readonly locationPath: string, readonly locationName: string, readonly taskId: string | null, readonly partial: boolean, private startedAt: number) {}

  /** Starts a session: freezes the list of assets expected in this place, so a later download cannot change the count. */
  static async start(db: Db, o: StartOptions): Promise<AuditSession> {
    const marks = DEAD_STATUS.map(() => '?').join(',');
    await db.transaction(async (tx) => {
      await tx.run(
        'INSERT INTO scan_sessions (id, purpose, location_id, location_path, location_name, task_id, status, started_at, resumed_at, power, read_mode, chosen_by, partial, branch_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)',
        [o.id, 'audit', o.locationId, o.locationPath, o.locationName, o.taskId ?? null, 'scanning', o.now, o.now, o.power ?? null, o.readMode ?? null, o.chosenBy ?? 'list', o.partial ? 1 : 0, o.branchId ?? null],
      );
      await tx.run(
        `INSERT INTO scan_expected (session_id, asset_id, epc, home_location_id)
         SELECT ?, id, current_epc, location_id FROM assets WHERE (location_path = ? OR location_path LIKE ? ESCAPE '\\') AND status NOT IN (${marks})`,
        [o.id, o.locationPath, `${o.locationPath.replace(/[\\%_]/g, (c) => `\\${c}`)}.%`, ...DEAD_STATUS] as SqlValue[],
      );
      await tx.run('UPDATE scan_sessions SET expected_count = (SELECT count(*) FROM scan_expected WHERE session_id = ?) WHERE id = ?', [o.id, o.id]);
    });
    const s = await AuditSession.resume(db, o.id);
    return s!;
  }

  /** Rebuilds a session from what was saved. The numbers are the same as before the app closed. */
  static async resume(db: Db, id: string): Promise<AuditSession | null> {
    const h = (await db.all<Record<string, any>>('SELECT * FROM scan_sessions WHERE id = ?', [id]))[0];
    if (!h) return null;
    const s = new AuditSession(db, id, h.location_id, h.location_path, h.location_name, h.task_id, !!h.partial, h.started_at);
    s.status = h.status; s.note = h.note ?? ''; s.placeConfirmed = !!h.place_confirmed; s.activeMs = h.active_ms ?? 0; s.resumedAt = h.resumed_at; s.lastNewAt = h.last_new_at; s.finishedAt = h.finished_at;
    for (const e of await db.all<{ asset_id: string; epc: string | null; home_location_id: string | null }>('SELECT asset_id, epc, home_location_id FROM scan_expected WHERE session_id = ?', [id])) s.expected.set(e.asset_id, { assetId: e.asset_id, epc: e.epc, home: e.home_location_id });
    for (const r of await db.all<{ epc: string; class: ReadClass; asset_id: string | null; home_location_id: string | null; first_seen: number; last_seen: number; rssi: number | null; reads: number; barcode?: string | null }>('SELECT * FROM scan_reads WHERE session_id = ?', [id])) {
      s.recs.set(r.epc, { epc: r.epc, cls: r.class, assetId: r.asset_id, home: r.home_location_id, first: r.first_seen, last: r.last_seen, rssi: r.rssi, reads: r.reads, barcode: r.barcode ?? null });
      s.totalReads += r.reads;
      if (r.asset_id) s.seenAssets.add(r.asset_id);
    }
    for (const d of await db.all<{ item_key: string; result: any; action: AuditAction; linked_asset_id: string | null; location_id: string | null; new_asset: string | null; note: string | null }>('SELECT * FROM scan_decisions WHERE session_id = ?', [id])) {
      s.decisions.set(d.item_key, { key: d.item_key, result: d.result, action: d.action, linkedAssetId: d.linked_asset_id, locationId: d.location_id, newAsset: d.new_asset ? JSON.parse(d.new_asset) : null, note: d.note });
    }
    return s;
  }

  /** Opens a session that was left running (the app closed or crashed): reading time stops at the last tag, not at the crash. */
  static async recover(db: Db, id: string): Promise<AuditSession | null> {
    const s = await AuditSession.resume(db, id);
    if (s && s.status === 'scanning') {
      let last = s.resumedAt ?? s.startedAt;
      for (const r of s.recs.values()) if (r.last > last) last = r.last;
      await s.pause(last);
    }
    return s;
  }

  /** True before anything was read and before Start was pressed. */
  get isFresh(): boolean { return this.status === 'paused' && this.activeMs === 0 && this.recs.size === 0; }

  /** The newest session that was never finished, so the app can offer to continue it after a crash. */
  static async openOne(db: Db): Promise<string | null> {
    return (await db.all<{ id: string }>("SELECT id FROM scan_sessions WHERE status IN ('scanning', 'paused') ORDER BY started_at DESC LIMIT 1"))[0]?.id ?? null;
  }

  // ---- Reading -------------------------------------------------------------------------------------------------
  /** Takes one batch from the reader. A tag already seen only adds to its read count; a new one is recognised and saved. */
  async ingest(batch: RawRead[], lookup: Lookup, now: number, opts: { force?: boolean; barcode?: string } = {}): Promise<BatchResult> {
    if (this.status !== 'scanning' && !opts.force) return { fresh: [], repeats: 0, rejected: 0, counts: this.counts(), dropped: 0 };
    let rejected = 0;
    const merged = new Map<string, { rssi: number | null; n: number; at: number }>();
    for (const r of batch) {
      const epc = cleanEpc(r.epc);
      if (!epc) { rejected++; continue; }
      const n = Math.max(1, Math.floor(r.count ?? 1));
      const rssi = typeof r.rssi === 'number' && Number.isFinite(r.rssi) ? Math.round(r.rssi) : null;
      const cur = merged.get(epc);
      if (cur) { cur.n += n; if (rssi !== null && (cur.rssi === null || rssi > cur.rssi)) cur.rssi = rssi; } else merged.set(epc, { rssi, n, at: r.at ?? now });
    }
    const newEpcs = [...merged.keys()].filter((e) => !this.recs.has(e));
    const info = newEpcs.length ? await lookup.tags(newEpcs) : new Map();
    const touched: Rec[] = [];
    const fresh: BatchResult['fresh'] = [];
    let repeats = 0;
    let placeConfirmed = false;
    for (const [epc, m] of merged) {
      const old = this.recs.get(epc);
      if (old) {
        old.reads += m.n; old.last = m.at; if (m.rssi !== null && (old.rssi === null || m.rssi > old.rssi)) old.rssi = m.rssi;
        touched.push(old); repeats++; this.totalReads += m.n;
        continue;
      }
      const rec: Rec = { epc, cls: 'unknown', assetId: null, home: null, first: m.at, last: m.at, rssi: m.rssi, reads: m.n, barcode: opts.barcode ?? null };
      const loc = lookup.locationTag(epc);
      const t = info.get(epc);
      if (loc) { rec.cls = 'location_tag'; rec.home = loc; if (loc === this.locationId) placeConfirmed = true; }
      else if (t) { rec.assetId = t.assetId; rec.home = t.homeLocationId; rec.cls = t.lost ? 'found_from_lost' : isUnder(t.homePath, this.locationPath) ? 'found' : 'misplaced'; }
      this.recs.set(epc, rec);
      if (rec.assetId) this.seenAssets.add(rec.assetId);
      touched.push(rec); fresh.push({ epc, cls: rec.cls }); this.totalReads += m.n;
    }
    if (fresh.some((f) => f.cls !== 'location_tag')) this.lastNewAt = now;
    if (placeConfirmed) this.placeConfirmed = true;
    await this.db.transaction(async (tx) => {
      for (const r of touched) {
        await tx.run('INSERT OR REPLACE INTO scan_reads (session_id, epc, class, asset_id, home_location_id, first_seen, last_seen, rssi, reads, barcode) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)', [this.id, r.epc, r.cls, r.assetId, r.home, r.first, r.last, r.rssi, r.reads, r.barcode ?? null]);
      }
      await tx.run('UPDATE scan_sessions SET last_new_at = ?, place_confirmed = ? WHERE id = ?', [this.lastNewAt, this.placeConfirmed ? 1 : 0, this.id]);
    });
    const dropped = await this.dropStale();
    return { fresh, repeats, rejected, counts: this.counts(), dropped };
  }

  /** A decision that no longer fits its item (the asset was read after all, or became something else) is removed. */
  private async dropStale(): Promise<number> {
    const stale: string[] = [];
    for (const d of this.decisions.values()) if (this.kindOf(d.key) !== d.result) stale.push(d.key);
    for (const k of stale) { this.decisions.delete(k); await this.db.run('DELETE FROM scan_decisions WHERE session_id = ? AND item_key = ?', [this.id, k]); }
    return stale.length;
  }

  // ---- Numbers -------------------------------------------------------------------------------------------------
  counts(): Counts {
    let found = 0, ffl = 0, mis = 0, unk = 0, tags = 0;
    for (const r of this.recs.values()) {
      tags++;
      if (r.cls === 'found') found++; else if (r.cls === 'found_from_lost') ffl++; else if (r.cls === 'misplaced') mis++; else if (r.cls === 'unknown') unk++;
    }
    let readExpected = 0;
    for (const id of this.seenAssets) if (this.expected.has(id)) readExpected++;
    const missing = this.expected.size - readExpected;
    const exp = this.expected.size;
    const pct = exp > 0 ? Math.min(100, Math.round((10000 * (found + ffl)) / exp) / 100) : 0;
    let pending = 0;
    for (const k of this.itemKeys()) if (!this.decisions.has(k)) pending++;
    return { expected: exp, found, missing, misplaced: mis, unknown: unk, foundFromLost: ffl, tagsRead: tags, totalReads: this.totalReads, pct, pending };
  }

  /** The items that need a decision (everything except found), by key. */
  private itemKeys(): string[] {
    const out: string[] = [];
    for (const r of this.recs.values()) {
      if (r.cls === 'unknown') out.push(r.epc);
      else if ((r.cls === 'misplaced' || r.cls === 'found_from_lost') && r.assetId) out.push(r.assetId);
    }
    for (const e of this.expected.values()) if (!this.seenAssets.has(e.assetId)) out.push(e.assetId);
    return out;
  }

  /** One tab's list, newest first. Missing lists the expected assets not read yet (the assets' own codes come from the caller). */
  list(kind: ResultKind): ItemRow[] {
    const out: ItemRow[] = [];
    if (kind === 'missing') {
      for (const e of this.expected.values()) {
        if (this.seenAssets.has(e.assetId)) continue;
        out.push({ key: e.assetId, kind, epc: e.epc, assetId: e.assetId, homeLocationId: e.home, rssi: null, reads: 0, at: this.startedAt, decided: this.decisions.get(e.assetId)?.action ?? null });
      }
      return out;
    }
    const cls = kind as ReadClass;
    for (const r of this.recs.values()) {
      if (r.cls !== cls) continue;
      const key = kind === 'unknown' ? r.epc : r.assetId ?? r.epc;
      out.push({ key, kind, epc: r.epc, assetId: r.assetId, homeLocationId: r.home, rssi: r.rssi, reads: r.reads, at: r.first, decided: this.decisions.get(key)?.action ?? null });
    }
    return out.sort((a, b) => b.at - a.at);
  }

  elapsedMs(now: number): number { return this.activeMs + (this.status === 'scanning' && this.resumedAt !== null ? Math.max(0, now - this.resumedAt) : 0); }
  /** Seconds since the last tag that was new, for "complete" detection. Null before the first tag. */
  idleSeconds(now: number): number | null { return this.lastNewAt === null ? null : Math.max(0, (now - this.lastNewAt) / 1000); }
  /** True once nothing new has been read for the company's idle time, after at least one tag. */
  isIdleComplete(now: number, idleLimit: number): boolean { const i = this.idleSeconds(now); return this.status === 'scanning' && i !== null && idleLimit > 0 && i >= idleLimit; }
  get finished(): number | null { return this.finishedAt; }

  // ---- Pause, resume, finish -----------------------------------------------------------------------------------
  async pause(now: number): Promise<void> {
    if (this.status !== 'scanning') return;
    this.activeMs = this.elapsedMs(now); this.resumedAt = null; this.status = 'paused';
    await this.saveHeader();
  }
  async resumeScanning(now: number): Promise<void> {
    if (this.status !== 'paused') return;
    this.resumedAt = now; this.status = 'scanning';
    await this.saveHeader();
  }
  /** Stops reading and puts the audit on hold for the report. What was not read is now Missing. */
  async finish(now: number): Promise<Counts> {
    if (this.status !== 'scanning' && this.status !== 'paused') return this.counts();
    this.activeMs = this.elapsedMs(now); this.resumedAt = null; this.finishedAt = now; this.status = 'on_hold';
    await this.saveHeader();
    return this.counts();
  }
  /** Goes back to scanning from the report (the person pressed "Keep scanning"). */
  async reopen(now: number): Promise<void> {
    if (this.status !== 'on_hold') return;
    this.resumedAt = now; this.finishedAt = null; this.status = 'paused';
    await this.saveHeader();
  }
  async abandon(): Promise<void> { this.status = 'abandoned'; await this.saveHeader(); }

  async setNote(note: string): Promise<void> { this.note = note.slice(0, 1000); await this.db.run('UPDATE scan_sessions SET note = ? WHERE id = ?', [this.note, this.id]); }

  private saveHeader() {
    return this.db.run('UPDATE scan_sessions SET status = ?, active_ms = ?, resumed_at = ?, finished_at = ?, note = ? WHERE id = ?', [this.status, this.activeMs, this.resumedAt, this.finishedAt, this.note, this.id]);
  }

  // ---- Decisions -----------------------------------------------------------------------------------------------
  decisionFor(key: string): Decision | undefined { return this.decisions.get(key); }
  allDecisions(): Decision[] { return [...this.decisions.values()]; }

  /** Saves one decision. Returns an error text when the action does not fit the item. */
  async decide(key: string, action: AuditAction, extra: { linkedAssetId?: string | null; locationId?: string | null; newAsset?: Decision['newAsset']; note?: string | null } = {}, now = Date.now()): Promise<string | null> {
    const kind = this.kindOf(key);
    if (!kind || kind === 'found') return 'That item does not need a decision.';
    if (!ALLOWED_ACTIONS[kind].includes(action)) return 'That action does not fit this item.';
    if (action === 'linked_existing_asset' && !extra.linkedAssetId) return 'Choose the asset this tag belongs to.';
    if (action === 'created_new_asset' && !(extra.newAsset?.name.trim() && extra.newAsset.categoryId && extra.newAsset.locationId)) return 'Give the new asset a name and category.';
    if (action === 'department_changed' && !extra.locationId) return 'Choose the new department.';
    const d: Decision = { key, result: kind, action, linkedAssetId: extra.linkedAssetId ?? null, locationId: extra.locationId ?? null, newAsset: extra.newAsset ?? null, note: extra.note?.trim().slice(0, 500) || null };
    this.decisions.set(key, d);
    await this.db.run('INSERT OR REPLACE INTO scan_decisions (session_id, item_key, result, action, linked_asset_id, location_id, new_asset, decided_at, note) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)', [this.id, key, kind, action, d.linkedAssetId ?? null, d.locationId ?? null, d.newAsset ? JSON.stringify(d.newAsset) : null, now, d.note ?? null]);
    return null;
  }
  /** Takes a decision back (allowed until the report is confirmed). */
  async undo(key: string): Promise<void> {
    if (!this.decisions.delete(key)) return;
    await this.db.run('DELETE FROM scan_decisions WHERE session_id = ? AND item_key = ?', [this.id, key]);
  }
  /** One action for every undecided item of a kind (Confirm all missing, Ignore all). */
  async decideAll(kind: Exclude<ResultKind, 'found'>, action: AuditAction, extra: { locationId?: string | null; note?: string | null } = {}): Promise<number> {
    if (!ALLOWED_ACTIONS[kind].includes(action) || action === 'linked_existing_asset' || action === 'created_new_asset') return 0;
    let n = 0;
    for (const it of this.list(kind)) if (!it.decided) { if (!(await this.decide(it.key, action, extra))) n++; }
    return n;
  }

  /** What kind of decision item this key is right now, or null if it is not one. */
  kindOf(key: string): ResultKind | null {
    const r = this.recs.get(key);
    if (r?.cls === 'unknown') return 'unknown';
    for (const x of this.recs.values()) if (x.assetId === key && (x.cls === 'misplaced' || x.cls === 'found_from_lost')) return x.cls;
    if (this.expected.has(key) && !this.seenAssets.has(key)) return 'missing';
    return null;
  }

  /** The finished audit as the server expects it: the reads, then the decisions. */
  report() {
    return { id: this.id, locationId: this.locationId, taskId: this.taskId, startedAt: this.startedAt, finishedAt: this.finishedAt, durationMs: this.activeMs, note: this.note, counts: this.counts(), placeConfirmed: this.placeConfirmed };
  }
  /** The decision on one item, if any (A-03 shows and edits its note). */
  decisionOf(key: string): Decision | null { return this.decisions.get(key) ?? null; }

  reads(): Array<{ epc: string; rssi: number | null; count: number; at: number; barcode?: string | null }> {
    return [...this.recs.values()].map((r) => ({ epc: r.epc, rssi: r.rssi, count: r.reads, at: r.first, barcode: r.barcode ?? null }));
  }

  /**
   * A-03: the asset is here but its tag did not answer, so the person read its barcode or QR. Counted as a read of the asset's
   * own tag (that is what the server classifies), with the code kept as proof. Works while scanning, paused or on hold.
   */
  async markFoundByCode(assetId: string, code: string, lookup: Lookup, now = Date.now()): Promise<'ok' | 'no-tag' | 'not-expected' | 'already' | 'closed'> {
    if (!['scanning', 'paused', 'on_hold'].includes(this.status)) return 'closed';
    const e = this.expected.get(assetId);
    if (!e) return 'not-expected';
    if (!e.epc) return 'no-tag';
    if (this.seenAssets.has(assetId)) return 'already';
    await this.ingest([{ epc: e.epc, rssi: null, count: 1, at: now }], lookup, now, { force: true, barcode: code.trim().slice(0, 120) });
    return 'ok';
  }
  /** True when submitting is allowed: finished, nothing pending. */
  canSubmit(confirmed: boolean): boolean { return this.status === 'on_hold' && confirmed && this.counts().pending === 0; }
}
