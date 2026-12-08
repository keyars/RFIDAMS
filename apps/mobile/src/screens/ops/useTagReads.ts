import { useCallback, useEffect, useRef, useState } from 'react';
import { reader, requireScanner } from '../../reader';
import { cleanEpc } from '../../scan/epc';

/**
 * Reads tags for one screen while "Scan" is on. Without a scanner it only shows the usual alert.
 * Each tag is passed once per start (repeats of the same tag are ignored until the next start).
 */
export function useTagReads(owner: string, onEpc: (epc: string, rssi: number | null) => void, opts: { once?: boolean; repeats?: boolean; keepClaim?: boolean } = {}) {
  const [on, setOn] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const seen = useRef(new Set<string>());
  const cb = useRef(onEpc); cb.current = onEpc;
  const offs = useRef<Array<() => void>>([]);

  const stop = useCallback(async () => {
    offs.current.forEach((f) => f()); offs.current = [];
    setOn(false);
    await reader.stopInventory().catch(() => {});
    if (!opts.keepClaim) await reader.release(owner).catch(() => {});
  }, [owner, opts.keepClaim]);

  const start = useCallback(async () => {
    if (!requireScanner()) return;
    setProblem(null);
    if (!(await reader.claim(owner))) { setProblem('The scanner is busy with another screen.'); return; }
    seen.current = new Set();
    offs.current.push(reader.onTags((reads) => {
      for (const r of reads) {
        const e = cleanEpc(r.epc); if (!e) continue;
        if (!opts.repeats) { if (seen.current.has(e)) continue; seen.current.add(e); }
        cb.current(e, r.rssi);
        if (opts.once) { void stop(); return; }
      }
    }));
    offs.current.push(reader.onProblem((p) => setProblem(p.message)));
    try { await reader.startInventory(); setOn(true); } catch (e) { setProblem(e instanceof Error ? e.message : 'The scanner did not start.'); await stop(); }
  }, [owner, opts.once, opts.repeats, stop]);

  useEffect(() => () => { offs.current.forEach((f) => f()); void reader.stopInventory().catch(() => {}); void reader.release(owner).catch(() => {}); }, [owner]);
  return { on, problem, start, stop, toggle: () => (on ? stop() : start()) };
}
