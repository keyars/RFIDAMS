import { beforeEach, describe, expect, it } from 'vitest';
import { DatabaseSync } from 'node:sqlite';
import { MIGRATIONS } from '../src/data/db/schema';
import type { Db, SqlValue } from '../src/data/db/types';
import { ChainwayReader, type EventSource, type NativeReader } from '../src/reader/ChainwayReader';
import {
  clampPowerDbm,
  DEFAULT_POWER_DBM,
  loadScannerPrefs,
  resetScannerPrefs,
  saveScannerPrefs,
  useScannerPrefs,
} from '../src/reader/settings';
import { computeOfflineLimit } from '../src/shell/banners';

function memoryDb(): Db {
  const raw = new DatabaseSync(':memory:');
  const make = (): Db => ({
    run: async (sql, params = []) => { raw.prepare(sql).run(...(params as SqlValue[])); },
    all: async <T,>(sql: string, params: SqlValue[] = []) => raw.prepare(sql).all(...params) as T[],
    transaction: async (fn) => {
      raw.exec('BEGIN');
      try { const out = await fn(make()); raw.exec('COMMIT'); return out; } catch (e) { raw.exec('ROLLBACK'); throw e; }
    },
  });
  for (const m of MIGRATIONS) for (const s of m) raw.exec(s);
  return make();
}

function makeFakeReader() {
  const listeners = new Map<string, Set<(p: any) => void>>();
  const calls: string[] = [];
  let mode: 'RFID' | 'BARCODE_QR' = 'RFID';
  const events: EventSource = {
    addListener: (name, fn) => {
      let set = listeners.get(name);
      if (!set) { set = new Set(); listeners.set(name, set); }
      set.add(fn);
      return { remove: () => { set!.delete(fn); } };
    },
  };
  const emit = (name: string, payload: any) => {
    listeners.get(name)?.forEach((fn) => fn(payload));
  };
  const native: NativeReader = {
    initializeReader: async () => { calls.push('init'); return true; },
    startInventory: async () => { calls.push(`start:${mode}`); return true; },
    stopInventory: async () => { calls.push('stop'); return true; },
    setPowerLevel: async (lvl) => { calls.push(`power:${lvl}`); return true; },
    getBatteryPercentage: async () => 82,
    claimWorkflow: async (o) => { calls.push(`claim:${o}`); return true; },
    revokeWorkflow: async (o) => { calls.push(`revoke:${o}`); return true; },
    setReaderMode: async (m) => { mode = m; calls.push(`mode:${m}`); return m; },
    requestScanAction: async () => { calls.push(`action:${mode}`); return true; },
    getActiveVendor: async () => ({ vendor: 'CHAINWAY_C72', model: 'C72', manufacturer: 'CHAINWAY', androidApi: 30 }),
    getReaderCapabilities: async () => ({ readerMode: mode, opticalAvailable: true, opticalUnavailableReason: '' }),
    getReaderDiagnostics: async () => ({ phase: 'IDLE', readerMode: mode, mode: 'CONTINUOUS', session: 1, connected: true }),
    playScanBeep: async () => { calls.push('beep'); return true; },
    clearHardwareCache: async () => { calls.push('clearCache'); return true; },
  };
  return { native, events, emit, calls };
}

describe('M1 Shell live helpers & M2 Scanner device', () => {
  let db: Db;

  beforeEach(() => {
    db = memoryDb();
    useScannerPrefs.setState({ powerDbm: DEFAULT_POWER_DBM, triggerMode: 'hold', beepEnabled: true, loaded: false });
  });

  it('persists, clamps, and resets scanner preferences in SQLite', async () => {
    expect(clampPowerDbm(1)).toBe(5);
    expect(clampPowerDbm(45)).toBe(30);
    expect(clampPowerDbm(22.6)).toBe(23);

    const initial = await loadScannerPrefs(db, 24);
    expect(initial).toEqual({ powerDbm: 24, triggerMode: 'hold', beepEnabled: true });

    const saved = await saveScannerPrefs(db, { powerDbm: 28, triggerMode: 'toggle', beepEnabled: false });
    expect(saved).toEqual({ powerDbm: 28, triggerMode: 'toggle', beepEnabled: false });

    const reloaded = await loadScannerPrefs(db, 20);
    expect(reloaded).toEqual({ powerDbm: 28, triggerMode: 'toggle', beepEnabled: false });

    const reset = await resetScannerPrefs(db, 18);
    expect(reset).toEqual({ powerDbm: 18, triggerMode: 'hold', beepEnabled: true });
  });

  it('scans 2D barcode/QR via setReaderMode + requestScanAction + barcode_read and restores RFID mode', async () => {
    const f = makeFakeReader();
    const r = new ChainwayReader(f.native, f.events);
    try {
      await r.claim('test-qr');
      const pending = r.scanBarcode(3000);
      // Wait a tick for setReaderMode & requestScanAction to run, then emit optical decode
      await new Promise((res) => setTimeout(res, 15));
      f.emit('barcode_read', { data: '{"server":"http://192.168.1.95:3000","code":"ABC-123"}' });
      const value = await pending;
      expect(value).toBe('{"server":"http://192.168.1.95:3000","code":"ABC-123"}');
      expect(f.calls).toContain('mode:BARCODE_QR');
      expect(f.calls).toContain('action:BARCODE_QR');
      expect(f.calls[f.calls.length - 1]).toBe('mode:RFID');

      // Also verify optical TIMEOUT returns null and restores RFID
      const p2 = r.scanBarcode(3000);
      await new Promise((res) => setTimeout(res, 15));
      f.emit('optical_scan_result', { outcome: 'TIMEOUT' });
      expect(await p2).toBeNull();
      expect(f.calls[f.calls.length - 1]).toBe('mode:RFID');
    } finally {
      r.dispose();
    }
  });

  it('populates modelLabel, modeLabel, diagnostics, beep, clearCache, and resetToRfid', async () => {
    const f = makeFakeReader();
    const r = new ChainwayReader(f.native, f.events);
    try {
      await r.reconnect();
      expect(r.status().modelLabel).toBe('CHAINWAY C72');
      expect(r.status().batteryPct).toBe(82);

      await r.setPower(25);
      expect(r.status().modeLabel).toBe('RFID · 25 dBm');

      const diag = await r.getDiagnostics();
      expect(diag.vendor).toBe('CHAINWAY_C72');
      expect(diag.opticalAvailable).toBe(true);
      expect(diag.connected).toBe(true);
      expect(diag.androidApi).toBe(30);

      expect(await r.playBeep()).toBe(true);
      await r.clearCache();
      await r.resetToRfid();
      expect(f.calls).toContain('beep');
      expect(f.calls).toContain('clearCache');
      expect(f.calls).toContain('mode:RFID');
    } finally {
      r.dispose();
    }
  });

  it('computes G-03 offline limit banner only when within 4 hours of deadline', () => {
    const now = 1_700_000_000_000;
    const hr = 3_600_000;
    // 24h limit, synced 10h ago -> 14h left -> no warning
    expect(computeOfflineLimit(now - 10 * hr, 24, now)).toBeNull();
    // 24h limit, synced 21.5h ago -> 2.5h left -> warns 3 hours left
    const warn = computeOfflineLimit(now - 21.5 * hr, 24, now);
    expect(warn?.hoursLeft).toBe(3);
    // 24h limit, synced 26h ago -> expired -> 0 hours left
    const expired = computeOfflineLimit(now - 26 * hr, 24, now);
    expect(expired?.hoursLeft).toBe(0);
    // Missing inputs -> null
    expect(computeOfflineLimit(null, 24, now)).toBeNull();
  });
});
