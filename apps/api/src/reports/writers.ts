import { createWriteStream } from 'node:fs';
import { writeFile } from 'node:fs/promises';
import { createRequire } from 'node:module';
import { once } from 'node:events';
import { finished } from 'node:stream/promises';
import ExcelJS from 'exceljs';
import PDFDocument from 'pdfkit';
import { toCsvRow } from '../lib/csv.js';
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
  type CompanyPdfBranding,
} from '../lib/pdf-template.js';
import type { Chart, Column, Kpi, Row, Table } from './types.js';

/** Turns one report result into a CSV, Excel or PDF file. Rows arrive in batches, so size does not matter to memory. */

export interface ReportDocument {
  title: string;
  company: string;
  currency: string;
  /** "Period: November 2026", "Branches: All" … */
  about: string[];
  generatedBy: string;
  generatedAt: string;
  kpis: Kpi[];
  notes: string[];
  charts: Chart[];
  tables: Table[];
  list?: { title: string; columns: Column[]; read(onRows: (rows: Row[]) => Promise<void>, max?: number): Promise<number> };
}

export const PDF_ROW_LIMIT = 2000;
const SHEET_ROW_LIMIT = 1_000_000;
// Adeeb Group teal palette for one or two series, and a colour-blind safe set for more
const PAIR = [ADEEB_PRIMARY, ADEEB_DARK];
const SET = [ADEEB_PRIMARY, '#0284C7', '#D97706', '#0D9488', '#7C3AED', '#65A30D'];

const isNumeric = (c: Column) => c.type === 'int' || c.type === 'num' || c.type === 'pct' || c.type === 'money';

export function formatValue(value: unknown, type: Column['type'], currency: string): string {
  if (value === null || value === undefined || value === '') return '—';
  if (typeof value !== 'number') return String(value);
  if (type === 'money') return `${currency} ${value.toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
  if (type === 'pct') return `${value.toLocaleString('en-US', { maximumFractionDigits: 1 })}%`;
  return value.toLocaleString('en-US', { maximumFractionDigits: 2 });
}

const heading = (c: Column, currency: string) => (c.type === 'money' ? `${c.label} (${currency})` : c.type === 'pct' && !c.label.includes('%') ? `${c.label} %` : c.label);
const raw = (v: unknown) => (v === null || v === undefined ? '' : typeof v === 'number' ? v : String(v));

// ---------------------------------------------------------------------------
// CSV: one header row and the data rows
// ---------------------------------------------------------------------------
export async function writeCsv(file: string, doc: ReportDocument): Promise<number> {
  const out = createWriteStream(file, { encoding: 'utf8' });
  const write = async (text: string) => {
    if (!out.write(text)) await once(out, 'drain');
  };
  const line = (columns: Column[], row: Row) => toCsvRow(columns.map((c) => raw(row[c.key])));
  const header = (columns: Column[]) => toCsvRow(columns.map((c) => heading(c, doc.currency)));
  let count = 0;
  await write('﻿');
  if (doc.list) {
    const { columns } = doc.list;
    await write(`${header(columns)}\r\n`);
    count = await doc.list.read(async (rows) => write(`${rows.map((r) => line(columns, r)).join('\r\n')}\r\n`));
  } else {
    for (const [i, t] of doc.tables.entries()) {
      // Several sections each get their own title and header
      if (doc.tables.length > 1) await write(`${i ? '\r\n' : ''}${toCsvRow([t.title])}\r\n`);
      await write(`${header(t.columns)}\r\n`);
      for (const r of [...t.rows, ...(t.total ? [t.total] : [])]) await write(`${line(t.columns, r)}\r\n`);
      count += t.rows.length;
    }
  }
  out.end();
  await finished(out);
  return count;
}

// ---------------------------------------------------------------------------
// Excel. Every text value is written as a string cell, never as a formula.
// ---------------------------------------------------------------------------
export async function writeXlsx(file: string, doc: ReportDocument, includeChart: boolean): Promise<number> {
  const book = new ExcelJS.stream.xlsx.WorkbookWriter({ filename: file, useStyles: true });
  book.creator = doc.generatedBy;
  const widths = (columns: Column[]) => columns.map((c) => ({ width: Math.min(48, Math.max(c.label.length + 6, isNumeric(c) ? 16 : c.type ? 18 : 24)) }));
  const format = (c: Column) => (c.type === 'money' ? '#,##0.00' : c.type === 'int' ? '#,##0' : c.type === 'pct' || c.type === 'num' ? '#,##0.##' : undefined);
  const cells = (columns: Column[], r: Row) => columns.map((c) => raw(r[c.key]));
  let count = 0;

  const style = (row: ExcelJS.Row, columns: Column[]) => {
    columns.forEach((c, i) => {
      const f = format(c);
      if (f) row.getCell(i + 1).numFmt = f;
    });
  };
  const headRow = (ws: ExcelJS.Worksheet, columns: Column[]) => {
    const row = ws.addRow(columns.map((c) => heading(c, doc.currency)));
    row.font = { bold: true };
    row.commit();
  };

  if (!doc.list || doc.tables.length > 0 || doc.kpis.length > 0) {
    const ws = book.addWorksheet('Summary');
    const columnCount = Math.max(2, ...doc.tables.map((t) => t.columns.length));
    ws.columns = Array.from({ length: columnCount }, (_, i) => ({ width: i === 0 ? 34 : 20 }));
    let at = 0;
    const add = (values: unknown[], bold = false) => {
      const row = ws.addRow(values);
      if (bold) row.font = { bold: true };
      at++;
      return row;
    };
    add([doc.title], true).commit();
    for (const k of doc.kpis) add([k.label, raw(k.value)]).commit();
    for (const n of doc.notes) add([n]).commit();
    for (const t of doc.tables) {
      add([]).commit();
      add([t.title], true).commit();
      add(t.columns.map((c) => heading(c, doc.currency)), true).commit();
      const first = at + 1;
      for (const r of t.rows) {
        const row = add(cells(t.columns, r));
        style(row, t.columns);
        row.commit();
      }
      const last = at;
      if (t.total) {
        const row = add(cells(t.columns, t.total), true);
        style(row, t.columns);
        row.commit();
      }
      // In place of a drawn chart: bars inside the charted cells
      const charted = new Set(doc.charts.flatMap((c) => c.series.map((s) => s.key)));
      if (includeChart && last >= first) {
        t.columns.forEach((c, i) => {
          if (!charted.has(c.key)) return;
          const col = ws.getColumn(i + 1).letter;
          ws.addConditionalFormatting({
            ref: `${col}${first}:${col}${last}`,
            rules: [{ type: 'dataBar', priority: 1, cfvo: [{ type: 'num', value: 0 }, { type: 'max' }], color: { argb: 'FFDB2777' } } as unknown as ExcelJS.ConditionalFormattingRule],
          });
        });
      }
      count += t.rows.length;
    }
    ws.commit();
  }

  if (doc.list) {
    const { columns, title } = doc.list;
    let sheet = 0;
    let inSheet = 0;
    let ws: ExcelJS.Worksheet;
    const open = () => {
      sheet++;
      ws = book.addWorksheet(`${title.slice(0, 25)}${sheet > 1 ? ` ${sheet}` : ''}`, { views: [{ state: 'frozen', ySplit: 1 }] });
      ws.columns = widths(columns);
      headRow(ws, columns);
      inSheet = 0;
    };
    open();
    count = await doc.list.read(async (rows) => {
      for (const r of rows) {
        if (inSheet >= SHEET_ROW_LIMIT) {
          ws.commit();
          open();
        }
        const row = ws.addRow(cells(columns, r));
        style(row, columns);
        row.commit();
        inSheet++;
      }
    });
    ws!.commit();
  }

  const about = book.addWorksheet('About');
  about.columns = [{ width: 90 }];
  for (const text of [doc.title, doc.company, ...doc.about, `Generated by ${doc.generatedBy} on ${doc.generatedAt}`, `Money values in ${doc.currency}`]) about.addRow([text]).commit();
  about.commit();
  await book.commit();
  return count;
}

// ---------------------------------------------------------------------------
// PDF: landscape A4 with the chart drawn as vectors
// ---------------------------------------------------------------------------
const require = createRequire(import.meta.url);
const FONT = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans.ttf');
const BOLD = require.resolve('dejavu-fonts-ttf/ttf/DejaVuSans-Bold.ttf');
const INK = ADEEB_DARK;
const MUTED = '#3E5C5E';
const LINE = '#D5E6E7';
const MARGIN = 36;

type Pdf = PDFKit.PDFDocument;
const bottom = (pdf: Pdf) => pdf.page.height - Math.max(MARGIN + 18, pdf.page.margins.bottom + 12);
const width = (pdf: Pdf) => pdf.page.width - MARGIN * 2;
const one = (pdf: Pdf, text: string, x: number, y: number, w: number, align: 'left' | 'right' | 'center' = 'left') =>
  pdf.text(text, x, y, { width: w, height: pdf.currentLineHeight(), ellipsis: true, lineBreak: false, align });

function room(pdf: Pdf, needed: number) {
  if (pdf.y + needed <= bottom(pdf)) return false;
  pdf.addPage();
  return true;
}

function drawChart(pdf: Pdf, chart: Chart, currency: string) {
  const PALETTE = chart.type !== 'donut' && chart.series.length <= 2 ? PAIR : SET;
  const height = 190;
  room(pdf, height + 40);
  const left = MARGIN;
  const top = pdf.y;
  pdf.font(BOLD).fontSize(10).fillColor(INK);
  one(pdf, chart.title, left, top, width(pdf));
  const data = chart.data.slice(0, chart.type === 'line' || chart.type === 'stacked' || chart.type === 'bar' ? 24 : 12);
  const label = (r: Row) => String(r[chart.x] ?? '');
  const value = (r: Row, k: string) => Math.max(0, Number(r[k] ?? 0));
  const short = (n: number) => (chart.unit === 'pct' ? `${Math.round(n)}%` : n >= 1e6 ? `${(n / 1e6).toFixed(1)}M` : n >= 1e3 ? `${(n / 1e3).toFixed(1)}K` : String(Math.round(n * 10) / 10));

  // Legend
  let lx = left;
  pdf.font(FONT).fontSize(8);
  if (chart.type !== 'donut') {
    chart.series.forEach((s, i) => {
      pdf.rect(lx, top + 17, 7, 7).fill(PALETTE[i % PALETTE.length]);
      pdf.fillColor(MUTED).text(s.label, lx + 10, top + 16, { lineBreak: false });
      lx += 24 + pdf.widthOfString(s.label);
    });
  }
  const y0 = top + 32;
  const h = height - 48;

  if (data.length === 0) {
    pdf.fillColor(MUTED).text('No data for these filters.', left, y0 + 20, { lineBreak: false });
    pdf.y = y0 + 50;
    return;
  }

  if (chart.type === 'donut') {
    const key = chart.series[0].key;
    const total = data.reduce((n, r) => n + value(r, key), 0) || 1;
    const cx = left + h / 2 + 10;
    const cy = y0 + h / 2;
    let angle = -Math.PI / 2;
    data.forEach((r, i) => {
      const sweep = Math.min((value(r, key) / total) * Math.PI * 2, Math.PI * 1.9999);
      const point = (radius: number, a: number) => `${cx + radius * Math.cos(a)} ${cy + radius * Math.sin(a)}`;
      const [ro, ri, large] = [h / 2, h / 4, sweep > Math.PI ? 1 : 0];
      pdf.path(`M ${point(ro, angle)} A ${ro} ${ro} 0 ${large} 1 ${point(ro, angle + sweep)} L ${point(ri, angle + sweep)} A ${ri} ${ri} 0 ${large} 0 ${point(ri, angle)} Z`).fill(PALETTE[i % PALETTE.length]);
      angle += sweep;
      pdf.rect(left + h + 40, y0 + i * 16 + 1, 8, 8).fill(PALETTE[i % PALETTE.length]);
      pdf.fillColor(INK);
      one(pdf, `${label(r)} · ${formatValue(value(r, key), chart.unit, currency)} (${Math.round((100 * value(r, key)) / total)}%)`, left + h + 54, y0 + i * 16, 340);
    });
  } else if (chart.type === 'hbar') {
    const key = chart.series[0].key;
    const max = Math.max(...data.map((r) => value(r, key)), 1);
    const step = Math.min(18, h / data.length);
    data.forEach((r, i) => {
      const y = y0 + i * step;
      pdf.fontSize(8).fillColor(MUTED);
      one(pdf, label(r), left, y + 2, 170);
      const w = (value(r, key) / max) * (width(pdf) - 280);
      pdf.rect(left + 176, y + 2, Math.max(w, 0.5), step - 5).fill(PALETTE[0]);
      pdf.fillColor(INK);
      one(pdf, formatValue(value(r, key), chart.unit, currency), left + 182 + w, y + 2, 100);
    });
  } else {
    const keys = chart.series.map((s) => s.key);
    const max =
      chart.unit === 'pct' ? 100 : Math.max(...data.map((r) => (chart.type === 'stacked' ? keys.reduce((n, k) => n + value(r, k), 0) : Math.max(...keys.map((k) => value(r, k))))), 1);
    const x0 = left + 40;
    const w = width(pdf) - 40;
    const slot = w / data.length;
    const yOf = (v: number) => y0 + h - (v / max) * h;
    pdf.fontSize(7);
    for (const f of [0, 0.5, 1]) {
      pdf.moveTo(x0, yOf(max * f)).lineTo(x0 + w, yOf(max * f)).lineWidth(0.5).stroke(LINE);
      pdf.fillColor(MUTED);
      one(pdf, short(max * f), left, yOf(max * f) - 4, 34, 'right');
    }
    if (chart.type === 'line') {
      keys.forEach((k, s) => {
        data.forEach((r, i) => {
          const [x, y] = [x0 + slot * i + slot / 2, yOf(value(r, k))];
          if (i === 0) pdf.moveTo(x, y);
          else pdf.lineTo(x, y);
        });
        pdf.lineWidth(1.5).stroke(PALETTE[s % PALETTE.length]);
        data.forEach((r, i) => pdf.circle(x0 + slot * i + slot / 2, yOf(value(r, k)), 2).fill(PALETTE[s % PALETTE.length]));
      });
    } else {
      const bar = Math.min(26, (slot * 0.7) / (chart.type === 'stacked' ? 1 : keys.length));
      data.forEach((r, i) => {
        let stack = 0;
        keys.forEach((k, s) => {
          const v = value(r, k);
          const x = chart.type === 'stacked' ? x0 + slot * i + (slot - bar) / 2 : x0 + slot * i + (slot - bar * keys.length) / 2 + s * bar;
          const yTop = yOf(stack + v);
          if (v > 0) pdf.rect(x, yTop, bar - 1, yOf(stack) - yTop).fill(PALETTE[s % PALETTE.length]);
          if (chart.type === 'stacked') stack += v;
        });
      });
    }
    pdf.fontSize(7).fillColor(MUTED);
    const every = Math.ceil(data.length / 12);
    data.forEach((r, i) => {
      if (i % every === 0) one(pdf, label(r), x0 + slot * i, y0 + h + 4, slot * every, 'center');
    });
  }
  pdf.y = top + height + 6;
}

/** Draws a table, repeating its heading on every page. Returns a function that adds rows. */
function tableWriter(pdf: Pdf, title: string, columns: Column[], currency: string) {
  const weight = columns.map((c) => (isNumeric(c) ? 1 : c.type === 'date' ? 0.9 : c.type === 'status' ? 1 : 1.5));
  const sumWeight = weight.reduce((a, b) => a + b, 0);
  const widths = weight.map((w) => (w / sumWeight) * width(pdf));
  const ROW = 15;
  const line = (values: string[], bold: boolean, fill?: string, textColor = INK) => {
    const y = pdf.y;
    if (fill) pdf.rect(MARGIN, y - 2, width(pdf), ROW).fill(fill);
    pdf.font(bold ? BOLD : FONT).fontSize(7.5).fillColor(textColor);
    let x = MARGIN;
    values.forEach((v, i) => {
      one(pdf, v, x + 3, y + 1, widths[i] - 6, isNumeric(columns[i]) ? 'right' : 'left');
      x += widths[i];
    });
    pdf.moveTo(MARGIN, y + ROW - 2).lineTo(MARGIN + width(pdf), y + ROW - 2).lineWidth(0.35).stroke(LINE);
    pdf.y = y + ROW;
  };
  const head = () => line(columns.map((c) => c.label), true, ADEEB_DARK, '#FFFFFF');
  room(pdf, 52);
  pdf.font(BOLD).fontSize(10).fillColor(INK).text(title, MARGIN, pdf.y + 4);
  pdf.y += 4;
  head();
  let rowIdx = 0;
  return (row: Row, total = false) => {
    if (room(pdf, ROW)) head();
    const bg = total ? ADEEB_TINT : rowIdx % 2 === 1 ? ADEEB_TINT_SOFT : undefined;
    rowIdx++;
    line(
      columns.map((c) => formatValue(row[c.key], c.type, currency)),
      total,
      bg,
    );
  };
}

export async function writePdf(file: string, doc: ReportDocument, includeChart: boolean, branding?: CompanyPdfBranding | null): Promise<number> {
  const hasTemplate = Boolean(branding?.templateBuffer);
  const brand = branding?.primaryColour || ADEEB_PRIMARY;
  const logoWhitePath = !hasTemplate ? resolveBrandingAsset('adeeb-mark-white.png') : null;
  const topMargin = hasTemplate ? 88 : MARGIN;
  const bottomMargin = hasTemplate ? 58 : MARGIN;

  const pdf = new PDFDocument({
    size: 'A4',
    layout: 'landscape',
    margins: { top: topMargin, bottom: bottomMargin, left: MARGIN, right: MARGIN },
    bufferPages: true,
    info: { Title: doc.title, Author: doc.generatedBy },
  });
  const chunks: Buffer[] = [];
  const collectDone = new Promise<Buffer>((resolve, reject) => {
    pdf.on('data', (c: Buffer) => chunks.push(c));
    pdf.on('end', () => resolve(Buffer.concat(chunks)));
    pdf.on('error', reject);
  });

  if (!hasTemplate) {
    pdf.save();
    pdf.roundedRect(MARGIN, topMargin, width(pdf), 50, 8).fill(ADEEB_DARK);
    pdf.rect(MARGIN, topMargin, 6, 50).fill(brand);
    let titleX = MARGIN + 16;
    if (logoWhitePath) {
      pdf.image(logoWhitePath, MARGIN + 14, topMargin + 8, { fit: [34, 34] });
      titleX = MARGIN + 56;
    }
    const titleW = MARGIN + width(pdf) - titleX - 14;
    pdf.font(BOLD).fontSize(15).fillColor('#FFFFFF').text(doc.title, titleX, topMargin + 10, { width: titleW, lineBreak: false });
    pdf.font(FONT).fontSize(8.5).fillColor(ADEEB_SUBTITLE_ON_DARK).text([doc.company, ...doc.about].join('   ·   '), titleX, topMargin + 30, { width: titleW, ellipsis: true, lineBreak: false });
    pdf.restore();
    pdf.y = topMargin + 60;
  } else {
    pdf.font(BOLD).fontSize(15).fillColor(INK).text(doc.title, MARGIN, topMargin);
    pdf.font(FONT).fontSize(8.5).fillColor(MUTED).text([doc.company, ...doc.about].join('   ·   '));
    pdf.y += 10;
  }

  if (doc.kpis.length > 0) {
    const w = (width(pdf) - (doc.kpis.length - 1) * 8) / doc.kpis.length;
    const y = pdf.y;
    const KPI_COLORS = [brand, '#15803D', '#0369A1', '#B45309', '#6D28D9', '#B91C1C'];
    doc.kpis.forEach((k, i) => {
      const x = MARGIN + i * (w + 8);
      const accent = KPI_COLORS[i % KPI_COLORS.length]!;
      pdf.save();
      pdf.roundedRect(x, y, w, 46, 6).fill(ADEEB_TINT_SOFT).strokeColor(ADEEB_BORDER).lineWidth(0.8).stroke();
      pdf.rect(x, y, w, 3).fill(accent);
      pdf.font(BOLD).fontSize(7).fillColor(MUTED);
      one(pdf, k.label.toUpperCase(), x + 8, y + 9, w - 16);
      pdf.font(BOLD).fontSize(13).fillColor(INK);
      one(pdf, formatValue(k.value, k.type, doc.currency), x + 8, y + 23, w - 16);
      pdf.restore();
    });
    pdf.y = y + 58;
  }
  for (const n of doc.notes) {
    pdf.font(FONT).fontSize(8).fillColor(MUTED).text(n, MARGIN, pdf.y, { width: width(pdf) });
    pdf.y += 6;
  }
  if (includeChart) for (const chart of doc.charts) drawChart(pdf, chart, doc.currency);

  let count = 0;
  for (const t of doc.tables) {
    const add = tableWriter(pdf, t.title, t.columns, doc.currency);
    for (const r of t.rows.slice(0, PDF_ROW_LIMIT)) add(r);
    if (t.total) add(t.total, true);
    if (t.rows.length === 0) add({});
    if (t.rows.length > PDF_ROW_LIMIT || t.truncated) pdf.font(FONT).fontSize(8).fillColor('#A61B1B').text(`Only the first rows are shown. Export to Excel or CSV for all of them.`, MARGIN, pdf.y + 4);
    count += t.rows.length;
    pdf.y += 10;
  }

  if (doc.list) {
    const add = tableWriter(pdf, doc.list.title, doc.list.columns, doc.currency);
    let shown = 0;
    const read = await doc.list.read(async (rows) => {
      for (const r of rows) {
        if (shown < PDF_ROW_LIMIT) {
          add(r);
          shown++;
        }
      }
    }, PDF_ROW_LIMIT + 1);
    if (read === 0) add({});
    if (read > PDF_ROW_LIMIT) pdf.font(FONT).fontSize(8).fillColor('#A61B1B').text(`Only the first ${PDF_ROW_LIMIT.toLocaleString('en-US')} rows are printed. Export to Excel or CSV for all of them.`, MARGIN, pdf.y + 4);
    count = shown;
  }

  const pages = pdf.bufferedPageRange();
  for (let i = 0; i < pages.count; i++) {
    pdf.switchToPage(i);
    pdf.page.margins.bottom = 0;
    const fy = hasTemplate ? pdf.page.height - 22 : pdf.page.height - 26;
    pdf.font(FONT).fontSize(7.5).fillColor(MUTED);
    if (!hasTemplate) {
      one(pdf, `${ADEEB_FOOTER_BRAND}  ·  Generated by ${doc.generatedBy} on ${doc.generatedAt}`, MARGIN, fy, width(pdf) - 130);
    }
    one(pdf, `Page ${i + 1} of ${pages.count}`, pdf.page.width - MARGIN - 120, fy, 120, 'right');
  }
  pdf.end();
  const rawBuf = await collectDone;
  const finalBuf = branding?.templateBuffer ? await applyCompanyPdfTemplate(rawBuf, branding.templateBuffer) : rawBuf;
  await writeFile(file, finalBuf);
  return count;
}
