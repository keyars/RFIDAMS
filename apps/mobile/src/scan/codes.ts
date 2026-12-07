/** A-03: does a barcode or QR read belong to this asset? Its own barcode, or its asset code (the QR labels carry it). */
const norm = (s: string | null | undefined) => (s ?? '').trim().toUpperCase();
export function codeMatches(code: string, asset: { asset_code?: string | null; barcode_value?: string | null }): boolean {
  const c = norm(code);
  if (!c) return false;
  const code0 = norm(asset.asset_code);
  if (c === norm(asset.barcode_value) || (code0 && c === code0)) return true;
  // A QR that holds a link ending in the asset code (for example https://…/a/AST-000441)
  return !!code0 && c.endsWith(`/${code0}`);
}

/** Sessions changed outside their own screen (A-03), so SC-03 reads them again when it is back in front. */
const changed = new Set<string>();
export const markAuditChanged = (id: string) => { changed.add(id); };
export const takeAuditChanged = (id: string) => changed.delete(id);
