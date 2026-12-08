import type { InventorySnapshot, ReaderDriver, ReaderStatus, TriggerEngineMode } from './types';

/** Used on any device without the Chainway reader (iOS, emulators, phones). It has no data and invents none. */
const STATUS: ReaderStatus = { connected: false, rfidReady: false, batteryPct: null, charging: false };
const none = () => () => {};
let mode: TriggerEngineMode = 'off';

export const noScannerReader: ReaderDriver = {
  integrated: false,
  status: () => STATUS,
  subscribe: none,
  reconnect: async () => {},
  claim: async () => false,
  release: async () => {},
  startInventory: async () => {},
  scanBarcode: async () => null,
  stopInventory: async () => {},
  setPower: async () => {},
  setWeakReadDbm: () => {},
  getPower: () => 20,
  readNearest: async () => ({ candidates: [], clear: false }),
  scanImager: async () => null,
  setTriggerMode: async (m) => { mode = m; },
  getTriggerMode: () => mode,
  locate: () => () => {},
  pauseForSheet: async (): Promise<InventorySnapshot> => ({ wasReading: false, powerDbm: 20, triggerMode: mode }),
  resumeFromSheet: async (snap) => { mode = snap.triggerMode; },
  onTags: none,
  onTrigger: none,
  onProblem: none,
};
