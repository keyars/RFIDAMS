/** The company's auto-lock time, shortened by the person's own choice if they made one. */
export function effectiveAutoLockMinutes(company: number | undefined, own: number | null): number | null {
  if (!company) return own;
  return own ? Math.min(company, own) : company;
}
