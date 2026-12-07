import type { LocationRow } from '../inventory/tree';

/** One choice in a "department" list on a decision sheet. */
export type DeptOption = { id: string; name: string; hint: string | null };

/**
 * The places offered when deciding: this place first ("Scanning now"), the item's home ("Its home"), the other places next to this one,
 * then places used recently. No place twice. "Choose another place" on the sheet covers everything else.
 */
export function departmentOptions(o: { locations: LocationRow[]; hereId: string; homeId?: string | null; recentIds?: string[]; limit?: number; hints?: { here?: string; home?: string } }): DeptOption[] {
  const byId = new Map(o.locations.map((l) => [l.id, l]));
  const nameOf = (l: LocationRow) => l.name?.trim() || l.code || 'Unnamed location';
  const out: DeptOption[] = [];
  const add = (id: string | null | undefined, hint: string | null) => {
    if (!id || out.some((x) => x.id === id)) return;
    const l = byId.get(id);
    if (l) out.push({ id, name: nameOf(l), hint });
  };
  add(o.hereId, o.hints?.here ?? 'Scanning now');
  add(o.homeId, o.hints?.home ?? 'Its home');
  const here = byId.get(o.hereId);
  if (here?.parent_id) for (const l of o.locations) if (l.parent_id === here.parent_id && l.id !== o.hereId) add(l.id, null);
  for (const id of o.recentIds ?? []) add(id, null);
  return out.slice(0, o.limit ?? 6);
}
