import { dateInZone, timeInZone, dayWord, daysBetween } from '../dashboard/dates';

export type Tone = 'good' | 'warn' | 'bad' | 'muted';
export type Badge = { label: string; tone: Tone };

type Row = { status?: string | null; tag_state?: string | null; current_epc?: string | null; last_audited_at: string | null; last_seen_at: string | null; missing_since: string | null; location_id: string | null; last_seen_location_id: string | null };
export type BadgeContext = { today: string; timeZone: string; nowMs: number; /** Locations with an audit in progress today. */ auditingLocationIds?: ReadonlySet<string>; /** The location a list is scoped to, for "Misplaced here". */ hereId?: string | null };

/** Whole calendar days between a moment and today, in the company's time zone (yesterday evening is 1 day ago, not 0). */
const calDays = (iso: string, c: BadgeContext) => Math.max(0, daysBetween(dateInZone(iso, c.timeZone), c.today));

/**
 * The one status chip on an asset row. Only facts the handheld holds are used, in this order:
 * missing, found today, misplaced, not yet today (an audit is running there), last seen.
 */
export function assetBadge(r: Row, c: BadgeContext): Badge | null {
  if (r.missing_since && !Number.isNaN(Date.parse(r.missing_since))) {
    const n = calDays(r.missing_since, c);
    return { label: n === 0 ? 'Missing since today' : `Missing ${dayWord(n)}`, tone: 'bad' };
  }
  const auditedToday = !!r.last_audited_at && dateInZone(r.last_audited_at, c.timeZone) === c.today;
  if (auditedToday) return { label: 'Found today', tone: 'good' };
  const away = !!r.last_seen_location_id && !!r.location_id && r.last_seen_location_id !== r.location_id;
  const seenAfterAudit = !!r.last_seen_at && (!r.last_audited_at || r.last_seen_at > r.last_audited_at);
  if (away && seenAfterAudit) return { label: c.hereId && r.last_seen_location_id === c.hereId ? 'Misplaced here' : 'Misplaced', tone: 'warn' };
  if (r.location_id && c.auditingLocationIds?.has(r.location_id)) return { label: 'Not yet today', tone: 'warn' };
  if (r.last_seen_at && !Number.isNaN(Date.parse(r.last_seen_at))) {
    const n = calDays(r.last_seen_at, c);
    if (dateInZone(r.last_seen_at, c.timeZone) === c.today) return { label: `Seen today ${timeInZone(r.last_seen_at, c.timeZone)}`, tone: 'muted' };
    return { label: `Seen ${dayWord(n)} ago`, tone: 'muted' };
  }
  if (r.last_audited_at && !Number.isNaN(Date.parse(r.last_audited_at))) return { label: `Audited ${dayWord(calDays(r.last_audited_at, c))} ago`, tone: 'muted' };
  return null;
}

/** The small tag line: what kind of tag the asset has, from the tag state. */
export function tagLabel(r: { tag_state?: string | null; current_epc?: string | null }): { label: string; tone: Tone } {
  if (r.tag_state === 'tagged' || r.tag_state === 'verified') return { label: 'RFID', tone: 'good' };
  if (r.tag_state === 'printed') return { label: 'Label printed', tone: 'warn' };
  return { label: 'Not tagged', tone: 'muted' };
}
