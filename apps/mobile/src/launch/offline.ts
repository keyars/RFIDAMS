/** S-07 C: scanning stops when the handheld has not reached the server for longer than the company limit. Pure so it can be tested. */
export function offlineExpired(lastContactAt: number | null, limitHours: number | null | undefined, now: number): boolean {
  if (!limitHours || limitHours <= 0 || lastContactAt === null) return false;
  return now - lastContactAt > limitHours * 3_600_000;
}

/** "72 hours" or "3 days" for the offline message. */
export function hoursLabel(h: number): string {
  return h % 24 === 0 && h >= 48 ? `${h / 24} days` : `${h} hours`;
}

/** mm:ss for the PIN-lock countdown. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.round(seconds));
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${String(s % 60).padStart(2, '0')}`;
}
