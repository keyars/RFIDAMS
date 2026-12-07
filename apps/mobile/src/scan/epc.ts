/** A tag number as the reader gives it: letters in capitals, no spaces. Anything the server would not accept is dropped here. */
export function cleanEpc(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const s = raw.replace(/\s+/g, '').toUpperCase();
  return /^[0-9A-F]{8,64}$/.test(s) ? s : null;
}
