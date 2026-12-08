import { describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { ChainwayReader, type EventSource, type NativeReader } from '../src/reader/ChainwayReader';
import { matchImagerCode } from '../src/reader/imagerMatch';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';

function openTestDb(): Db {
  const raw = new DatabaseSync(':memory:');
  const make = (): Db => ({
    run: async (sql, params = []) => { raw.prepare(sql).run(...(params as SqlValue[])); },
    all: async <T,>(sql: string, params: SqlValue[] = []) => raw.prepare(sql).all(...params) as T[],
    transaction: async (fn) => { raw.exec('BEGIN'); try { const out = await fn(make()); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; } },
  });
  for (const m of MIGRATIONS) for (const s of m) raw.exec(s);
  return make();
}

function makeHarness() {
  const listeners = new Map<string, Set<(p: any) => void>>();
  const events: EventSource = {
    addListener(event, fn) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event)!.add(fn);
      return { remove: () => listeners.get(event)?.delete(fn) };
    },
  };
  const emit = (event: string, payload: any) => {
    listeners.get(event)?.forEach((fn) => fn(payload));
  };

  let power = 20;
  let mode: 'RFID' | 'BARCODE_QR' = 'RFID';
  const calls: string[] = [];

  const native: NativeReader = {
    initializeReader: vi.fn(async () => { calls.push('init'); }),
    startInventory: vi.fn(async () => { calls.push('startInventory'); }),
    stopInventory: vi.fn(async () => { calls.push('stopInventory'); }),
    setPowerLevel: vi.fn(async (p: number) => { power = p; calls.push(`power:${p}`); }),
    getBatteryPercentage: vi.fn(async () => ({ percentage: 85, charging: false })),
    claimWorkflow: vi.fn(async (o: string) => { calls.push(`claim:${o}`); }),
    revokeWorkflow: vi.fn(async (o: string) => { calls.push(`revoke:${o}`); }),
    setReaderMode: vi.fn(async (m: 'RFID' | 'BARCODE_QR') => { mode = m; calls.push(`mode:${m}`); }),
    requestScanAction: vi.fn(async () => { calls.push('requestScanAction'); }),
  };

  const reader = new ChainwayReader(native, events, () => 1_700_000_000_000);
  return { reader, native, emit, calls, getPower: () => power, getMode: () => mode };
}

describe('Scan v2 Reader & Imager Extensions (§6)', () => {
  it('marks weak reads below weak_read_dbm and keeps strong reads non-weak', async () => {
    const { reader, emit } = makeHarness();
    await reader.claim('SV-03');
    reader.setWeakReadDbm(-65);
    await reader.startInventory();

    const received: Array<{ epc: string; weak?: boolean; source?: string }> = [];
    reader.onTags((batch) => received.push(...batch));

    emit('rfid_read_batch', {
      reads: [
        { epc: 'E2800001', rssi: '-52', count: 1 },
        { epc: 'E2800002', rssi: '-71', count: 1 },
        { epc: 'E2800003', rssi: '-65', count: 1 },
      ],
    });

    expect(received).toHaveLength(3);
    expect(received[0]).toMatchObject({ epc: 'E2800001', weak: false, source: 'rfid' });
    expect(received[1]).toMatchObject({ epc: 'E2800002', weak: true, source: 'rfid' });
    expect(received[2]).toMatchObject({ epc: 'E2800003', weak: false, source: 'rfid' });
    reader.dispose();
  });

  it('readNearest returns clear=true when #1 beats #2 by >= marginDb and restores power', async () => {
    const { reader, emit, getPower } = makeHarness();
    await reader.claim('SV-06');
    await reader.setPower(26);

    const p = reader.readNearest({ powerDbm: 12, windowMs: 100, marginDb: 6 });
    setTimeout(() => {
      emit('rfid_read_batch', {
        reads: [
          { epc: 'E280AAAA', rssi: '-42', count: 2 },
          { epc: 'E280BBBB', rssi: '-55', count: 1 },
        ],
      });
    }, 20);

    const res = await p;
    expect(res.clear).toBe(true);
    expect(res.best?.epc).toBe('E280AAAA');
    expect(res.candidates).toHaveLength(2);
    expect(getPower()).toBe(26);
    reader.dispose();
  });

  it('readNearest returns clear=false when two tags are within marginDb', async () => {
    const { reader, emit } = makeHarness();
    await reader.claim('SV-05');

    const p = reader.readNearest({ powerDbm: 12, windowMs: 100, marginDb: 6 });
    setTimeout(() => {
      emit('rfid_read_batch', {
        reads: [
          { epc: 'E280CCCC', rssi: '-48', count: 1 },
          { epc: 'E280DDDD', rssi: '-51', count: 1 },
        ],
      });
    }, 20);

    const res = await p;
    expect(res.clear).toBe(false);
    expect(res.best?.epc).toBe('E280CCCC');
    expect(res.candidates).toHaveLength(2);
    reader.dispose();
  });

  it('scanImager switches to BARCODE_QR, returns value + symbology, and restores RFID', async () => {
    const { reader, emit, getMode } = makeHarness();
    await reader.claim('SV-02');

    const p = reader.scanImager(1500);
    setTimeout(() => {
      emit('barcode_read', { data: 'LOC:FLOOR-2-RM-204', symbology: 'QR' });
    }, 20);

    const res = await p;
    expect(res).toEqual({ value: 'LOC:FLOOR-2-RM-204', symbology: 'QR' });
    expect(getMode()).toBe('RFID');
    reader.dispose();
  });

  it('locate streams only the target EPC and stops inventory on unsubscribe', async () => {
    const { reader, emit, native } = makeHarness();
    await reader.claim('SV-04');

    const hits: number[] = [];
    const stop = reader.locate('e280target', (e) => hits.push(e.rssi));
    await Promise.resolve();
    emit('rfid_read_batch', {
      reads: [
        { epc: 'E280OTHER', rssi: '-40', count: 1 },
        { epc: 'E280TARGET', rssi: '-54', count: 1 },
      ],
    });
    expect(hits).toEqual([-54]);
    stop();
    expect(native.stopInventory).toHaveBeenCalled();
    reader.dispose();
  });

  it('pauseForSheet saves power & mode, switches to rfid-nearest, and resumeFromSheet restores them', async () => {
    const { reader, getPower } = makeHarness();
    await reader.claim('SV-03');
    await reader.setPower(28);
    await reader.setTriggerMode('rfid-continuous');
    await reader.startInventory();

    const snap = await reader.pauseForSheet();
    expect(snap).toEqual({ wasReading: true, powerDbm: 28, triggerMode: 'rfid-continuous' });
    expect(reader.getTriggerMode()).toBe('rfid-nearest');

    await reader.setPower(12);
    await reader.resumeFromSheet(snap);
    expect(getPower()).toBe(28);
    expect(reader.getTriggerMode()).toBe('rfid-continuous');
    reader.dispose();
  });

  it('matchImagerCode resolves in exact §6 5-step priority order (tag label -> print -> epc -> asset -> location)', async () => {
    const db = openTestDb();
    await db.run(
      `INSERT INTO locations (id, parent_id, path, name, data) VALUES (?, NULL, ?, ?, ?)`,
      ['loc-1', 'b1.f1', 'Room 101', JSON.stringify({ id: 'loc-1', branch_id: 'branch-1', code: 'RM-101', location_tag_qr: 'QR-RM-101' })],
    );
    await db.run(
      `INSERT INTO locations (id, parent_id, path, name, data) VALUES (?, NULL, ?, ?, ?)`,
      ['loc-other', 'b2.f1', 'Other Branch Room', JSON.stringify({ id: 'loc-other', branch_id: 'branch-2', code: 'RM-999', location_tag_qr: 'QR-OTHER-BRANCH' })],
    );
    await db.run(
      `INSERT INTO assets (id, asset_code, name, location_id, status, tag_state, current_epc, barcode_value, data)
       VALUES (?, ?, ?, ?, 'active', 'tagged', ?, ?, ?)`,
      ['a-1', 'AST-000123', 'Dell Monitor', 'loc-1', 'E28011112222333344445555', 'BC-ASSET-123', JSON.stringify({ qr_value: 'QR-ASSET-123' })],
    );
    await db.run(
      `INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES (?, ?, ?, 'active', ?)`,
      ['t-1', 'a-1', 'E28011112222333344445555', JSON.stringify({ label_qr: 'TAG-QR-01', label_barcode: 'TAG-BC-01' })],
    );
    await db.run(
      `INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES (?, ?, ?, 'replaced', ?)`,
      ['t-old', 'a-1', 'E28099998888777766665555', JSON.stringify({ label_qr: 'OLD-TAG-QR', replace_reason: 'damaged' })],
    );

    expect(await matchImagerCode(db, 'TAG-QR-01', 'branch-1')).toMatchObject({ kind: 'tag_label', assetId: 'a-1' });
    expect(await matchImagerCode(db, 'OLD-TAG-QR', 'branch-1')).toMatchObject({ kind: 'old_tag', assetId: 'a-1', replaceReason: 'damaged' });
    expect(await matchImagerCode(db, 'E28011112222333344445555', 'branch-1')).toMatchObject({ kind: 'tag_epc', assetId: 'a-1' });
    expect(await matchImagerCode(db, 'QR-ASSET-123', 'branch-1')).toMatchObject({ kind: 'asset_label', assetId: 'a-1' });
    expect(await matchImagerCode(db, 'QR-RM-101', 'branch-1')).toMatchObject({ kind: 'location_qr', locationId: 'loc-1', wrongBranch: false });
    expect(await matchImagerCode(db, 'QR-OTHER-BRANCH', 'branch-1')).toMatchObject({ kind: 'location_qr', locationId: 'loc-other', wrongBranch: true });
    expect(await matchImagerCode(db, 'E280ABCDEF0123456789ABCD', 'branch-1')).toMatchObject({ kind: 'unassigned_epc' });
    expect(await matchImagerCode(db, 'RANDOM-TEXT', 'branch-1')).toMatchObject({ kind: 'none' });
    // Public-link URLs printed on PDF labels (/q/:company/:kind/:code) and LOC: prefix
    expect(await matchImagerCode(db, 'https://ams.coreninesolutions.com/q/ACME-UAE/AST/AST-000123', 'branch-1')).toMatchObject({ kind: 'asset_label', assetId: 'a-1', assetCode: 'AST-000123' });
    expect(await matchImagerCode(db, 'https://ams.coreninesolutions.com/q/ACME-UAE/LOC/RM-101', 'branch-1')).toMatchObject({ kind: 'location_qr', locationId: 'loc-1', wrongBranch: false });
    expect(await matchImagerCode(db, 'LOC:RM-101', 'branch-1')).toMatchObject({ kind: 'location_qr', locationId: 'loc-1', wrongBranch: false });
  });
});
