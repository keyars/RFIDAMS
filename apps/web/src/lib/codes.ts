import QRCode from 'qrcode';
// jsbarcode ships no types for its encoders; this one turns text into 1s and 0s for Code 128
// @ts-expect-error no type declarations
import CODE128 from 'jsbarcode/src/barcodes/CODE128/CODE128_AUTO.js';

/** A real QR code as one SVG path (one unit per module) plus its size in modules, so it can be scanned. */
export function qrSvg(value: string): { path: string; size: number } {
  const qr = QRCode.create(value || ' ', { errorCorrectionLevel: 'M' });
  const size = qr.modules.size;
  const parts: string[] = [];
  for (let y = 0; y < size; y++) {
    let x = 0;
    while (x < size) {
      if (!qr.modules.get(x, y)) { x += 1; continue; }
      let run = 1;
      while (x + run < size && qr.modules.get(x + run, y)) run += 1;
      parts.push(`M${x} ${y}h${run}v1h-${run}z`);
      x += run;
    }
  }
  return { path: parts.join(''), size };
}

/** A real Code 128 barcode as bars (module units) and its total width in modules. */
export function code128(value: string): { bars: Array<{ x: number; w: number }>; width: number } {
  const bits: string = new CODE128(value || ' ', {}).encode().data;
  const bars: Array<{ x: number; w: number }> = [];
  let i = 0;
  while (i < bits.length) {
    if (bits[i] !== '1') { i += 1; continue; }
    let run = 1;
    while (i + run < bits.length && bits[i + run] === '1') run += 1;
    bars.push({ x: i, w: run });
    i += run;
  }
  return { bars, width: bits.length };
}
