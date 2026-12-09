import PDFDocument from 'pdfkit';
import {
  ADEEB_BORDER,
  ADEEB_DARK,
  ADEEB_DARK_RAISED,
  ADEEB_FOOTER_BRAND,
  ADEEB_PRIMARY,
  ADEEB_SUBTITLE_ON_DARK,
  ADEEB_TINT,
  ADEEB_TINT_SOFT,
  resolveBrandingAsset,
} from './pdf-template.js';

export interface DashboardPdfPayload {
  companyName?: string;
  primaryColour?: string;
  hasTemplate?: boolean;
  generatedBy: string;
  generatedByRole: string;
  scopeLabel: string;
  branchCountLabel: string;
  generatedAt: string;
  includeGl: boolean;
  kpis: Array<{
    module: string;
    label: string;
    value: string;
    delta: string;
    good: boolean;
    spark: number[];
    to?: string;
  }>;
  taggedPct: number;
  tagSegments: Array<{
    name: string;
    pct: number;
    display: string;
    color: string;
    to?: string;
  }>;
  auditDays: Array<{
    label: string;
    found: number;
    missing: number;
    foundRaw: number;
    missingRaw: number;
  }>;
  auditMaxY: number;
  missingTotal: number;
  missingValueDisplay: string | null;
  aging: Array<{
    name: string;
    value: string;
    count: number;
    pct: string;
    color: string;
    to?: string;
  }>;
  categories: Array<{
    id?: string;
    categoryIds?: string[];
    name: string;
    count: number;
    pct: number;
    color: string;
    to?: string;
    otherBreakdown?: Array<{
      id: string;
      name: string;
      count: number;
      to: string;
    }>;
  }>;
  liveSessions: Array<{
    id: string;
    code: string;
    percent: number;
    module: 'tags' | 'audits';
    place: string;
    meta: string;
    kind: string;
    to?: string;
  }>;
  heatmap: Array<{
    branchId: string;
    branchCode?: string;
    name: string;
    avg: string;
    to?: string;
    cells: Array<{ color: string; title: string; pct: number }>;
  }>;
  dueSoon: Array<{
    n: string;
    name: string;
    module: string;
    to: string;
  }>;
  recentActivity: Array<{
    id: string;
    module: string;
    text: string;
    when: string;
    to?: string;
  }>;
  glValues: Array<{
    id?: string;
    code: string;
    name: string;
    valueAed: number;
    display: string;
    pct: string;
    to?: string;
  }> | null;
  shell: {
    missingCount: number;
    handheldsScanning: number;
    handheldsOnline: number;
    handheldsTotal: number;
    lastSyncAgo: string;
    auditsToReview: number;
    auditsOnHold: number;
  };
}

const COLORS = {
  navy: ADEEB_DARK,
  navyRaised: ADEEB_DARK_RAISED,
  primary: ADEEB_PRIMARY,
  surface: ADEEB_TINT_SOFT,
  card: '#FFFFFF',
  border: ADEEB_BORDER,
  divider: ADEEB_TINT,
  text: ADEEB_DARK,
  textMuted: '#3E5C5E',
  textFaint: '#5E7A7C',
  successBg: '#E7F6EC',
  successFg: '#126B34',
  dangerBg: '#FDEEEE',
  dangerFg: '#A61B1B',
  foundBlue: ADEEB_PRIMARY,
  missingRed: '#DC2626',
};

const MODULE_ACCENTS: Record<string, string> = {
  dashboard: ADEEB_PRIMARY,
  assets: '#0284C7',
  locations: '#0D9488',
  masters: '#CA8A04',
  tags: '#7C3AED',
  audits: '#16A34A',
  missing: '#DC2626',
  operations: '#EA580C',
  reports: '#4338CA',
  devices: '#0891B2',
  users: '#DB2777',
  settings: '#475569',
  activity: '#475569',
};

// A4 Landscape dimensions in pt
const PAGE_W = 841.89;
const PAGE_H = 595.28;
const MARGIN_X = 28;
const CONTENT_W = PAGE_W - MARGIN_X * 2; // 785.89 pt

function sanitizeText(value: string): string {
  // Helvetica built-in WinAnsi covers ASCII + Latin-1; normalize special dashes/bullets/middots safely
  return value
    .replace(/\u2013|\u2014/g, '-')
    .replace(/\u2022|\u00B7/g, ' | ')
    .replace(/\u203A/g, '>')
    .replace(/[^\x20-\xFF]/g, ' ');
}

function drawRoundedCard(
  doc: PDFKit.PDFDocument,
  x: number,
  y: number,
  w: number,
  h: number,
  fill = COLORS.card,
  stroke = COLORS.border,
  radius = 8,
) {
  doc.save();
  doc.roundedRect(x, y, w, h, radius).fillAndStroke(fill, stroke);
  doc.restore();
}

function drawDonutSegment(
  doc: PDFKit.PDFDocument,
  cx: number,
  cy: number,
  rOut: number,
  rIn: number,
  startAngle: number,
  endAngle: number,
  color: string,
) {
  const sweep = endAngle - startAngle;
  if (sweep <= 0.001) return;

  doc.save();
  if (sweep >= Math.PI * 2 - 0.001) {
    doc.circle(cx, cy, rOut).fill(color);
    if (rIn > 0) {
      doc.circle(cx, cy, rIn).fill(COLORS.card);
    }
    doc.restore();
    return;
  }

  const steps = Math.max(10, Math.ceil(sweep / 0.08));
  doc.moveTo(cx + rOut * Math.cos(startAngle), cy + rOut * Math.sin(startAngle));
  for (let i = 1; i <= steps; i++) {
    const a = startAngle + (sweep * i) / steps;
    doc.lineTo(cx + rOut * Math.cos(a), cy + rOut * Math.sin(a));
  }
  if (rIn > 0) {
    for (let i = steps; i >= 0; i--) {
      const a = startAngle + (sweep * i) / steps;
      doc.lineTo(cx + rIn * Math.cos(a), cy + rIn * Math.sin(a));
    }
  } else {
    doc.lineTo(cx, cy);
  }
  doc.closePath().fill(color);
  doc.restore();
}

function drawHeader(
  doc: PDFKit.PDFDocument,
  payload: DashboardPdfPayload,
  subtitle: string,
  logoWhitePath: string | null,
) {
  if (payload.hasTemplate) {
    return;
  }

  const brand = payload.primaryColour || COLORS.primary;

  // Full-bleed Adeeb Deep Teal banner
  doc.save();
  doc.rect(0, 0, PAGE_W, 56).fill(COLORS.navy);
  doc.rect(0, 53, PAGE_W, 3).fill(brand);

  // Left Adeeb Group mark (or fallback tile if asset missing)
  if (logoWhitePath) {
    doc.image(logoWhitePath, MARGIN_X, 10, { fit: [34, 34] });
  } else {
    doc.roundedRect(MARGIN_X, 13, 30, 30, 6).fill(brand);
    doc
      .strokeColor('#FFFFFF')
      .lineWidth(1.8)
      .circle(MARGIN_X + 15, 28, 3.5)
      .stroke();
    doc
      .strokeColor('#FFFFFF')
      .lineWidth(1.4)
      .circle(MARGIN_X + 15, 28, 8)
      .stroke();
  }

  doc
    .fillColor('#FFFFFF')
    .font('Helvetica-Bold')
    .fontSize(13)
    .text('RFID Asset Management', MARGIN_X + 42, 13, { width: 260, lineBreak: false });

  doc
    .fillColor(ADEEB_SUBTITLE_ON_DARK)
    .font('Helvetica')
    .fontSize(9)
    .text(sanitizeText(subtitle), MARGIN_X + 42, 30, { width: 320, lineBreak: false });

  // Right scope pill + metadata
  const scopeText = sanitizeText(`Scope: ${payload.scopeLabel}`);
  const pillW = Math.min(340, Math.max(150, scopeText.length * 5.2 + 24));
  const pillX = PAGE_W - MARGIN_X - pillW;
  doc.roundedRect(pillX, 10, pillW, 18, 9).fill(COLORS.navyRaised);
  doc
    .fillColor('#FFFFFF')
    .font('Helvetica-Bold')
    .fontSize(8.5)
    .text(scopeText, pillX + 10, 14.5, {
      width: pillW - 20,
      align: 'center',
      ellipsis: true,
      lineBreak: false,
    });

  const genDate = new Date(payload.generatedAt);
  const ts = genDate.toISOString().replace('T', ' ').slice(0, 16) + ' UTC';
  const metaLine = sanitizeText(
    `${payload.companyName ?? 'Adeeb Group'} | Generated ${ts} by ${payload.generatedBy}`,
  );
  doc
    .fillColor(ADEEB_SUBTITLE_ON_DARK)
    .font('Helvetica')
    .fontSize(8)
    .text(metaLine, PAGE_W - MARGIN_X - 400, 33, {
      width: 400,
      align: 'right',
      lineBreak: false,
    });

  doc.restore();
}

function drawFooter(doc: PDFKit.PDFDocument, pageNum: number, totalPages: number, payload: DashboardPdfPayload) {
  const y = PAGE_H - 26;
  doc.save();
  if (!payload.hasTemplate) {
    doc
      .strokeColor(COLORS.border)
      .lineWidth(0.75)
      .moveTo(MARGIN_X, y - 5)
      .lineTo(PAGE_W - MARGIN_X, y - 5)
      .stroke();

    doc
      .fillColor(COLORS.textFaint)
      .font('Helvetica')
      .fontSize(7.5)
      .text(
        `${ADEEB_FOOTER_BRAND}  ·  ${sanitizeText(payload.branchCountLabel)}`,
        MARGIN_X,
        y,
        { width: CONTENT_W - 110, ellipsis: true, lineBreak: false },
      );
  }

  doc
    .fillColor(COLORS.textMuted)
    .font('Helvetica-Bold')
    .fontSize(8)
    .text(`Page ${pageNum} of ${totalPages}`, PAGE_W - MARGIN_X - 100, y, {
      width: 100,
      align: 'right',
      lineBreak: false,
    });

  doc.restore();
}

function drawKpiRow(doc: PDFKit.PDFDocument, kpis: DashboardPdfPayload['kpis'], y: number) {
  const gap = 10;
  const count = Math.min(6, kpis.length);
  const cardW = (CONTENT_W - gap * (count - 1)) / count;
  const cardH = 78;

  for (let i = 0; i < count; i++) {
    const k = kpis[i];
    const x = MARGIN_X + i * (cardW + gap);
    const accent = MODULE_ACCENTS[k.module] ?? COLORS.primary;

    drawRoundedCard(doc, x, y, cardW, cardH, COLORS.card, COLORS.border, 8);

    // Top accent strip inside left edge or module dot + label
    doc.save();
    doc.circle(x + 12, y + 15, 3.5).fill(accent);
    doc
      .fillColor(COLORS.textMuted)
      .font('Helvetica-Bold')
      .fontSize(7.8)
      .text(sanitizeText(k.label), x + 20, y + 11, {
        width: cardW - 28,
        ellipsis: true,
        lineBreak: false,
      });

    // Big tabular metric value
    doc
      .fillColor(COLORS.text)
      .font('Helvetica-Bold')
      .fontSize(17)
      .text(sanitizeText(k.value), x + 10, y + 27, {
        width: cardW - 20,
        ellipsis: true,
        lineBreak: false,
      });

    // Delta pill
    const pillBg = k.good ? COLORS.successBg : COLORS.dangerBg;
    const pillFg = k.good ? COLORS.successFg : COLORS.dangerFg;
    const deltaTxt = sanitizeText(k.delta);
    const pillW = Math.min(cardW - 18, Math.max(46, deltaTxt.length * 4.3 + 12));
    doc.roundedRect(x + 10, y + 54, pillW, 15, 7.5).fill(pillBg);
    doc
      .fillColor(pillFg)
      .font('Helvetica-Bold')
      .fontSize(7)
      .text(deltaTxt, x + 15, y + 58, {
        width: pillW - 10,
        ellipsis: true,
        lineBreak: false,
      });

    // Mini sparkline on bottom-right if room
    if (k.spark.length >= 2 && cardW - pillW > 42) {
      const sx = x + cardW - 36;
      const sy = y + 53;
      const sw = 26;
      const sh = 14;
      const minV = Math.min(...k.spark);
      const maxV = Math.max(...k.spark);
      const span = Math.max(1, maxV - minV);
      doc.strokeColor(accent).lineWidth(1.2);
      k.spark.forEach((v, idx) => {
        const px = sx + (sw * idx) / (k.spark.length - 1);
        const py = sy + sh - ((v - minV) / span) * sh;
        if (idx === 0) doc.moveTo(px, py);
        else doc.lineTo(px, py);
      });
      doc.stroke();
    }

    doc.restore();
  }
}

function drawTaggingCard(
  doc: PDFKit.PDFDocument,
  payload: DashboardPdfPayload,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawRoundedCard(doc, x, y, w, h);

  doc.save();
  doc
    .fillColor(COLORS.text)
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text('Tagging progress', x + 14, y + 12, { width: w - 28, lineBreak: false });

  doc
    .fillColor(COLORS.textFaint)
    .font('Helvetica')
    .fontSize(8)
    .text('Tagging lifecycle breakdown', x + 14, y + 26, { width: w - 28, lineBreak: false });

  // Vector Donut chart on left
  const cx = x + 76;
  const cy = y + 112;
  const rOut = 54;
  const rIn = 38;

  const totalPct = payload.tagSegments.reduce((acc, s) => acc + Math.max(0, s.pct), 0);
  if (totalPct <= 0) {
    drawDonutSegment(doc, cx, cy, rOut, rIn, 0, Math.PI * 2, COLORS.divider);
  } else {
    let angle = -Math.PI / 2;
    for (const seg of payload.tagSegments) {
      const sweep = (Math.max(0, seg.pct) / totalPct) * Math.PI * 2;
      drawDonutSegment(doc, cx, cy, rOut, rIn, angle, angle + sweep, seg.color);
      angle += sweep;
    }
  }

  // Center readout
  doc
    .fillColor(COLORS.text)
    .font('Helvetica-Bold')
    .fontSize(17)
    .text(`${payload.taggedPct}%`, cx - 32, cy - 11, { width: 64, align: 'center', lineBreak: false });
  doc
    .fillColor(COLORS.textFaint)
    .font('Helvetica')
    .fontSize(8)
    .text('tagged', cx - 32, cy + 8, { width: 64, align: 'center', lineBreak: false });

  // Legend rows on right
  const lx = x + 146;
  const lw = w - 160;
  let ly = y + 58;
  for (const seg of payload.tagSegments) {
    doc.circle(lx + 4, ly + 5, 4).fill(seg.color);
    doc
      .fillColor(COLORS.text)
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .text(sanitizeText(seg.name), lx + 14, ly + 1, { width: lw - 76, lineBreak: false });
    doc
      .fillColor(COLORS.textMuted)
      .font('Helvetica')
      .fontSize(8.5)
      .text(sanitizeText(`${seg.display} (${seg.pct}%)`), lx + lw - 74, ly + 1, {
        width: 74,
        align: 'right',
        lineBreak: false,
      });

    // Subtle divider
    doc
      .strokeColor(COLORS.divider)
      .lineWidth(0.5)
      .moveTo(lx, ly + 18)
      .lineTo(lx + lw, ly + 18)
      .stroke();
    ly += 26;
  }

  doc.restore();
}

function drawAudit14Card(
  doc: PDFKit.PDFDocument,
  payload: DashboardPdfPayload,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawRoundedCard(doc, x, y, w, h);

  doc.save();
  doc
    .fillColor(COLORS.text)
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text('Audit activity - Last 14 days', x + 14, y + 12, { width: 240, lineBreak: false });

  // Legend top-right
  doc.rect(x + w - 120, y + 14, 8, 8).fill(COLORS.foundBlue);
  doc
    .fillColor(COLORS.textMuted)
    .font('Helvetica')
    .fontSize(8)
    .text('Found', x + w - 109, y + 14, { width: 40, lineBreak: false });

  doc.rect(x + w - 66, y + 14, 8, 8).fill(COLORS.missingRed);
  doc
    .fillColor(COLORS.textMuted)
    .font('Helvetica')
    .fontSize(8)
    .text('Missing', x + w - 55, y + 14, { width: 45, lineBreak: false });

  const chartX = x + 42;
  const chartY = y + 38;
  const chartW = w - 58;
  const chartH = h - 66;
  const maxY = Math.max(2, payload.auditMaxY);

  // Horizontal gridlines & Y ticks
  const ticks = 4;
  for (let t = 0; t <= ticks; t++) {
    const val = (maxY * t) / ticks;
    const gy = chartY + chartH - (chartH * t) / ticks;
    doc
      .strokeColor(t === 0 ? COLORS.border : COLORS.divider)
      .lineWidth(0.6)
      .moveTo(chartX, gy)
      .lineTo(chartX + chartW, gy)
      .stroke();

    const label = val === 0 ? '0' : `${Number(val.toFixed(1))}k`;
    doc
      .fillColor(COLORS.textFaint)
      .font('Helvetica')
      .fontSize(7.2)
      .text(label, x + 8, gy - 4, { width: 28, align: 'right', lineBreak: false });
  }

  // Bars
  const days = payload.auditDays;
  if (days.length > 0) {
    const slotW = chartW / days.length;
    const barW = Math.min(18, Math.max(6, slotW * 0.55));
    days.forEach((d, idx) => {
      const bx = chartX + idx * slotW + (slotW - barW) / 2;
      const foundH = Math.min(chartH, (d.found / maxY) * chartH);
      const missH = Math.min(chartH - foundH, (d.missing / maxY) * chartH);

      if (foundH > 0.5) {
        doc.rect(bx, chartY + chartH - foundH, barW, foundH).fill(COLORS.foundBlue);
      }
      if (missH > 0.5) {
        doc.rect(bx, chartY + chartH - foundH - missH, barW, missH).fill(COLORS.missingRed);
      }

      // X-axis day label
      doc
        .fillColor(COLORS.textFaint)
        .font('Helvetica')
        .fontSize(7.2)
        .text(sanitizeText(d.label), chartX + idx * slotW, chartY + chartH + 6, {
          width: slotW,
          align: 'center',
          lineBreak: false,
        });
    });
  } else {
    doc
      .fillColor(COLORS.textFaint)
      .font('Helvetica')
      .fontSize(9)
      .text('No audit scans recorded in the last 14 days for this scope.', chartX, chartY + chartH / 2 - 6, {
        width: chartW,
        align: 'center',
        lineBreak: false,
      });
  }

  doc.restore();
}

function drawAgingCard(
  doc: PDFKit.PDFDocument,
  payload: DashboardPdfPayload,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawRoundedCard(doc, x, y, w, h);

  doc.save();
  doc
    .fillColor(COLORS.text)
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text('Missing assets by age', x + 14, y + 12, { width: 200, lineBreak: false });

  const totalBadge = payload.missingValueDisplay
    ? `${payload.missingTotal.toLocaleString('en-US')} open | ${payload.missingValueDisplay}`
    : `${payload.missingTotal.toLocaleString('en-US')} open cases`;
  doc
    .fillColor(COLORS.dangerFg)
    .font('Helvetica-Bold')
    .fontSize(8.2)
    .text(sanitizeText(totalBadge), x + w - 180, y + 14, {
      width: 166,
      align: 'right',
      lineBreak: false,
    });

  let ry = y + 42;
  const barX = x + 14;
  const barW = w - 28;
  for (const row of payload.aging) {
    doc
      .fillColor(COLORS.text)
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .text(sanitizeText(row.name), barX, ry, { width: 150, lineBreak: false });

    doc
      .fillColor(COLORS.textMuted)
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .text(sanitizeText(row.value), barX + barW - 80, ry, {
        width: 80,
        align: 'right',
        lineBreak: false,
      });

    // Track
    const pctNum = Math.min(100, Math.max(0, parseFloat(row.pct) || 0));
    doc.roundedRect(barX, ry + 14, barW, 9, 4.5).fill(COLORS.divider);
    if (pctNum > 0) {
      doc.roundedRect(barX, ry + 14, Math.max(8, (barW * pctNum) / 100), 9, 4.5).fill(row.color);
    }

    ry += 35;
  }

  doc.restore();
}

function drawCategoriesCard(
  doc: PDFKit.PDFDocument,
  payload: DashboardPdfPayload,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawRoundedCard(doc, x, y, w, h);

  doc.save();
  doc
    .fillColor(COLORS.text)
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text('Assets by category', x + 14, y + 12, { width: w - 28, lineBreak: false });

  // Pie/Donut chart on left
  const cx = x + 76;
  const cy = y + 108;
  const rOut = 54;
  const rIn = 26;

  const totalCount = payload.categories.reduce((acc, c) => acc + c.count, 0);
  if (totalCount <= 0) {
    drawDonutSegment(doc, cx, cy, rOut, rIn, 0, Math.PI * 2, COLORS.divider);
  } else {
    let angle = -Math.PI / 2;
    for (const c of payload.categories) {
      const sweep = (c.count / totalCount) * Math.PI * 2;
      drawDonutSegment(doc, cx, cy, rOut, rIn, angle, angle + sweep, c.color);
      angle += sweep;
    }
  }

  // Legend on right
  const lx = x + 148;
  const lw = w - 162;
  let ly = y + 40;
  for (const c of payload.categories.slice(0, 6)) {
    doc.circle(lx + 4, ly + 5, 4).fill(c.color);
    doc
      .fillColor(COLORS.text)
      .font('Helvetica-Bold')
      .fontSize(8.3)
      .text(sanitizeText(c.name), lx + 14, ly + 1, {
        width: lw - 88,
        ellipsis: true,
        lineBreak: false,
      });
    doc
      .fillColor(COLORS.textMuted)
      .font('Helvetica')
      .fontSize(8.2)
      .text(sanitizeText(`${c.count.toLocaleString('en-US')} (${c.pct}%)`), lx + lw - 84, ly + 1, {
        width: 84,
        align: 'right',
        lineBreak: false,
      });
    doc
      .strokeColor(COLORS.divider)
      .lineWidth(0.5)
      .moveTo(lx, ly + 16)
      .lineTo(lx + lw, ly + 16)
      .stroke();
    ly += 23;
  }

  doc.restore();
}

function drawHeatmapCard(
  doc: PDFKit.PDFDocument,
  payload: DashboardPdfPayload,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawRoundedCard(doc, x, y, w, h);

  doc.save();
  doc
    .fillColor(COLORS.text)
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text('Audit coverage by branch - Last 12 weeks', x + 14, y + 12, { width: 320, lineBreak: false });

  // Scale legend top-right
  const heatScale = ['#EEF1F6', '#B9E5C8', '#6CC48D', '#2E9E58', '#146C37'];
  const legX = x + w - 154;
  doc
    .fillColor(COLORS.textFaint)
    .font('Helvetica')
    .fontSize(7.5)
    .text('Less', legX, y + 14, { width: 24, lineBreak: false });
  heatScale.forEach((c, i) => {
    doc.roundedRect(legX + 26 + i * 15, y + 12.5, 11, 10, 2).fill(c);
  });
  doc
    .fillColor(COLORS.textFaint)
    .font('Helvetica')
    .fontSize(7.5)
    .text('More', legX + 104, y + 14, { width: 28, lineBreak: false });

  const nameColW = 148;
  const avgColW = 54;
  const cellsX = x + 14 + nameColW;
  const cellsTotalW = w - 28 - nameColW - avgColW;
  const cellGap = 5;
  const cellW = (cellsTotalW - cellGap * 11) / 12;

  // Week header row
  const headerY = y + 32;
  doc
    .fillColor(COLORS.textFaint)
    .font('Helvetica-Bold')
    .fontSize(7.5)
    .text('Branch', x + 14, headerY, { width: nameColW, lineBreak: false });

  for (let wIdx = 0; wIdx < 12; wIdx++) {
    const cx = cellsX + wIdx * (cellW + cellGap);
    doc
      .fillColor(COLORS.textFaint)
      .font('Helvetica-Bold')
      .fontSize(7.2)
      .text(`W${wIdx + 1}`, cx, headerY, { width: cellW, align: 'center', lineBreak: false });
  }
  doc
    .fillColor(COLORS.textFaint)
    .font('Helvetica-Bold')
    .fontSize(7.5)
    .text('Avg', x + w - 14 - avgColW, headerY, { width: avgColW, align: 'right', lineBreak: false });

  // Rows
  const rows = payload.heatmap.slice(0, 6);
  let ry = headerY + 14;
  const rowH = 19;
  for (const b of rows) {
    doc
      .fillColor(COLORS.text)
      .font('Helvetica-Bold')
      .fontSize(8.3)
      .text(sanitizeText(b.name), x + 14, ry + 3, {
        width: nameColW - 8,
        ellipsis: true,
        lineBreak: false,
      });

    b.cells.slice(0, 12).forEach((cell, cIdx) => {
      const cx = cellsX + cIdx * (cellW + cellGap);
      doc.roundedRect(cx, ry, cellW, 14, 3).fill(cell.color);
      doc
        .fillColor(cell.pct >= 60 ? '#FFFFFF' : COLORS.text)
        .font('Helvetica-Bold')
        .fontSize(6.6)
        .text(`${cell.pct}%`, cx, ry + 4, { width: cellW, align: 'center', lineBreak: false });
    });

    doc
      .fillColor(COLORS.text)
      .font('Helvetica-Bold')
      .fontSize(8.3)
      .text(sanitizeText(b.avg), x + w - 14 - avgColW, ry + 3, {
        width: avgColW,
        align: 'right',
        lineBreak: false,
      });

    ry += rowH;
  }

  doc.restore();
}

function drawLiveSessionsCard(
  doc: PDFKit.PDFDocument,
  payload: DashboardPdfPayload,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawRoundedCard(doc, x, y, w, h);

  doc.save();
  doc.circle(x + 19, y + 17, 4).fill('#16A34A');
  doc
    .fillColor(COLORS.text)
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text('Live scan sessions', x + 28, y + 12, { width: 200, lineBreak: false });

  doc
    .fillColor(COLORS.textFaint)
    .font('Helvetica')
    .fontSize(8)
    .text(
      sanitizeText(
        `${payload.shell.handheldsScanning} scanning | ${payload.shell.handheldsOnline}/${payload.shell.handheldsTotal} online`,
      ),
      x + w - 200,
      y + 14,
      { width: 186, align: 'right', lineBreak: false },
    );

  if (payload.liveSessions.length === 0) {
    doc
      .fillColor(COLORS.textFaint)
      .font('Helvetica')
      .fontSize(9)
      .text('No handhelds are actively scanning in the selected branch scope right now.', x + 14, y + 66, {
        width: w - 28,
        align: 'center',
        lineBreak: false,
      });
    doc.restore();
    return;
  }

  let ry = y + 36;
  for (const s of payload.liveSessions.slice(0, 3)) {
    const accent = MODULE_ACCENTS[s.module] ?? COLORS.primary;
    drawRoundedCard(doc, x + 14, ry, w - 28, 32, COLORS.surface, COLORS.divider, 6);

    // Percent pill
    doc.roundedRect(x + 22, ry + 6, 36, 20, 10).fill(accent);
    doc
      .fillColor('#FFFFFF')
      .font('Helvetica-Bold')
      .fontSize(8)
      .text(`${s.percent}%`, x + 22, ry + 12, { width: 36, align: 'center', lineBreak: false });

    doc
      .fillColor(COLORS.text)
      .font('Helvetica-Bold')
      .fontSize(8.5)
      .text(sanitizeText(s.place), x + 66, ry + 5, {
        width: w - 146,
        ellipsis: true,
        lineBreak: false,
      });
    doc
      .fillColor(COLORS.textFaint)
      .font('Helvetica')
      .fontSize(7.5)
      .text(sanitizeText(s.meta), x + 66, ry + 18, {
        width: w - 146,
        ellipsis: true,
        lineBreak: false,
      });

    // Kind badge
    doc.roundedRect(x + w - 72, ry + 8, 50, 16, 8).fill('#FFFFFF').stroke(COLORS.border);
    doc
      .fillColor(COLORS.textMuted)
      .font('Helvetica-Bold')
      .fontSize(7.2)
      .text(sanitizeText(s.kind), x + w - 72, ry + 12.5, {
        width: 50,
        align: 'center',
        lineBreak: false,
      });

    ry += 36;
  }

  doc.restore();
}

function drawDueSoonCard(
  doc: PDFKit.PDFDocument,
  payload: DashboardPdfPayload,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawRoundedCard(doc, x, y, w, h);

  doc.save();
  doc
    .fillColor(COLORS.text)
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text('Due soon & action queue', x + 14, y + 12, { width: w - 28, lineBreak: false });

  const tileGap = 10;
  const tileW = (w - 28 - tileGap) / 2;
  const tileH = 44;

  payload.dueSoon.slice(0, 4).forEach((item, idx) => {
    const col = idx % 2;
    const row = Math.floor(idx / 2);
    const tx = x + 14 + col * (tileW + tileGap);
    const ty = y + 36 + row * (tileH + 10);
    const accent = MODULE_ACCENTS[item.module] ?? COLORS.primary;

    drawRoundedCard(doc, tx, ty, tileW, tileH, COLORS.surface, COLORS.divider, 6);
    doc.rect(tx, ty + 6, 3, tileH - 12).fill(accent);

    doc
      .fillColor(COLORS.text)
      .font('Helvetica-Bold')
      .fontSize(14)
      .text(sanitizeText(item.n), tx + 11, ty + 6, { width: tileW - 18, lineBreak: false });
    doc
      .fillColor(COLORS.textMuted)
      .font('Helvetica')
      .fontSize(7.6)
      .text(sanitizeText(item.name), tx + 11, ty + 25, {
        width: tileW - 18,
        ellipsis: true,
        lineBreak: false,
      });
  });

  doc.restore();
}

function drawGlCard(
  doc: PDFKit.PDFDocument,
  glValues: NonNullable<DashboardPdfPayload['glValues']>,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawRoundedCard(doc, x, y, w, h);

  doc.save();
  doc
    .fillColor(COLORS.text)
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text('Value by GL account (Finance)', x + 14, y + 12, { width: w - 28, lineBreak: false });

  let ry = y + 34;
  const barX = x + 14;
  const barW = w - 28;
  for (const row of glValues.slice(0, 4)) {
    doc
      .fillColor(COLORS.text)
      .font('Helvetica-Bold')
      .fontSize(8)
      .text(sanitizeText(row.name), barX, ry, {
        width: barW - 86,
        ellipsis: true,
        lineBreak: false,
      });
    doc
      .fillColor(COLORS.textMuted)
      .font('Helvetica-Bold')
      .fontSize(8)
      .text(sanitizeText(row.display), barX + barW - 84, ry, {
        width: 84,
        align: 'right',
        lineBreak: false,
      });

    const pctNum = Math.min(100, Math.max(0, parseFloat(row.pct) || 0));
    doc.roundedRect(barX, ry + 12, barW, 7, 3.5).fill(COLORS.divider);
    if (pctNum > 0) {
      doc.roundedRect(barX, ry + 12, Math.max(8, (barW * pctNum) / 100), 7, 3.5).fill('#CA8A04');
    }
    ry += 26;
  }

  doc.restore();
}

function drawRecentActivityCard(
  doc: PDFKit.PDFDocument,
  payload: DashboardPdfPayload,
  x: number,
  y: number,
  w: number,
  h: number,
) {
  drawRoundedCard(doc, x, y, w, h);

  doc.save();
  doc
    .fillColor(COLORS.text)
    .font('Helvetica-Bold')
    .fontSize(10.5)
    .text('Recent activity', x + 14, y + 12, { width: w - 28, lineBreak: false });

  if (payload.recentActivity.length === 0) {
    doc
      .fillColor(COLORS.textFaint)
      .font('Helvetica')
      .fontSize(9)
      .text('No recent activity logged for this branch scope.', x + 14, y + 62, {
        width: w - 28,
        align: 'center',
        lineBreak: false,
      });
    doc.restore();
    return;
  }

  let ry = y + 34;
  for (const item of payload.recentActivity.slice(0, 5)) {
    const accent = MODULE_ACCENTS[item.module] ?? '#475569';
    doc.circle(x + 19, ry + 5, 3).fill(accent);
    doc
      .fillColor(COLORS.text)
      .font('Helvetica')
      .fontSize(8)
      .text(sanitizeText(item.text), x + 28, ry + 1, {
        width: w - 160,
        ellipsis: true,
        lineBreak: false,
      });
    doc
      .fillColor(COLORS.textFaint)
      .font('Helvetica')
      .fontSize(7.4)
      .text(sanitizeText(item.when), x + w - 130, ry + 1, {
        width: 116,
        align: 'right',
        ellipsis: true,
        lineBreak: false,
      });
    doc
      .strokeColor(COLORS.divider)
      .lineWidth(0.5)
      .moveTo(x + 14, ry + 16)
      .lineTo(x + w - 14, ry + 16)
      .stroke();
    ry += 21;
  }

  doc.restore();
}

export async function generateDashboardPdf(payload: DashboardPdfPayload): Promise<Buffer> {
  return new Promise<Buffer>((resolve, reject) => {
    const doc = new PDFDocument({
      size: [PAGE_W, PAGE_H],
      margin: 0,
      bufferPages: true,
      info: {
        Title: `RFIDAMS Dashboard Summary - ${sanitizeText(payload.scopeLabel)}`,
        Author: sanitizeText(payload.generatedBy),
        Subject: 'RFID Asset Management Live Dashboard Report',
        Creator: 'RFIDAMS Web Admin',
      },
    });

    const chunks: Buffer[] = [];
    doc.on('data', (chunk: Buffer) => chunks.push(chunk));
    doc.on('end', () => resolve(Buffer.concat(chunks)));
    doc.on('error', reject);

    const logoWhitePath = !payload.hasTemplate ? resolveBrandingAsset('adeeb-mark-white.png') : null;

    // ---- PAGE 1: Executive KPIs & Analytics ----
    if (!payload.hasTemplate) {
      doc.rect(0, 0, PAGE_W, PAGE_H).fill(COLORS.surface);
    }
    drawHeader(doc, payload, 'Dashboard Executive Summary - Overview & Analytics', logoWhitePath);

    // Row 1: 6 KPI Cards in Single Row (y = 68..146)
    drawKpiRow(doc, payload.kpis, 68);

    // Row 2: Tagging Progress (left) + Audit Activity 14-day (right) (y = 158..348)
    const row2Gap = 12;
    const tagW = 316;
    const auditW = CONTENT_W - tagW - row2Gap;
    drawTaggingCard(doc, payload, MARGIN_X, 158, tagW, 190);
    drawAudit14Card(doc, payload, MARGIN_X + tagW + row2Gap, 158, auditW, 190);

    // Row 3: Missing by Age (left) + Assets by Category (right) (y = 360..552)
    const row3Gap = 12;
    const halfW = (CONTENT_W - row3Gap) / 2;
    drawAgingCard(doc, payload, MARGIN_X, 360, halfW, 192);
    drawCategoriesCard(doc, payload, MARGIN_X + halfW + row3Gap, 360, halfW, 192);

    // ---- PAGE 2: Branch Coverage, Live Operations & Governance ----
    doc.addPage({ size: [PAGE_W, PAGE_H], margin: 0 });
    if (!payload.hasTemplate) {
      doc.rect(0, 0, PAGE_W, PAGE_H).fill(COLORS.surface);
    }
    drawHeader(doc, payload, 'Dashboard Executive Summary - Coverage, Operations & Activity', logoWhitePath);

    // Row 1: 12-week Branch Heatmap (y = 68..236)
    drawHeatmapCard(doc, payload, MARGIN_X, 68, CONTENT_W, 168);

    // Row 2: Live Scan Sessions + Due Soon (y = 248..396)
    const liveW = 428;
    const dueW = CONTENT_W - liveW - 12;
    drawLiveSessionsCard(doc, payload, MARGIN_X, 248, liveW, 148);
    drawDueSoonCard(doc, payload, MARGIN_X + liveW + 12, 248, dueW, 148);

    // Row 3: GL Book Values (if permitted & requested) + Recent Activity (y = 408..552)
    if (payload.includeGl && payload.glValues && payload.glValues.length > 0) {
      drawGlCard(doc, payload.glValues, MARGIN_X, 408, halfW, 144);
      drawRecentActivityCard(doc, payload, MARGIN_X + halfW + 12, 408, halfW, 144);
    } else {
      drawRecentActivityCard(doc, payload, MARGIN_X, 408, CONTENT_W, 144);
    }

    // Stamp consistent footers on all buffered pages
    const range = doc.bufferedPageRange();
    for (let i = 0; i < range.count; i++) {
      doc.switchToPage(range.start + i);
      drawFooter(doc, i + 1, range.count, payload);
    }

    doc.end();
  });
}
