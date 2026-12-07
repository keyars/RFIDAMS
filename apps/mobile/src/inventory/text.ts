/** Folds text for searching: lower case, no accents, single spaces. The same function builds the stored text and the typed query. */
export function fold(input: unknown): string {
  return String(input ?? '').normalize('NFKD').replace(/[̀-ͯ]/g, '').toLowerCase().replace(/\s+/g, ' ').trim();
}

/** What a search looks through for one asset (custodian and old tags are added at query time). */
export function searchText(row: Record<string, unknown>): string {
  return [row.asset_code, row.name, row.serial_number, row.barcode_value, row.qr_value, row.current_epc].map(fold).filter(Boolean).join(' ');
}

/** `%` and `_` in what a person types are plain characters, not wildcards. */
export const escapeLike = (s: string) => s.replace(/[\\%_]/g, (c) => `\\${c}`);
