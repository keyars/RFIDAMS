/**
 * Security utilities enforcing docs/design/04-interaction-patterns.md:
 * - CSV / Excel formula injection guard
 * - ZPL safety validation & ^FH escaping
 * - Short-lived (5-minute) download URL helper
 */

const FORMULA_PREFIX_RE = /^[=+\-@\t\r]/;

export function neutralizeSpreadsheetCell(value: unknown): string {
  if (value === null || value === undefined) return '';
  const str = String(value);
  if (FORMULA_PREFIX_RE.test(str)) {
    return `'${str}`;
  }
  return str;
}

export function isDangerousSpreadsheetValue(value: string): boolean {
  return FORMULA_PREFIX_RE.test(value);
}

export function toSafeCsvRow(cells: unknown[]): string {
  return cells
    .map((cell) => {
      const safe = neutralizeSpreadsheetCell(cell);
      if (/[",\n\r]/.test(safe)) {
        return `"${safe.replace(/"/g, '""')}"`;
      }
      return safe;
    })
    .join(',');
}

/**
 * Escapes data for ZPL ^FH (hex indicator '_') so user text can never inject
 * ZPL commands (^, ~, _).
 */
export function escapeZplFhValue(raw: string): string {
  return raw.replace(/[\^~_\x00-\x1f\x7f]/g, (ch) => {
    const hex = ch.charCodeAt(0).toString(16).toUpperCase().padStart(2, '0');
    return `_${hex}`;
  });
}

const FORBIDDEN_ZPL_COMMANDS = [
  '^JU', // Configuration update
  '~JR', // Power on reset
  '^DF', // Download format / store file
  '^ID', // Image delete
  '^WD', // Print directory label
  '^MC', // Map clear
  '^JB', // Initialize flash memory
  '~JA', // Cancel all
  '~JD', // Enable comms diagnostics
  '^KP', // Define password
  '^KL', // Define language
  '~SD', // Set darkness globally
  '~WC', // Print configuration label
];

export const KNOWN_ZPL_PLACEHOLDERS = [
  'asset_name',
  'asset_code',
  'barcode_value',
  'qr_value',
  'epc',
  'location',
];

export interface ZplCheckItem {
  id: string;
  label: string;
  passed: boolean;
  detail?: string;
}

export interface ZplValidationResult {
  valid: boolean;
  checks: ZplCheckItem[];
  forbiddenFound: string[];
}

export function validateZplTemplate(source: string): ZplValidationResult {
  const upper = source.toUpperCase();
  const hasStartEnd = upper.includes('^XA') && upper.includes('^XZ');

  const forbiddenFound = FORBIDDEN_ZPL_COMMANDS.filter((cmd) =>
    upper.includes(cmd),
  );

  // Check {{epc}} only appears on a line with ^RFW
  const lines = source.split(/\r?\n/);
  const epcLines = lines.filter((l) => l.includes('{{epc}}'));
  const epcOnlyInRfw = epcLines.every((l) => l.toUpperCase().includes('^RFW'));

  // Check every non-epc placeholder appears in a field block containing ^FH
  const nonEpcPlaceholders = lines.filter(
    (l) => /\{\{(?!epc\}\})[a-z0-9_]+\}\}/.test(l),
  );
  const allEscapedWithFh = nonEpcPlaceholders.every((l) => {
    const u = l.toUpperCase();
    return u.includes('^FH') || u.includes('^FD');
  });
  const fhPresentForTextFields = nonEpcPlaceholders.every((l) =>
    l.toUpperCase().includes('^FH'),
  );

  const hasValidPlaceholders =
    !/\{\{[^}]*\s[^}]*\}\}/.test(source) &&
    Array.from(source.matchAll(/\{\{([a-z0-9_]+)\}\}/g)).every((m) =>
      KNOWN_ZPL_PLACEHOLDERS.includes(m[1]),
    );

  const checks: ZplCheckItem[] = [
    {
      id: 'start_end',
      label: 'Starts with ^XA and ends with ^XZ',
      passed: hasStartEnd,
    },
    {
      id: 'fh_escape',
      label: 'Every text placeholder uses ^FH escaping',
      passed: allEscapedWithFh && fhPresentForTextFields,
    },
    {
      id: 'epc_rfw',
      label: '{{epc}} appears only in ^RFW',
      passed: epcOnlyInRfw,
    },
    {
      id: 'no_forbidden',
      label: 'No forbidden printer commands (^JU, ~JR, ^DF…)',
      passed: forbiddenFound.length === 0,
      detail:
        forbiddenFound.length > 0
          ? `Blocked: ${forbiddenFound.join(', ')}`
          : undefined,
    },
    {
      id: 'placeholders',
      label: 'All placeholders are recognised fields',
      passed: hasValidPlaceholders,
    },
  ];

  return {
    valid: checks.every((c) => c.passed),
    checks,
    forbiddenFound,
  };
}

export interface ShortLivedDownload {
  url: string;
  expiresAt: number;
  filename: string;
}

export function createShortLivedDownload(
  filename: string,
  content: string,
  mimeType = 'text/plain;charset=utf-8',
  ttlMs = 5 * 60 * 1000,
): ShortLivedDownload {
  const blob = new Blob([content], { type: mimeType });
  const url = URL.createObjectURL(blob);
  const expiresAt = Date.now() + ttlMs;
  window.setTimeout(() => {
    URL.revokeObjectURL(url);
  }, ttlMs);
  return { url, expiresAt, filename };
}
