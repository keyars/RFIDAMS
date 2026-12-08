import { describe, expect, it, vi } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import { ChainwayReader, parseRssi, type EventSource, type NativeReader } from '../src/reader/ChainwayReader';
import { AuditSession } from '../src/scan/audit';
import { ScanController } from '../src/scan/controller';
import { sqlLookup } from '../src/scan/lookup';

/** A stand-in for the Chainway native module: tests push events into it the way the device would. */
function fake() {
  const handlers = new Map<string, Set<(p: any) => void>>();
  const calls: string[] = [];
  const native: NativeReader = {
    initializeReader: async () => { calls.push('init'); },
    startInventory: async () => { calls.push('start'); },
    stopInventory: async () => { calls.push('stop'); },
    setPowerLevel: async (n) => { calls.push(`power ${n}`); },
    getBatteryPercentage: async () => ({ percentage: 87, charging: false }),
    claimWorkflow: async (o) => { calls.push(`claim ${o}`); },
    revokeWorkflow: async (o) => { calls.push(`revoke ${o}`); },
  };
  const events: EventSource = { addListener: (e, fn) => { if (!handlers.has(e)) handlers.set(e, new Set()); handlers.get(e)!.add(fn); return { remove: () => handlers.get(e)!.delete(fn) }; } };
  const emit = (e: string, p: unknown) => handlers.get(e)?.forEach((f) => f(p));
  return { native, events, emit, calls, listeners: () => [...handlers.values()].reduce((n, s) => n + s.size, 0) };
}
const batch = (...epcs: string[]) => ({ reads: epcs.map((epc) => ({ epc, rssi: '-52.5', count: 2, timestamp: 5 })) });
const tick = () => new Promise((r) => setTimeout(r, 0));

describe('Chainway driver', () => {
  it('reads signal strength from the reader\'s text, and calls it unknown when it is not a number', () => {
    expect(parseRssi('-52.3')).toBe(-52.3);
    expect(parseRssi(' -40 ')).toBe(-40);
    expect(parseRssi('')).toBeNull();
    expect(parseRssi(undefined)).toBeNull();
    expect(parseRssi('weak')).toBeNull();
  });

  it('only passes tags to the screen while it owns the reader and is reading', async () => {
    const f = fake(); const r = new ChainwayReader(f.native, f.events);
    const got: string[][] = [];
    r.onTags((x) => got.push(x.map((t) => t.epc)));
    f.emit('rfid_read_batch', batch('E2000001'));
    expect(got).toHaveLength(0); // nobody claimed it
    expect(await r.claim('a')).toBe(true);
    f.emit('rfid_read_batch', batch('E2000001'));
    expect(got).toHaveLength(0); // not started
    await r.startInventory();
    f.emit('rfid_read_batch', batch('E2000001', 'E2000002'));
    expect(got).toEqual([['E2000001', 'E2000002']]);
    await r.stopInventory();
    f.emit('rfid_read_batch', batch('E2000003')); // arrives late
    expect(got).toHaveLength(1);
  });

  it('hands off seamlessly to a new foreground owner and revokes the previous owner', async () => {
    const f = fake(); const r = new ChainwayReader(f.native, f.events);
    expect(await r.claim('a')).toBe(true);
    expect(await r.claim('b')).toBe(true);
    expect(f.calls).toContain('revoke a');
    await r.release('a'); // no longer the owner: nothing happens
    await r.release('b');
    expect(f.calls).toContain('revoke b');
    expect(await r.claim('b')).toBe(true);
    await expect(r.startInventory().then(() => r.release('b'))).resolves.toBeUndefined();
  });

  it('will not start without an owner, and reports a failed start', async () => {
    const f = fake(); const r = new ChainwayReader({ ...f.native, startInventory: async () => { throw new Error('busy'); } }, f.events);
    await expect(r.startInventory()).rejects.toThrow(/not claimed/);
    await r.claim('a');
    await expect(r.startInventory()).rejects.toThrow('busy');
    f.emit('rfid_read_batch', batch('E2000001')); // not reading: dropped
  });

  it('reports a failed open as not connected, and the battery when it connects', async () => {
    const f = fake(); const r = new ChainwayReader({ ...f.native, initializeReader: async () => { throw new Error('UART'); } }, f.events);
    expect(await r.claim('a')).toBe(false);
    expect(r.status()).toMatchObject({ connected: false, rfidReady: false });
    const g = fake(); const r2 = new ChainwayReader(g.native, g.events);
    await r2.reconnect();
    expect(r2.status()).toMatchObject({ connected: true, rfidReady: true, batteryPct: 87 });
  });

  it('tells screens about the trigger, problems and overheating, and clamps power to what the reader allows', async () => {
    const f = fake(); const r = new ChainwayReader(f.native, f.events);
    const trig: boolean[] = []; const probs: string[] = [];
    r.onTrigger((e) => trig.push(e.pressed)); r.onProblem((p) => probs.push(p.message));
    f.emit('hardware_gun_trigger', { action: 'DOWN', keyCode: 293 }); f.emit('hardware_gun_trigger', { action: 'UP' });
    expect(trig).toEqual([true, false]);
    f.emit('rfid_error', { code: 'READER_ERROR', message: 'UART lost' });
    expect(probs).toEqual(['UART lost']);
    f.emit('rfid_scanning_status', { scanning: false, state: 'OVERHEATED' });
    expect(r.status().overheated).toBe(true);
    await r.setPower(99); await r.setPower(1); await r.setPower(NaN);
    expect(f.calls.filter((c) => c.startsWith('power'))).toEqual(['power 30', 'power 5']);
  });

  it('stops listening when disposed', () => {
    const f = fake(); const r = new ChainwayReader(f.native, f.events);
    expect(f.listeners()).toBe(7);
    r.dispose();
    expect(f.listeners()).toBe(0);
  });
});

function memoryDb(): Db {
  const raw = new DatabaseSync(':memory:');
  const make = (): Db => ({
    run: async (sql, params = []) => { raw.prepare(sql).run(...(params as SqlValue[])); },
    all: async <T,>(sql: string, params: SqlValue[] = []) => raw.prepare(sql).all(...params) as T[],
    transaction: async (fn) => { raw.exec('BEGIN'); try { const out = await fn(make()); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; } },
  });
  for (const m of MIGRATIONS) for (const s of m) raw.exec(s);
  return make();
}
async function rig(o: { mode?: 'hold' | 'toggle'; idleSeconds?: number; now?: () => number } = {}) {
  const db = memoryDb();
  await db.run("INSERT INTO locations (id, path, name, data) VALUES ('L','a','Room','{}')");
  for (let i = 0; i < 4; i++) {
    await db.run('INSERT INTO assets (id, asset_code, name, location_id, location_path, status, current_epc, data) VALUES (?,?,?,?,?,?,?,?)', [`A${i}`, `AST-${i}`, `Asset ${i}`, 'L', 'a', 'in_use', `E200000${i}`, '{}']);
    await db.run("INSERT INTO asset_tags (id, asset_id, epc, state, data) VALUES (?,?,?,'active','{}')", [`T${i}`, `A${i}`, `E200000${i}`]);
  }
  const f = fake(); const reader = new ChainwayReader(f.native, f.events);
  const session = await AuditSession.start(db, { id: 'S', locationId: 'L', locationPath: 'a', locationName: 'Room', now: 0 });
  const log = { fresh: [] as string[], batches: 0, problems: [] as string[], idle: 0, reading: [] as boolean[] };
  const c = new ScanController(reader, session, await sqlLookup(db), { onNewTag: (cls, epc) => log.fresh.push(`${cls}:${epc}`), onBatch: () => log.batches++, onProblem: (m) => log.problems.push(m), onIdleComplete: () => log.idle++, onReading: (v) => log.reading.push(v) }, { ...o, now: o.now });
  return { f, reader, session, c, log, db };
}

describe('scan controller: trigger, tags and sound events', () => {
  it('hold mode reads only while the trigger is held, and the tags go into the audit', async () => {
    const { f, session, c, log } = await rig();
    expect(await c.attach()).toBe(true);
    f.emit('hardware_gun_trigger', { action: 'DOWN' }); await tick();
    expect(c.isReading).toBe(true);
    f.emit('rfid_read_batch', batch('E2000000', 'E2000001', 'E20000FF')); await tick(); await tick();
    f.emit('hardware_gun_trigger', { action: 'UP' }); await tick();
    expect(c.isReading).toBe(false);
    f.emit('rfid_read_batch', batch('E2000002')); await tick();
    expect(session.counts()).toMatchObject({ found: 2, unknown: 1, tagsRead: 3 });
    expect(log.fresh).toEqual(['found:E2000000', 'found:E2000001', 'unknown:E20000FF']);
    expect(f.calls.filter((x) => x === 'start' || x === 'stop')).toEqual(['start', 'stop']);
  });

  it('toggle mode starts on one press and stops on the next', async () => {
    const { f, c } = await rig({ mode: 'toggle' });
    await c.attach();
    f.emit('hardware_gun_trigger', { action: 'DOWN' }); f.emit('hardware_gun_trigger', { action: 'UP' }); await tick();
    expect(c.isReading).toBe(true);
    f.emit('hardware_gun_trigger', { action: 'DOWN' }); f.emit('hardware_gun_trigger', { action: 'UP' }); await tick();
    expect(c.isReading).toBe(false);
  });

  it('announces a tag once, however many batches it comes back in', async () => {
    const { f, c, log } = await rig();
    await c.attach(); await c.start();
    for (let i = 0; i < 5; i++) { f.emit('rfid_read_batch', batch('E2000000')); await tick(); await tick(); }
    expect(log.fresh).toEqual(['found:E2000000']);
    expect(log.batches).toBe(5);
  });

  it('does not read when the audit is paused or finished, even if the trigger is pulled', async () => {
    const { f, c, session } = await rig();
    await c.attach();
    await session.pause(1);
    f.emit('hardware_gun_trigger', { action: 'DOWN' }); await tick();
    expect(c.isReading).toBe(false);
    await session.resumeScanning(2); await session.finish(3);
    f.emit('hardware_gun_trigger', { action: 'DOWN' }); await tick();
    expect(c.isReading).toBe(false);
  });

  it('gives the reader back when the screen goes away, and waits for the batch being saved', async () => {
    const { f, c, session } = await rig();
    await c.attach(); await c.start();
    f.emit('rfid_read_batch', batch('E2000000', 'E2000001'));
    await c.detach();
    expect(session.counts().found).toBe(2); // saved before release
    expect(f.calls.slice(-2)).toEqual(['stop', 'revoke audit:S']);
    expect(f.listeners()).toBe(7); // driver keeps its native listeners; the controller's own are gone
    f.emit('hardware_gun_trigger', { action: 'DOWN' }); await tick();
    expect(c.isReading).toBe(false);
  });

  it('says "complete" once after a quiet spell, and stops reading', async () => {
    vi.useFakeTimers();
    try {
      let t = 0;
      const { f, c, log, session } = await rig({ idleSeconds: 5, now: () => t });
      await c.attach(); await c.start();
      f.emit('rfid_read_batch', batch('E2000000')); await vi.advanceTimersByTimeAsync(10);
      expect(session.counts().found).toBe(1);
      t = 4_000; await vi.advanceTimersByTimeAsync(1000);
      expect(log.idle).toBe(0);
      t = 6_000; await vi.advanceTimersByTimeAsync(2000);
      expect(log.idle).toBe(1);
      expect(c.isReading).toBe(false);
      await vi.advanceTimersByTimeAsync(5000);
      expect(log.idle).toBe(1);
      await c.detach();
    } finally { vi.useRealTimers(); }
  });

  it('stops and tells the screen when saving fails, rather than pretending the tags were read', async () => {
    const { f, c, log, session } = await rig();
    await c.attach(); await c.start();
    (session as unknown as { db: Db }).db = { ...(session as unknown as { db: Db }).db, transaction: async () => { throw new Error('disk full'); } };
    f.emit('rfid_read_batch', batch('E2000000')); await tick(); await tick(); await tick();
    expect(c.isReading).toBe(false);
    expect(log.problems[0]).toMatch(/Could not save/);
  });

  it('reports a problem from the reader and stops', async () => {
    const { f, c, log } = await rig();
    await c.attach(); await c.start();
    f.emit('rfid_error', { code: 'READER_ERROR', message: 'Scanner disconnected' });
    expect(log.problems).toEqual(['Scanner disconnected']);
    expect(c.isReading).toBe(false);
  });

  it('takes over cleanly when another screen held the reader, while the no-scanner driver never attaches', async () => {
    const { reader, c, session } = await rig();
    await reader.claim('someone else');
    expect(await c.attach()).toBe(true);
    const { noScannerReader } = await import('../src/reader/NoScannerReader');
    expect(await new ScanController(noScannerReader, session, { tags: async () => new Map(), locationTag: () => null }).attach()).toBe(false);
    expect(noScannerReader.integrated).toBe(false);
  });
});
