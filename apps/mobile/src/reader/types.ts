/** The contract the screens use (MOBILE_APP.md section 6.1). A screen never talks to hardware; it only sees this. */
export type ReaderInfo = { model: string; serial: string; firmware: string };
export type ReaderStatus = {
  connected: boolean; rfidReady: boolean; batteryPct: number | null; charging: boolean; tempC?: number;
  /** Set by the reader itself when it reports overheating (no threshold is guessed in the app). */
  overheated?: boolean;
  /** Tags counted by a running inventory; undefined when not reading. */
  readingTags?: number; modeLabel?: string; modelLabel?: string;
};

/** One tag from the reader, after the reader merged repeats inside its 100 ms batch. `rssi` is as the reader reports it. */
export type TagRead = { epc: string; rssi: number | null; count: number; at: number };
export type TriggerEvent = { pressed: boolean };
export type ReaderProblem = { code: string; message: string };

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
  /** Tags arrive here in batches of at most one per 100 ms. */
  onTags(listener: (reads: TagRead[]) => void): () => void;
  onTrigger(listener: (e: TriggerEvent) => void): () => void;
  onProblem(listener: (p: ReaderProblem) => void): () => void;
}
