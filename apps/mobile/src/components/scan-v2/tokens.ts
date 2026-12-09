/** Shared Scan v2 visual tokens matching docs/mobile/scan-v2/screenshots/ */
export const SV = {
  bg: '#F5F7FB',
  card: '#FFFFFF',
  border: '#E2E8F0',
  borderStrong: '#CBD5E1',
  ink: '#0F172A',
  inkSoft: '#334155',
  muted: '#64748B',
  mutedLight: '#94A3B8',

  // Mode accents
  auditGreen: '#16A34A',
  auditGreenDark: '#15803D',
  auditGreenSoft: '#ECFDF5',
  auditGreenBorder: '#22C55E',

  assignPurple: '#7C3AED',
  assignPurpleSoft: '#F5F3FF',
  assignPurpleBorder: '#A855F7',

  verifyBlue: '#006A71',
  verifyBlueSoft: '#E6F4F5',
  verifyBlueBorder: '#00545A',

  // Trigger / ring CTA yellow
  triggerYellow: '#FACC15',
  triggerYellowDark: '#EAB308',

  // Status accents
  amber: '#D97706',
  amberDark: '#B45309',
  amberSoft: '#FFFBEB',
  amberBorder: '#F59E0B',

  red: '#DC2626',
  redDark: '#B91C1C',
  redSoft: '#FEF2F2',
  redBorder: '#FCA5A5',

  greyRow: '#F1F5F9',
  greyStripe: '#94A3B8',
  navyPill: '#0F172A',
} as const;

export type AccentTone = 'green' | 'purple' | 'blue' | 'amber' | 'red' | 'slate';

export const TONE_MAP: Record<AccentTone, { main: string; soft: string; border: string; text: string }> = {
  green: { main: SV.auditGreen, soft: SV.auditGreenSoft, border: SV.auditGreenBorder, text: SV.auditGreenDark },
  purple: { main: SV.assignPurple, soft: SV.assignPurpleSoft, border: SV.assignPurpleBorder, text: SV.assignPurple },
  blue: { main: SV.verifyBlue, soft: SV.verifyBlueSoft, border: SV.verifyBlueBorder, text: SV.verifyBlue },
  amber: { main: SV.amber, soft: SV.amberSoft, border: SV.amberBorder, text: SV.amberDark },
  red: { main: SV.red, soft: SV.redSoft, border: SV.redBorder, text: SV.redDark },
  slate: { main: SV.muted, soft: SV.greyRow, border: SV.borderStrong, text: SV.inkSoft },
};

/** Formats an EPC as `...123F21` (last 6 characters prominent). */
export function formatEpcShort(epc: string): string {
  const clean = epc.replace(/\s+/g, '').toUpperCase();
  return clean.length > 6 ? `...${clean.slice(-6)}` : clean;
}

/** Formats an EPC in readable 4-char groups: `E280 6894 0000 4012 3F21`. */
export function formatEpcGrouped(epc: string): string {
  const clean = epc.replace(/\s+/g, '').toUpperCase();
  return clean.replace(/(.{4})/g, '$1 ').trim();
}

/** Converts RSSI (dBm) into 1..4 signal bars. */
export function signalBars(rssi: number | null | undefined): 0 | 1 | 2 | 3 | 4 {
  if (rssi === null || rssi === undefined || !Number.isFinite(rssi)) return 0;
  if (rssi >= -48) return 4;
  if (rssi >= -58) return 3;
  if (rssi >= -68) return 2;
  return 1;
}

/** Formats elapsed seconds as `M:SS`. */
export function formatElapsed(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  const m = Math.floor(s / 60);
  const rem = s % 60;
  return `${m}:${String(rem).padStart(2, '0')}`;
}
