/** The words the scan screens, the saved session and the upload all share. */
export type ReadClass = 'found' | 'misplaced' | 'unknown' | 'found_from_lost' | 'location_tag';
export type ResultKind = 'found' | 'missing' | 'unknown' | 'misplaced' | 'found_from_lost';

export type AuditAction =
  | 'confirmed_missing' | 'linked_existing_asset' | 'created_new_asset' | 'marked_found' | 'marked_misplaced'
  | 'department_changed' | 'flagged_to_return' | 'reported' | 'ignored';

/** Which decisions the server accepts for each kind of result (the database enforces the same table). */
export const ALLOWED_ACTIONS: Record<Exclude<ResultKind, 'found'>, AuditAction[]> = {
  missing: ['confirmed_missing', 'reported', 'ignored'],
  unknown: ['linked_existing_asset', 'created_new_asset', 'reported', 'ignored'],
  found_from_lost: ['marked_found', 'marked_misplaced', 'reported', 'ignored'],
  misplaced: ['department_changed', 'flagged_to_return', 'reported', 'ignored'],
};

export type RawRead = { epc: string; rssi?: number | null; count?: number; at?: number };
export type TagInfo = { assetId: string; homeLocationId: string | null; homePath: string | null; lost: boolean };
/** What the engine needs to recognise a tag. The phone's database provides it; tests provide a plain object. */
export interface Lookup {
  tags(epcs: string[]): Promise<Map<string, TagInfo>>;
  /** The place a location tag stands for, if this EPC is one. */
  locationTag(epc: string): string | null;
}

export type SessionStatus = 'scanning' | 'paused' | 'on_hold' | 'queued' | 'uploaded' | 'abandoned';
export type Counts = { expected: number; found: number; missing: number; misplaced: number; unknown: number; foundFromLost: number; tagsRead: number; totalReads: number; pct: number; pending: number };
export type NewAsset = { name: string; categoryId: string; locationId: string };
export type Decision = { key: string; result: Exclude<ResultKind, 'found'>; action: AuditAction; linkedAssetId?: string | null; locationId?: string | null; newAsset?: NewAsset | null; note?: string | null };

export type ItemRow = { key: string; kind: ResultKind; epc: string | null; assetId: string | null; homeLocationId: string | null; rssi: number | null; reads: number; at: number; decided: AuditAction | null };
