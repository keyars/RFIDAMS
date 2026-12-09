/** The contract the screens use (MOBILE_APP.md section 6.1). A screen never talks to hardware; it only sees this. */
export type ReaderInfo = { model: string; serial: string; firmware: string };
export type ReaderStatus = {
  connected: boolean; rfidReady: boolean; batteryPct: number | null; charging: boolean; tempC?: number;
  /** Set by the reader itself when it reports overheating (no threshold is guessed in the app). */
  overheated?: boolean;
  /** Tags counted by a running inventory; undefined when not reading. */
  readingTags?: number; scanning?: boolean; modeLabel?: string; modelLabel?: string;
};

export type ReaderDiagnostics = {
  vendor: string;
  model: string;
  manufacturer: string;
  androidApi: number | null;
  connected: boolean;
  phase: string;
  readerMode: string;
  scanMode: string;
  session: number | null;
  opticalAvailable: boolean;
  opticalUnavailableReason: string;
  batteryPct: number | null;
};

/** One tag from the reader, after the reader merged repeats inside its 100 ms batch. `rssi` is as the reader reports it. */
export type TagRead = {
  epc: string;
  rssi: number | null;
  count: number;
  at: number;
  /** True when read.source === 'rfid' and rssi < weak_read_dbm (Scan v2 §6/§8). */
  weak?: boolean;
  source?: 'rfid' | 'barcode' | 'qr';
};
export type TriggerEvent = { pressed: boolean };
export type ReaderProblem = { code: string; message: string };

/** Which engine the physical trigger drives on the current Scan v2 screen (§6). */
export type TriggerEngineMode = 'rfid-continuous' | 'rfid-nearest' | 'imager' | 'off';

export type ReadNearestOptions = {
  /** Temporary short-range power in dBm (default 12). */
  powerDbm?: number;
  /** Sampling window in ms (default 650). */
  windowMs?: number;
  /** Minimum dB gap between #1 and #2 to treat #1 as a clear winner (default 6). */
  marginDb?: number;
};

export type ReadNearestResult = {
  best?: TagRead;
  candidates: TagRead[];
  /** True when there is 1 candidate, or #1 is at least marginDb stronger than #2. */
  clear: boolean;
};

export type ImagerScanResult = {
  value: string;
  symbology: 'QR' | 'CODE128' | string;
} | null;

export type LocateEvent = { epc: string; rssi: number; at: number };

export type InventorySnapshot = {
  wasReading: boolean;
  powerDbm: number;
  triggerMode: TriggerEngineMode;
};

export interface ReaderDriver {
  /** True when this device has a real scanner behind the driver. */
  readonly integrated: boolean;
  status(): ReaderStatus;
  subscribe(listener: (s: ReaderStatus) => void): () => void;
  reconnect(): Promise<void>;

  /** Takes the reader for one screen. Only the owner can read; another screen asking for it gets `false`. */
  claim(owner: string): Promise<boolean>;
  /** Gives the reader back and stops any reading. Always safe to call. */
  release(owner: string): Promise<void>;
  startInventory(): Promise<void>;
  /** One barcode or QR read with the scanner's imager (A-03), or null if nothing was read in time or there is no imager. */
  scanBarcode?(timeoutMs: number): Promise<string | null>;
  stopInventory(): Promise<void>;
  setPower(dbm: number): Promise<void>;
  /** Live hardware diagnostics for SD-03 & SD-05. */
  getDiagnostics?(): Promise<ReaderDiagnostics>;
  /** Plays the native scan confirmation beep (SD-03 / SD-04). */
  playBeep?(): Promise<boolean>;
  /** Clears the native hardware EPC cache (SD-03 / SD-05). */
  clearCache?(): Promise<void>;
  /** Stops any scan and ensures reader mode is back on UHF RFID (SD-05). */
  resetToRfid?(): Promise<void>;
  /** Configure the weak-read RSSI threshold in dBm (default -65, from company/profile settings). */
  setWeakReadDbm?(dbm: number): void;
  /** Last applied RFID power in dBm (defaults to 20 if not yet set). */
  getPower?(): number;
  /** Short-range single read for linking and Verify (Scan v2 §6). */
  readNearest(opts?: ReadNearestOptions): Promise<ReadNearestResult>;
  /** 2D imager scan returning value + symbology (Scan v2 §6). */
  scanImager(timeoutMs?: number): Promise<ImagerScanResult>;
  /** Sets which engine the trigger drives on the current screen (Scan v2 §6). */
  setTriggerMode(mode: TriggerEngineMode): Promise<void>;
  getTriggerMode(): TriggerEngineMode;
  /** Streams RSSI updates for one specific EPC (Scan v2 §6 / SC-08). Returns unsubscribe fn. */
  locate(epc: string, onEvent: (e: LocateEvent) => void): () => void;
  /** Pauses continuous inventory, saves power + mode, and switches to rfid-nearest for a link sheet (§6). */
  pauseForSheet(): Promise<InventorySnapshot>;
  /** Restores saved power + trigger mode after closing a link sheet (leaves inventory paused for Resume). */
  resumeFromSheet(snapshot: InventorySnapshot): Promise<void>;
  /** Tags arrive here in batches of at most one per 100 ms. */
  onTags(listener: (reads: TagRead[]) => void): () => void;
  onTrigger(listener: (e: TriggerEvent) => void): () => void;
  onProblem(listener: (p: ReaderProblem) => void): () => void;
}
