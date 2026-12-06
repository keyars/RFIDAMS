import type { PoolClient } from 'pg';
import { z } from 'zod';
import { config } from '../config.js';
import { loadCompany, view } from './settings.js';

/**
 * Public links: the QR on a label (and any shared web link) can open a read-only profile page
 * without signing in. One setting turns it off; then the QR falls back to the plain tag value
 * (LOC:CODE for locations, the stored QR value for assets) that only a handheld understands.
 */
export type PublicKind = 'LOC' | 'AST';

export interface PublicLinks { enabled: boolean; baseUrl: string; contactNote: string; companyCode: string }

export const publicLinksSchema = z.object({
  version: z.number().int().min(0),
  enabled: z.boolean(),
  baseUrl: z.string().trim().max(200).refine((v) => v === '' || /^https?:\/\/[^\s/]+(:\d+)?(\/[^\s]*)?$/i.test(v), 'Enter an address such as http://localhost:5173 or https://assets.example.com.').or(z.literal('')),
  contactNote: z.string().trim().max(300),
});

export const defaultBaseUrl = () => config.webOrigin.replace(/\/+$/, '');

export async function loadPublicLinks(client: PoolClient): Promise<PublicLinks> {
  const c = await loadCompany(client);
  const p = view(c).publicLinks;
  return { enabled: p.enabled, baseUrl: (p.baseUrl || defaultBaseUrl()).replace(/\/+$/, ''), contactNote: p.contactNote, companyCode: c.code };
}

export const publicPath = (companyCode: string, kind: PublicKind, code: string) => `/q/${encodeURIComponent(companyCode)}/${kind}/${encodeURIComponent(code)}`;

/** What the QR on a label holds: the web link when public links are on, otherwise the stored plain value. */
export function qrPayload(pl: PublicLinks, kind: PublicKind, code: string, stored: string | null | undefined): string {
  if (pl.enabled) return `${pl.baseUrl}${publicPath(pl.companyCode, kind, code)}`;
  return stored || (kind === 'LOC' ? `LOC:${code.trim().toUpperCase()}` : code);
}
