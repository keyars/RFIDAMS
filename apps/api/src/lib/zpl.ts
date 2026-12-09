/**
 * Server-side ZPL engine (docs/design/04-interaction-patterns.md).
 * - Same 5 safety checks as the web editor, enforced again on the server.
 * - ^FH escaping honours the hex indicator declared on each field (^FH\ or ^FH_, default _).
 * - {{epc}} is only ever written inside ^RFW and must be upper-case hex.
 */

export const KNOWN_PLACEHOLDERS = [
  'asset_name',
  'asset_code',
  'barcode_value',
  'qr_value',
  'epc',
  'location',
] as const;

export type ZplPlaceholder = (typeof KNOWN_PLACEHOLDERS)[number];

export const FORBIDDEN_ZPL_COMMANDS = [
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
  '^CC', // Change format command prefix
  '~CC', // Change format command prefix
  '^CT', // Change control command prefix
  '~CT', // Change control command prefix
  '^CD', // Change delimiter
  '~CD', // Change delimiter
  '~DG', // Download graphic
  '~DY', // Download objects
  '^RL', // RFID lock
  '^RFL', // RFID lock (legacy)
  '^NC', // Connect to primary network
  '^ND', // Change network settings
  '^NS', // Change wired networking settings
  '^NT', // Set SMTP server
];

export interface ZplCheck {
  id: 'start_end' | 'fh_escape' | 'epc_rfw' | 'no_forbidden' | 'placeholders';
  label: string;
  passed: boolean;
  detail?: string;
}

export interface ZplValidation {
  valid: boolean;
  checks: ZplCheck[];
  forbiddenFound: string[];
  placeholders: string[];
  unknownPlaceholders: string[];
  encodesEpc: boolean;
}

const PLACEHOLDER_RE = /\{\{([a-z0-9_]+)\}\}/g;

export function validateZpl(source: string): ZplValidation {
  const upper = source.toUpperCase();
  const trimmed = upper.trim();
  const hasStartEnd = trimmed.startsWith('^XA') && trimmed.endsWith('^XZ');
  const forbiddenFound = FORBIDDEN_ZPL_COMMANDS.filter((cmd) => upper.includes(cmd));

  const lines = source.split(/\r?\n/);
  const found = new Set<string>();
  for (const m of source.matchAll(PLACEHOLDER_RE)) found.add(m[1]);
  const placeholders = Array.from(found);
  const unknownPlaceholders = placeholders.filter(
    (p) => !(KNOWN_PLACEHOLDERS as readonly string[]).includes(p),
  );
  const malformed = /\{\{[^}]*[^a-z0-9_}][^}]*\}\}/.test(source);

  const epcLines = lines.filter((l) => l.includes('{{epc}}'));
  const epcOnlyInRfw = epcLines.every((l) => l.toUpperCase().includes('^RFW'));

  const textLines = lines.filter((l) => /\{\{(?!epc\}\})[a-z0-9_]+\}\}/.test(l));
  const fhEverywhere = textLines.every((l) => l.toUpperCase().includes('^FH'));

  const checks: ZplCheck[] = [
    { id: 'start_end', label: 'Starts with ^XA and ends with ^XZ', passed: hasStartEnd },
    { id: 'fh_escape', label: 'Every text placeholder uses ^FH escaping', passed: fhEverywhere },
    { id: 'epc_rfw', label: '{{epc}} appears only in ^RFW', passed: epcOnlyInRfw },
    {
      id: 'no_forbidden',
      label: 'No forbidden printer commands (^JU, ~JR, ^DF…)',
      passed: forbiddenFound.length === 0,
      detail: forbiddenFound.length > 0 ? `Blocked: ${forbiddenFound.join(', ')}` : undefined,
    },
    {
      id: 'placeholders',
      label: 'All placeholders are recognised fields',
      passed: unknownPlaceholders.length === 0 && !malformed,
      detail: unknownPlaceholders.length > 0 ? `Unknown: ${unknownPlaceholders.join(', ')}` : undefined,
    },
  ];

  return {
    valid: checks.every((c) => c.passed),
    checks,
    forbiddenFound,
    placeholders,
    unknownPlaceholders,
    encodesEpc: epcLines.length > 0,
  };
}

export function safetyCheckJson(v: ZplValidation): Record<string, boolean> {
  const by = Object.fromEntries(v.checks.map((c) => [c.id, c.passed]));
  return {
    valid_frame: !!by.start_end,
    fh_escaped: !!by.fh_escape,
    epc_only_in_rfw: !!by.epc_rfw,
    no_forbidden_commands: !!by.no_forbidden,
    placeholders_known: !!by.placeholders,
  };
}

/** Escape user data for a ^FH field using the given hex indicator. */
export function escapeFh(raw: string, indicator = '_'): string {
  let out = '';
  for (const ch of raw) {
    const code = ch.codePointAt(0)!;
    if (ch === '^' || ch === '~' || ch === indicator || code < 0x20 || code === 0x7f) {
      out += `${indicator}${code.toString(16).toUpperCase().padStart(2, '0')}`;
    } else {
      out += ch;
    }
  }
  return out;
}

function fhIndicatorForLine(line: string): string {
  const m = line.match(/\^FH(.)?/i);
  if (!m) return '_';
  const c = m[1];
  if (!c || c === '^' || c === '~' || c === ',') return '_';
  const code = c.charCodeAt(0);
  if (code <= 0x20 || code >= 0x7f || /[0-9a-fA-F]/.test(c)) return '_';
  return c;
}

export type LabelValues = Partial<Record<ZplPlaceholder, string | null>>;

/** Render one label. Throws if an EPC is not valid upper-case hex. */
export function renderLabel(body: string, values: LabelValues): string {
  const epc = (values.epc ?? '').toUpperCase();
  if (body.includes('{{epc}}') && !/^[0-9A-F]{8,64}$/.test(epc)) {
    throw new Error('EPC must be 8–64 upper-case hex characters.');
  }
  return body
    .split(/\r?\n/)
    .map((line) => {
      if (!line.includes('{{')) return line;
      const ind = fhIndicatorForLine(line);
      return line.replace(PLACEHOLDER_RE, (_m, key: string) => {
        if (key === 'epc') return epc;
        const v = values[key as ZplPlaceholder];
        return escapeFh(v ?? '', ind);
      });
    })
    .join('\n');
}

export function formatEpc(prefixHex: string, serial: bigint, totalHex = 24): string {
  const serialHexLen = totalHex - prefixHex.length;
  if (serialHexLen < 1) {
    throw new Error(`EPC prefix length (${prefixHex.length}) must be less than ${totalHex} hex characters.`);
  }
  if (serial < 0n) {
    throw new Error('EPC serial must be non-negative.');
  }
  const serialHex = serial.toString(16).toUpperCase();
  if (serialHex.length > serialHexLen) {
    throw new Error(`EPC serial overflow: ${serialHex.length} hex digits exceeds ${serialHexLen} available for ${totalHex}-hex EPC.`);
  }
  return `${prefixHex.toUpperCase()}${serialHex.padStart(serialHexLen, '0')}`;
}
