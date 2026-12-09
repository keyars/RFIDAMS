import PDFDocument from 'pdfkit';
import {
  ADEEB_BORDER,
  ADEEB_DARK,
  ADEEB_FOOTER_BRAND,
  ADEEB_PRIMARY,
  ADEEB_SUBTITLE_ON_DARK,
  ADEEB_TINT,
  ADEEB_TINT_SOFT,
  applyCompanyPdfTemplate,
  resolveBrandingAsset,
} from './pdf-template.js';

/** Executive-grade Audit Report PDF with KPI cards, Donut & Bar charts, Activity summary, and clean tables. */

export interface AuditPdfRow {
  result: string;
  asset_code: string | null;
  name: string | null;
  epc: string | null;
  action_taken: string;
  review_decision: string | null;
  book_value: string | null;
  custodian?: string | null;
  home?: string | null;
}

export interface AuditPdfMeta {
  companyName: string;
  generatedBy: string;
  code: string;
  location: string;
  branchName?: string;
  planName?: string | null;
  countedBy?: string | null;
  handheld?: string | null;
  auditedAt?: Date | string | null;
  status: string;
  counts: { expected: number; found: number; missing: number; misplaced: number; unknown: number; foundFromLost: number };
  includeFinancial: boolean;
  primaryColour?: string;
  templateBuffer?: Buffer | null;
}

const MAX_ROWS = 600;
const SECTIONS: Array<{ key: string; title: string; color: string; bg: string }> = [
  { key: 'missing', title: 'Missing Assets', color: '#B91C1C', bg: '#FEF2F2' },
  { key: 'misplaced', title: 'Misplaced Assets', color: '#B45309', bg: '#FFFBEB' },
  { key: 'found_from_lost', title: 'Recovered From Lost', color: '#0369A1', bg: '#F0F9FF' },
  { key: 'found', title: 'Found Assets', color: '#15803D', bg: '#F0FDF4' },
  { key: 'unknown', title: 'Unknown Tags', color: '#6D28D9', bg: '#F5F3FF' },
];

const ACTION_LABELS: Record<string, string> = {
  none: '—',
  confirmed_missing: 'Confirmed missing',
  department_changed: 'Moved here',
  flagged_to_return: 'Flagged to return',
  marked_found: 'Marked found',
  marked_misplaced: 'Marked misplaced',
  linked_existing_asset: 'Linked to asset',
  created_new_asset: 'Created asset',
  tag_assigned: 'Tag assigned',
  tag_changed: 'Tag changed',
  seen_no_tag: 'Seen · no tag',
  not_here: 'Not here',
  reported: 'Reported',
  ignored: 'Ignored',
};

const words = (v: string | null | undefined) => {
  if (!v || v === 'none') return '—';
  return ACTION_LABELS[v] ?? v.replace(/_/g, ' ').replace(/^\w/, (m) => m.toUpperCase());
};

const fmtDate = (d: Date | string | null | undefined) => {
  if (!d) return new Date().toISOString().slice(0, 16).replace('T', ' ') + ' UTC';
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return String(d);
  return dt.toLocaleString('en-GB', {
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  });
};

/** Draws a crisp vector Donut Ring chart in PDFKit. */
function drawDonutChart(
  doc: PDFKit.PDFDocument,
  cx: number,
  cy: number,
  outerR: number,
  thickness: number,
  pct: number,
  accentColor: string,
) {
  const clamped = Math.max(0, Math.min(100, pct));
  const r = outerR - thickness / 2;
  // Background track circle
  doc.save();
  doc.circle(cx, cy, r).lineWidth(thickness).strokeColor('#E2E8F0').stroke();

  if (clamped > 0) {
    const startAngle = -Math.PI / 2;
    const sweep = (Math.PI * 2 * clamped) / 100;
    const steps = Math.max(12, Math.round(clamped * 0.72));
    doc.lineWidth(thickness).strokeColor(accentColor).lineCap('round');
    for (let i = 0; i <= steps; i++) {
      const a = startAngle + (sweep * i) / steps;
      const px = cx + Math.cos(a) * r;
      const py = cy + Math.sin(a) * r;
      if (i === 0) doc.moveTo(px, py);
      else doc.lineTo(px, py);
    }
    doc.stroke();
  }
  doc.restore();

  // Center percentage & caption
  doc.font('Helvetica-Bold').fontSize(17).fillColor('#0F172A');
  doc.text(`${Math.round(clamped)}%`, cx - outerR, cy - 11, { width: outerR * 2, align: 'center', lineBreak: false });
  doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#64748B');
  doc.text('FOUND', cx - outerR, cy + 8, { width: outerR * 2, align: 'center', lineBreak: false });
}

export async function buildAuditResultPdf(rows: AuditPdfRow[], meta: AuditPdfMeta): Promise<Buffer> {
  const hasTemplate = Boolean(meta.templateBuffer);
  const brand = meta.primaryColour || ADEEB_PRIMARY;
  const logoWhitePath = !hasTemplate ? resolveBrandingAsset('adeeb-mark-white.png') : null;
  const topMargin = hasTemplate ? 88 : 28;
  const bottomMargin = hasTemplate ? 58 : 36;
  const sideMargin = 32;

  const rawPdf = await new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: 'A4',
      layout: 'landscape',
      margins: { top: topMargin, bottom: bottomMargin, left: sideMargin, right: sideMargin },
      bufferPages: true,
      info: { Title: `Audit Report ${meta.code}`, Author: meta.generatedBy },
    });
    const chunks: Buffer[] = [];
    doc.on('data', (c: Buffer) => chunks.push(c));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const pageW = doc.page.width;
    const pageH = doc.page.height;
    const contentW = pageW - sideMargin * 2;

    const c = meta.counts;
    const totalFound = c.found + c.foundFromLost;
    const foundPct = c.expected > 0 ? Math.min(100, (100 * totalFound) / c.expected) : 100;

    // ---- 1. Header Band (built-in executive banner when no company PDF template is active) ----
    let y = topMargin;
    if (!hasTemplate) {
      doc.save();
      doc.roundedRect(sideMargin, y, contentW, 56, 8).fill(ADEEB_DARK);
      doc.rect(sideMargin, y, 6, 56).fill(brand);
      let titleX = sideMargin + 16;
      if (logoWhitePath) {
        doc.image(logoWhitePath, sideMargin + 14, y + 11, { fit: [34, 34] });
        titleX = sideMargin + 56;
      }
      const titleW = pageW - sideMargin - 134 - titleX;
      doc.font('Helvetica-Bold').fontSize(15).fillColor('#FFFFFF');
      doc.text(`RFID Audit Report · ${meta.code}`, titleX, y + 11, { width: titleW, lineBreak: false });
      doc.font('Helvetica').fontSize(8.5).fillColor(ADEEB_SUBTITLE_ON_DARK);
      doc.text(`${meta.companyName}  ·  ${meta.location}`, titleX, y + 32, { width: titleW, lineBreak: false });

      // Status pill on right
      const stLabel = words(meta.status).toUpperCase();
      const stBg = meta.status === 'approved' ? '#16A34A' : brand;
      doc.roundedRect(pageW - sideMargin - 122, y + 15, 108, 24, 12).fill(stBg);
      doc.font('Helvetica-Bold').fontSize(8.5).fillColor('#FFFFFF');
      doc.text(stLabel, pageW - sideMargin - 122, y + 23, { width: 108, align: 'center', lineBreak: false });
      doc.restore();
      y += 66;
    } else {
      // Clean compact title strip inside company letterhead template
      doc.font('Helvetica-Bold').fontSize(15).fillColor(ADEEB_DARK);
      doc.text(`RFID Audit Report · ${meta.code}`, sideMargin, y, { width: contentW - 130, lineBreak: false });
      const stLabel = words(meta.status).toUpperCase();
      const stBg = meta.status === 'approved' ? '#DCFCE7' : ADEEB_TINT;
      const stFg = meta.status === 'approved' ? '#14532D' : ADEEB_PRIMARY;
      doc.roundedRect(pageW - sideMargin - 108, y - 2, 108, 20, 10).fill(stBg);
      doc.font('Helvetica-Bold').fontSize(8).fillColor(stFg);
      doc.text(stLabel, pageW - sideMargin - 108, y + 4, { width: 108, align: 'center', lineBreak: false });
      y += 22;
    }

    // ---- 2. Metadata Strip ----
    doc.save();
    doc.roundedRect(sideMargin, y, contentW, 28, 6).fill(ADEEB_TINT_SOFT).strokeColor(ADEEB_BORDER).lineWidth(0.75).stroke();
    const metaItems = [
      `Location: ${meta.location}`,
      meta.planName ? `Source: ${meta.planName}` : 'Source: Direct audit',
      meta.countedBy ? `Audited by: ${meta.countedBy}` : null,
      meta.handheld ? `Handheld: ${meta.handheld}` : null,
      `Audited at: ${fmtDate(meta.auditedAt)}`,
    ].filter(Boolean);
    doc.font('Helvetica').fontSize(8).fillColor('#334155');
    doc.text(metaItems.join('   |   '), sideMargin + 10, y + 10, { width: contentW - 20, ellipsis: true, lineBreak: false });
    doc.restore();
    y += 38;

    // ---- 3. KPI Summary Cards (6 cards) ----
    const kpis = [
      { label: 'EXPECTED', value: c.expected, color: ADEEB_DARK, bg: ADEEB_TINT_SOFT, border: ADEEB_BORDER },
      { label: 'FOUND', value: totalFound, color: '#15803D', bg: '#F0FDF4', border: '#BBF7D0' },
      { label: 'MISSING', value: c.missing, color: '#B91C1C', bg: '#FEF2F2', border: '#FECACA' },
      { label: 'MISPLACED', value: c.misplaced, color: '#B45309', bg: '#FFFBEB', border: '#FDE68A' },
      { label: 'UNKNOWN TAGS', value: c.unknown, color: '#6D28D9', bg: '#F5F3FF', border: '#DDD6FE' },
      { label: 'FROM LOST', value: c.foundFromLost, color: '#0369A1', bg: '#F0F9FF', border: '#BAE6FD' },
    ];
    const gap = 8;
    const cardW = (contentW - gap * (kpis.length - 1)) / kpis.length;
    const cardH = 48;
    kpis.forEach((k, i) => {
      const kx = sideMargin + i * (cardW + gap);
      doc.save();
      doc.roundedRect(kx, y, cardW, cardH, 6).fill(k.bg).strokeColor(k.border).lineWidth(0.8).stroke();
      doc.rect(kx, y, cardW, 3.5).fill(k.color);
      doc.font('Helvetica-Bold').fontSize(7).fillColor('#475569');
      doc.text(k.label, kx + 9, y + 9, { width: cardW - 18, lineBreak: false });
      doc.font('Helvetica-Bold').fontSize(17).fillColor(k.color);
      doc.text(k.value.toLocaleString('en-US'), kx + 9, y + 22, { width: cardW - 18, lineBreak: false });
      doc.restore();
    });
    y += cardH + 12;

    // ---- 4. Visual Analytics Box (Donut Ring + Breakdown Horizontal Bar Chart) ----
    const chartBoxH = 112;
    doc.save();
    doc.roundedRect(sideMargin, y, contentW, chartBoxH, 8).fill('#FFFFFF').strokeColor('#E2E8F0').lineWidth(0.8).stroke();
    // Left Donut
    drawDonutChart(doc, sideMargin + 72, y + chartBoxH / 2, 42, 11, foundPct, '#16A34A');

    // Vertical divider
    doc.moveTo(sideMargin + 144, y + 14).lineTo(sideMargin + 144, y + chartBoxH - 14).lineWidth(0.6).strokeColor('#E2E8F0').stroke();

    // Right Breakdown Bar Chart
    const barLeft = sideMargin + 162;
    const barLabelW = 92;
    const barValW = 68;
    const barTrackW = contentW - 162 - barLabelW - barValW - 24;
    const maxVal = Math.max(1, c.expected, totalFound, c.missing, c.misplaced, c.unknown);
    const barItems = [
      { label: 'Found', val: totalFound, color: '#16A34A' },
      { label: 'Missing', val: c.missing, color: '#DC2626' },
      { label: 'Misplaced', val: c.misplaced, color: '#D97706' },
      { label: 'Unknown tags', val: c.unknown, color: '#7C3AED' },
      { label: 'From lost', val: c.foundFromLost, color: '#0284C7' },
    ];
    let by = y + 14;
    for (const b of barItems) {
      const pctOfMax = Math.max(0, Math.min(1, b.val / maxVal));
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#334155');
      doc.text(b.label, barLeft, by + 2, { width: barLabelW, lineBreak: false });
      doc.roundedRect(barLeft + barLabelW, by + 2, barTrackW, 10, 4).fill('#F1F5F9');
      if (b.val > 0) {
        doc.roundedRect(barLeft + barLabelW, by + 2, Math.max(6, barTrackW * pctOfMax), 10, 4).fill(b.color);
      }
      const pctText = c.expected > 0 && (b.label === 'Found' || b.label === 'Missing')
        ? ` (${Math.round((100 * b.val) / c.expected)}%)`
        : '';
      doc.font('Helvetica-Bold').fontSize(8).fillColor('#0F172A');
      doc.text(`${b.val.toLocaleString('en-US')}${pctText}`, barLeft + barLabelW + barTrackW + 8, by + 2, { width: barValW, lineBreak: false });
      by += 18;
    }
    doc.restore();
    y += chartBoxH + 12;

    // ---- 5. Audit Activity Summary (if any handheld decisions were recorded) ----
    const actionCounts = new Map<string, number>();
    for (const r of rows) {
      if (r.action_taken && r.action_taken !== 'none') {
        const lbl = words(r.action_taken);
        actionCounts.set(lbl, (actionCounts.get(lbl) ?? 0) + 1);
      }
    }
    if (actionCounts.size > 0) {
      const parts = [...actionCounts.entries()].map(([lbl, n]) => `${lbl}: ${n}`);
      doc.save();
      doc.roundedRect(sideMargin, y, contentW, 24, 6).fill(ADEEB_TINT).strokeColor(ADEEB_BORDER).lineWidth(0.7).stroke();
      doc.font('Helvetica-Bold').fontSize(8).fillColor(brand);
      doc.text('Audit Activity: ', sideMargin + 10, y + 8, { continued: true });
      doc.font('Helvetica').fillColor('#1E293B').text(parts.join('   ·   '), { width: contentW - 20, ellipsis: true, lineBreak: false });
      doc.restore();
      y += 32;
    }

    doc.y = y;

    // ---- 6. Detailed Section Tables ----
    const cols: Array<{ label: string; w: number; align?: 'left' | 'right' }> = meta.includeFinancial
      ? [
          { label: 'Asset Code / EPC', w: 145 },
          { label: 'Asset Name', w: 195 },
          { label: 'Home Location', w: 125 },
          { label: 'Custodian', w: 105 },
          { label: 'Action Taken', w: 115 },
          { label: 'Book Value', w: contentW - 685, align: 'right' },
        ]
      : [
          { label: 'Asset Code / EPC', w: 165 },
          { label: 'Asset Name', w: 235 },
          { label: 'Home Location', w: 145 },
          { label: 'Custodian', w: 115 },
          { label: 'Action Taken', w: contentW - 660 },
        ];

    const ROW_H = 18;
    const ensureSpace = (needed: number, onNewPage?: () => void) => {
      if (doc.y + needed > pageH - bottomMargin - 10) {
        doc.addPage();
        doc.y = topMargin;
        onNewPage?.();
      }
    };

    const drawTableHeader = () => {
      const hy = doc.y;
      doc.save();
      doc.rect(sideMargin, hy, contentW, ROW_H).fill(ADEEB_DARK);
      let cx = sideMargin;
      doc.font('Helvetica-Bold').fontSize(7.5).fillColor('#FFFFFF');
      for (const col of cols) {
        doc.text(col.label, cx + 5, hy + 5, { width: col.w - 10, align: col.align ?? 'left', lineBreak: false });
        cx += col.w;
      }
      doc.restore();
      doc.y = hy + ROW_H;
    };

    let printed = 0;
    let omitted = 0;
    for (const sec of SECTIONS) {
      const group = rows.filter((r) => r.result === sec.key);
      if (group.length === 0) continue;
      const shown = group.slice(0, Math.max(0, MAX_ROWS - printed));
      omitted += group.length - shown.length;
      if (shown.length === 0) continue;

      ensureSpace(58);
      // Section header banner
      const sy = doc.y + 4;
      doc.save();
      doc.roundedRect(sideMargin, sy, contentW, 22, 5).fill(sec.bg);
      doc.rect(sideMargin, sy, 4, 22).fill(sec.color);
      doc.font('Helvetica-Bold').fontSize(9.5).fillColor(sec.color);
      doc.text(`${sec.title} (${group.length.toLocaleString('en-US')})`, sideMargin + 10, sy + 6, { lineBreak: false });
      doc.restore();
      doc.y = sy + 26;

      drawTableHeader();
      shown.forEach((r, idx) => {
        ensureSpace(ROW_H + 2, drawTableHeader);
        const ry = doc.y;
        if (idx % 2 === 1) {
          doc.save();
          doc.rect(sideMargin, ry, contentW, ROW_H).fill(ADEEB_TINT_SOFT);
          doc.restore();
        }
        const vals = [
          r.asset_code ?? r.epc ?? '—',
          r.name ?? (r.result === 'unknown' ? 'Unassigned RFID Tag' : '—'),
          r.home ?? '—',
          r.custodian ?? '—',
          words(r.action_taken),
          ...(meta.includeFinancial ? [r.book_value ? Number(r.book_value).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—'] : []),
        ];
        let cx = sideMargin;
        doc.font('Helvetica').fontSize(7.8).fillColor('#1E293B');
        cols.forEach((col, ci) => {
          doc.text(vals[ci] ?? '—', cx + 5, ry + 5, { width: col.w - 10, align: col.align ?? 'left', ellipsis: true, lineBreak: false });
          cx += col.w;
        });
        doc.moveTo(sideMargin, ry + ROW_H).lineTo(sideMargin + contentW, ry + ROW_H).lineWidth(0.35).strokeColor('#E2E8F0').stroke();
        doc.y = ry + ROW_H;
        printed += 1;
      });
      doc.y += 6;
    }

    if (omitted > 0) {
      ensureSpace(22);
      doc.font('Helvetica-Oblique').fontSize(8).fillColor('#64748B');
      doc.text(`${omitted.toLocaleString('en-US')} additional row(s) omitted from PDF. Export CSV for the full record list.`, sideMargin, doc.y + 4);
    }

    // ---- 7. Page Numbers & Footer (on every page) ----
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(i);
      doc.page.margins.bottom = 0;
      const fy = hasTemplate ? pageH - 22 : pageH - 24;
      doc.font('Helvetica').fontSize(7.5).fillColor('#64748B');
      if (!hasTemplate) {
        doc.text(`${ADEEB_FOOTER_BRAND}  ·  ${meta.code}  ·  Generated by ${meta.generatedBy} on ${fmtDate(new Date())}`, sideMargin, fy, { width: contentW - 100, ellipsis: true, lineBreak: false });
      }
      doc.text(`Page ${i + 1} of ${range.count}`, pageW - sideMargin - 90, fy, { width: 90, align: 'right', lineBreak: false });
    }

    doc.end();
  });

  if (meta.templateBuffer) {
    return applyCompanyPdfTemplate(rawPdf, meta.templateBuffer);
  }
  return rawPdf;
}
