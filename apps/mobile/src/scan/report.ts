import type { AuditSession } from './audit';
import type { AuditAction, Counts, Decision, ResultKind } from './types';

/** The words and numbers of the audit report (SC-10), built in one place so the screen and the tests agree. */
export type KindSummary = { kind: ResultKind; label: string; count: number; decided: number; pending: number; outcome: string };
export type Report = { kinds: KindSummary[]; counts: Counts; pending: number };

const LABEL: Record<ResultKind, string> = { found: 'Found', missing: 'Missing', unknown: 'Unknown tags', misplaced: 'Misplaced', found_from_lost: 'Found from lost' };
export const KIND_ORDER: ResultKind[] = ['found', 'missing', 'unknown', 'misplaced', 'found_from_lost'];
const n = (x: number) => x.toLocaleString('en-US');

const WORDS: Record<ResultKind, Partial<Record<AuditAction, (c: number, total: number, place: string | null) => string>>> = {
  found: {},
  missing: {
    confirmed_missing: (c, t) => (c === t ? `All ${n(c)} confirmed missing` : `${n(c)} confirmed missing`),
    reported: (c) => `${n(c)} reported`,
    ignored: (c) => `${n(c)} ignored`,
  },
  unknown: {
    linked_existing_asset: (c) => `${n(c)} assigned to ${c === 1 ? 'an existing asset' : 'existing assets'}`,
    created_new_asset: (c) => `${n(c)} new ${c === 1 ? 'asset' : 'assets'} created`,
    reported: (c) => `${n(c)} reported`,
    ignored: (c) => `${n(c)} ignored`,
  },
  misplaced: {
    department_changed: (c, _t, place) => `${n(c)} moved${place ? ` to ${place}` : ''}`,
    flagged_to_return: (c) => `${n(c)} flagged to return`,
    reported: (c) => `${n(c)} reported`,
    ignored: (c) => `${n(c)} ignored`,
  },
  found_from_lost: {
    marked_found: (c) => `${n(c)} found here`,
    marked_misplaced: (c) => `${n(c)} misplaced elsewhere`,
    reported: (c) => `${n(c)} reported`,
    ignored: (c) => `${n(c)} ignored`,
  },
};
const ORDER: Record<ResultKind, AuditAction[]> = {
  found: [], missing: ['confirmed_missing', 'reported', 'ignored'], unknown: ['linked_existing_asset', 'created_new_asset', 'reported', 'ignored'],
  misplaced: ['department_changed', 'flagged_to_return', 'reported', 'ignored'], found_from_lost: ['marked_found', 'marked_misplaced', 'reported', 'ignored'],
};

export function buildReport(s: AuditSession, placeName: string, nameOf: (locationId: string) => string | null): Report {
  const counts = s.counts();
  const byKind = new Map<ResultKind, Decision[]>();
  for (const d of s.allDecisions()) byKind.set(d.result, [...(byKind.get(d.result) ?? []), d]);
  const total: Record<ResultKind, number> = { found: counts.found, missing: counts.missing, unknown: counts.unknown, misplaced: counts.misplaced, found_from_lost: counts.foundFromLost };
  const kinds = KIND_ORDER.map((kind): KindSummary => {
    const count = total[kind];
    const ds = byKind.get(kind) ?? [];
    const decided = Math.min(count, ds.length);
    const pending = kind === 'found' ? 0 : count - decided;
    let outcome: string;
    if (count === 0) outcome = 'None';
    else if (kind === 'found') outcome = `Confirmed in ${placeName}`;
    else {
      const parts: string[] = [];
      for (const action of ORDER[kind]) {
        const mine = ds.filter((d) => d.action === action);
        if (!mine.length) continue;
        const places = new Set(mine.map((d) => d.locationId).filter((x): x is string => !!x));
        const place = places.size === 1 ? nameOf([...places][0]!) : null;
        parts.push(WORDS[kind][action]!(mine.length, count, place));
      }
      outcome = parts.join(' · ');
      if (pending > 0) outcome = [outcome, `${n(pending)} need action`].filter(Boolean).join(' · ');
    }
    return { kind, label: LABEL[kind], count, decided, pending, outcome };
  });
  return { kinds, counts, pending: kinds.reduce((a, k) => a + k.pending, 0) };
}

/** "2:08" for a duration in milliseconds; hours when long ("1:02:08"). */
export function clockText(ms: number): string {
  const t = Math.max(0, Math.floor(ms / 1000));
  const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), sec = t % 60;
  const two = (x: number) => String(x).padStart(2, '0');
  return h > 0 ? `${h}:${two(m)}:${two(sec)}` : `${m}:${two(sec)}`;
}
