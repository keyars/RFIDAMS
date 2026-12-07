import raw from './tokens.json';

/** Design tokens come from docs/mobile/tokens/tokens.json (copied, not retyped). */
export const tokens = raw;

export type TextSizeName = keyof typeof raw.text_size;
export type TypeColorName = keyof typeof raw.type_color;

export type Palette = {
  bg: string; card: string; cardBorder: string; cardBorderWidth: number; text: string; textSecondary: string;
  muted: string; faint: string; line: string; inputBorder: string; primary: string; primaryTint: string;
  scan: string; success: string; successTint: string; successText: string; warning: string; warningTint: string;
  warningText: string; danger: string; dangerTint: string; dangerText: string; chipBg: string | null; chipText: string | null;
  overlay: string; highContrast: boolean;
};

export function buildPalette(highContrast: boolean): Palette {
  const c = raw.color;
  const base: Palette = {
    bg: c.bg, card: c.card, cardBorder: c.card_border, cardBorderWidth: 1, text: c.ink, textSecondary: c.ink2,
    muted: c.muted, faint: c.faint, line: c.line, inputBorder: c.input_border, primary: c.primary, primaryTint: c.primary_tint,
    scan: c.scan, success: c.success, successTint: c.success_tint, successText: c.success_text, warning: c.warning,
    warningTint: c.warning_tint, warningText: c.warning_text, danger: c.danger, dangerTint: c.danger_tint,
    dangerText: c.danger_text, chipBg: null, chipText: null, overlay: c.overlay, highContrast: false,
  };
  if (!highContrast) return base;
  const h = raw.high_contrast;
  return {
    ...base, bg: h.bg, card: h.bg, cardBorder: h.card_border, cardBorderWidth: h.card_border_width, text: h.text,
    textSecondary: h.text, muted: h.text, faint: h.text, line: h.card_border, inputBorder: h.card_border,
    chipBg: h.chip_bg, chipText: h.chip_text, highContrast: true,
  };
}

/** Base design size is 16 ("Standard"); other sizes scale every text. */
export function fontScale(size: TextSizeName): number {
  return raw.text_size[size] / raw.text_size.standard;
}
