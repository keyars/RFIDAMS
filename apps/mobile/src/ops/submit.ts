import type { Db } from '../data/db/types';
import { enqueue, syncItemNow, type OpKind } from '../outbox/outbox';
import { newId } from '../util/id';
import { applyCheckIn, applyCheckOut, applyMove, applyReplaceTag, snapshot } from './store';

async function queue(db: Db, kind: OpKind, label: string, path: string, body: unknown, assetIds: string[], apply: () => Promise<void>, entityId?: string): Promise<{ synced: boolean }> {
  const snap = await snapshot(db, assetIds);
  await apply();
  const outboxId = await enqueue(db, { kind, entityId: entityId ?? assetIds[0] ?? newId(), payload: { label, path, body, snap } });
  const res = await syncItemNow(db, outboxId);
  if (res.failed) throw new Error(res.error ?? 'The server rejected this update.');
  return { synced: res.synced };
}

/** Move assets to a place. Syncs immediately to cloud when online; queues offline otherwise. */
export async function submitMove(db: Db, p: { assetIds: string[]; toLocationId: string; placeName: string; reasonCode?: string | null; at?: Date }) {
  if (p.assetIds.length === 0) throw new Error('Choose at least one asset.');
  return queue(db, 'asset_move', `Move ${p.assetIds.length} to ${p.placeName}`, 'moves', { assetIds: p.assetIds, toLocationId: p.toLocationId, reasonCode: p.reasonCode || undefined, scannedAt: (p.at ?? new Date()).toISOString() },
    p.assetIds, () => applyMove(db, p.assetIds, p.toLocationId));
}

/** Hand assets to a person. Signature is optional (PNG as base64 when provided). Syncs immediately when online. */
export async function submitCheckOut(db: Db, p: { assetIds: string[]; employeeId: string; employeeCode: string; employeeName: string; dueDate: string; signature?: string; note?: string; at?: Date }) {
  if (p.assetIds.length === 0) throw new Error('Choose at least one asset.');
  const clientRef = newId();
  const at = p.at ?? new Date();
  const res = await queue(db, 'checkout', `Check out ${p.assetIds.length} to ${p.employeeName}`, 'checkouts', { badge: p.employeeCode, assetIds: p.assetIds, dueDate: p.dueDate, signature: p.signature || undefined, note: p.note || undefined, clientRef, scannedAt: at.toISOString() },
    p.assetIds, () => applyCheckOut(db, p.assetIds, p.employeeId, `${p.dueDate}T23:59:59`, clientRef, at.toISOString()), clientRef);
  return { clientRef, synced: res.synced };
}

export async function submitCheckIn(db: Db, p: { assetIds: string[]; damagedIds: string[]; toLocationId?: string | null; personName: string; at?: Date }) {
  if (p.assetIds.length === 0) throw new Error('Choose at least one asset.');
  const body = { assetIds: p.assetIds, damagedAssetIds: p.damagedIds.length ? p.damagedIds : undefined, toLocationId: p.toLocationId || undefined, scannedAt: (p.at ?? new Date()).toISOString() };
  return queue(db, 'checkin', `Check in ${p.assetIds.length} from ${p.personName}`, 'checkins', body, p.assetIds, () => applyCheckIn(db, p.assetIds, { damaged: new Set(p.damagedIds), toLocationId: p.toLocationId }));
}

export async function submitReplaceTag(db: Db, p: { assetId: string; assetCode: string; newEpc: string; reason: string }) {
  return queue(db, 'tag_replace', `Replace tag of ${p.assetCode}`, 'tags/replace', { assetId: p.assetId, epc: p.newEpc, reason: p.reason, method: 'scan_to_bind' }, [p.assetId], () => applyReplaceTag(db, p.assetId, p.newEpc));
}

/** "I found it": tell the server the tag was read here. Nothing changes on the phone, so there is nothing to undo. */
export async function submitSighting(db: Db, p: { epc: string; assetCode: string; locationId?: string | null; rssi?: number | null; at?: Date }) {
  const rssi = p.rssi === null || p.rssi === undefined ? undefined : Math.max(-127, Math.min(20, Math.round(p.rssi)));
  return queue(db, 'sighting', `Found ${p.assetCode}`, 'sightings', { source: 'find', locationId: p.locationId || undefined, reads: [{ epc: p.epc, rssi, seenAt: (p.at ?? new Date()).toISOString() }] }, [], async () => {}, newId());
}
