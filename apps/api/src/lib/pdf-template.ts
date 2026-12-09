import { readFile } from 'node:fs/promises';
import type { PoolClient } from 'pg';
import { PDFDocument } from 'pdf-lib';
import { storedPath } from './files.js';
import { loadCompany } from './settings.js';

export interface CompanyPdfBranding {
  companyName: string;
  primaryColour: string;
  templateBuffer: Buffer | null;
  templateName: string | null;
}

/** Loads the company's brand colour and uploaded PDF letterhead template (if any). */
export async function loadCompanyPdfBranding(client: PoolClient): Promise<CompanyPdfBranding> {
  const c = await loadCompany(client);
  const branding = c.settings?.branding ?? {};
  const primaryColour = typeof branding.primary_colour === 'string' && /^#[0-9A-Fa-f]{6}$/.test(branding.primary_colour)
    ? branding.primary_colour
    : '#1F5EFF';
  const fileId = typeof branding.pdf_template_file_id === 'string' ? branding.pdf_template_file_id : null;
  const templateName = typeof branding.pdf_template_name === 'string' ? branding.pdf_template_name : null;

  let templateBuffer: Buffer | null = null;
  if (fileId) {
    try {
      const f = (await client.query<{ object_key: string }>(`SELECT object_key FROM app.files WHERE id = $1 LIMIT 1`, [fileId])).rows[0];
      if (f) {
        const buf = await readFile(storedPath(f.object_key)).catch(() => null);
        if (buf && buf.length > 5 && buf.subarray(0, 5).toString('ascii') === '%PDF-') {
          templateBuffer = buf;
        }
      }
    } catch {
      /* gracefully fall back to built-in header/footer */
    }
  }

  return {
    companyName: c.name,
    primaryColour,
    templateBuffer,
    templateName,
  };
}

/**
 * Overlays every page of `contentPdf` on top of page 1 of `templatePdf` (the company letterhead
 * containing header & footer). Scales the template cleanly to match each content page's dimensions.
 */
export async function applyCompanyPdfTemplate(contentPdf: Buffer, templatePdf: Buffer): Promise<Buffer> {
  try {
    const outDoc = await PDFDocument.create();
    const contentDoc = await PDFDocument.load(contentPdf);
    const tplDoc = await PDFDocument.load(templatePdf);
    if (tplDoc.getPageCount() === 0) return contentPdf;

    const [tplPage] = await outDoc.embedPdf(tplDoc, [0]);
    const contentPages = await outDoc.embedPdf(contentDoc, contentDoc.getPageIndices());

    for (const cPage of contentPages) {
      const { width, height } = cPage;
      const page = outDoc.addPage([width, height]);
      // Draw company letterhead template as background (scaled to fit page)
      page.drawPage(tplPage, { x: 0, y: 0, width, height });
      // Draw generated report content on top
      page.drawPage(cPage, { x: 0, y: 0, width, height });
    }

    return Buffer.from(await outDoc.save());
  } catch {
    return contentPdf;
  }
}
