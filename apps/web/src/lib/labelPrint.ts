import { code128, qrSvg } from './codes';

export interface PrintableLabel { name: string; code: string; qrValue: string; location: string; epc: string | null; widthMm: number; heightMm: number; encodesEpc: boolean }

const esc = (v: string) => v.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]!));

/** The label at its true size in millimetres, as a page that prints exactly one label. */
export function labelHtml(l: PrintableLabel): string {
  const qr = qrSvg(l.qrValue || l.code);
  const bc = code128(l.code);
  const pad = Math.max(1.5, Math.min(3, l.heightMm * 0.08));
  const qrMm = Math.min(l.heightMm - pad * 2, l.widthMm * 0.42);
  const base = Math.max(2.2, Math.min(4, l.heightMm * 0.13));
  return `<!doctype html><html><head><meta charset="utf-8"><title>Label ${esc(l.code)}</title><style>
@page{size:${l.widthMm}mm ${l.heightMm}mm;margin:0}
*{box-sizing:border-box}html,body{margin:0;padding:0;background:#fff}
body{width:${l.widthMm}mm;height:${l.heightMm}mm;font-family:Arial,Helvetica,sans-serif;color:#000}
.l{width:100%;height:100%;padding:${pad}mm;display:flex;gap:${pad}mm;overflow:hidden}
.t{flex:1;min-width:0;display:flex;flex-direction:column;justify-content:space-between}
.n{font-weight:700;font-size:${base * 1.15}mm;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.s{font-size:${base * 0.8}mm;color:#222;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}
.c{font-weight:700;font-size:${base}mm;letter-spacing:.08em}
.q{display:flex;flex-direction:column;align-items:center;justify-content:space-between}
.r{font-size:${base * 0.7}mm;font-weight:700}
svg{display:block}
</style></head><body><div class="l"><div class="t">
<div class="n">${esc(l.name)}</div><div class="s">${esc(l.location)}</div>
<svg viewBox="0 0 ${bc.width} 10" preserveAspectRatio="none" style="width:100%;height:${Math.max(4, l.heightMm * 0.25)}mm" shape-rendering="crispEdges">${bc.bars.map((b) => `<rect x="${b.x}" y="0" width="${b.w}" height="10"/>`).join('')}</svg>
<div class="c">${esc(l.code)}</div></div>
<div class="q"><svg viewBox="-2 -2 ${qr.size + 4} ${qr.size + 4}" width="${qrMm}mm" height="${qrMm}mm" shape-rendering="crispEdges"><rect x="-2" y="-2" width="${qr.size + 4}" height="${qr.size + 4}" fill="#fff"/><path d="${qr.path}"/></svg>
${l.encodesEpc ? '<div class="r">RFID</div>' : ''}</div></div></body></html>`;
}

/** Opens the browser's print window for the label, using a hidden frame so no pop-up is needed. */
export function printLabel(l: PrintableLabel): Promise<void> {
  return new Promise((resolve) => {
    const frame = document.createElement('iframe');
    frame.setAttribute('aria-hidden', 'true');
    frame.style.cssText = 'position:fixed;right:0;bottom:0;width:0;height:0;border:0';
    frame.srcdoc = labelHtml(l);
    frame.onload = () => {
      const w = frame.contentWindow!;
      w.onafterprint = () => { frame.remove(); resolve(); };
      w.focus();
      w.print();
      // Some browsers never report the end of printing, so tidy up anyway
      setTimeout(() => { frame.remove(); resolve(); }, 60_000);
    };
    document.body.appendChild(frame);
  });
}

export function saveText(name: string, text: string) {
  const href = URL.createObjectURL(new Blob([text], { type: 'text/plain' }));
  const a = document.createElement('a');
  a.href = href;
  a.download = name;
  a.click();
  URL.revokeObjectURL(href);
}
