import type { ResultKind } from '../../scan/types';

/** One colour per kind of result, the same everywhere (tabs, sheets, report): the designs' green, red, purple, amber and teal. */
export const KIND_COLOR: Record<ResultKind, { fg: string; tint: string; text: string }> = {
  found: { fg: '#16A34A', tint: '#E7F6EC', text: '#126B34' },
  missing: { fg: '#DC2626', tint: '#FDEEEE', text: '#A61B1B' },
  unknown: { fg: '#7C3AED', tint: '#F3EEFE', text: '#6D28D9' },
  misplaced: { fg: '#CA8A04', tint: '#FCF6E6', text: '#8A6303' },
  found_from_lost: { fg: '#0D9488', tint: '#E8F6F4', text: '#0B6E66' },
};
export const KIND_TAB: Record<ResultKind, string> = { found: 'Found', missing: 'Missing', unknown: 'Unknown', misplaced: 'Misplaced', found_from_lost: 'From lost' };
