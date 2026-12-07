import type { ReaderDriver, ReaderStatus } from './types';

/** Used on any device without the Chainway reader (iOS, emulators, phones). It has no data and invents none. */
const STATUS: ReaderStatus = { connected: false, rfidReady: false, batteryPct: null, charging: false };
const none = () => () => {};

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
  onTags: none,
  onTrigger: none,
  onProblem: none,
};
