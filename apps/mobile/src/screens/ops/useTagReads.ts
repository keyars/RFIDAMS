import { useCallback, useEffect, useRef, useState } from 'react';
import { useFocusEffect } from '@react-navigation/native';
import { reader, requireScanner } from '../../reader';
import { useScannerPrefs } from '../../reader/settings';
import { cleanEpc } from '../../scan/epc';

/**
 * Reads tags for one screen while "Scan" is on. Without a scanner it only shows the usual alert.
 * Automatically binds the C72 physical gun trigger while focused (unless `trigger: false`) with
 * smart click-to-toggle (< 350ms) and hold-to-scan (>= 350ms).
 */
export function useTagReads(
  owner: string,
  onEpc: (epc: string, rssi: number | null) => void,
  opts: { once?: boolean; repeats?: boolean; keepClaim?: boolean; trigger?: boolean } = {},
) {
  const [on, setOn] = useState(false);
  const onRef = useRef(false);
  const [problem, setProblem] = useState<string | null>(null);
  const seen = useRef(new Set<string>());
  const cb = useRef(onEpc); cb.current = onEpc;
  const offs = useRef<Array<() => void>>([]);
  const triggerDownAtRef = useRef(0);
  const startedByTriggerRef = useRef(false);

  const stop = useCallback(async () => {
    onRef.current = false;
    offs.current.forEach((f) => f()); offs.current = [];
    setOn(false);
    await reader.stopInventory().catch(() => {});
    if (!opts.keepClaim) await reader.release(owner).catch(() => {});
  }, [owner, opts.keepClaim]);

  const start = useCallback(async () => {
    if (!requireScanner()) return;
    setProblem(null);
    onRef.current = true;
    setOn(true);
    if (!(await reader.claim(owner))) {
      onRef.current = false;
      setOn(false);
      setProblem('Could not claim scanner. Tap Start again.');
      return;
    }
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
    try {
      await reader.startInventory();
    } catch (e) {
      setProblem(e instanceof Error ? e.message : 'The scanner did not start.');
      await stop();
    }
  }, [owner, opts.once, opts.repeats, stop]);

  const triggerEnabled = opts.trigger !== false;
  useFocusEffect(
    useCallback(() => {
      if (!triggerEnabled) return;
      void reader.claim(owner).catch(() => {});
      const off = reader.onTrigger((e) => {
        const trigMode = useScannerPrefs.getState().triggerMode;
        if (trigMode === 'toggle') {
          if (e.pressed) {
            if (onRef.current) void stop();
            else void start();
          }
          return;
        }
        if (e.pressed) {
          if (onRef.current) {
            startedByTriggerRef.current = false;
            void stop();
          } else {
            triggerDownAtRef.current = Date.now();
            startedByTriggerRef.current = true;
            void start();
          }
        } else if (startedByTriggerRef.current && onRef.current) {
          const heldMs = Date.now() - triggerDownAtRef.current;
          startedByTriggerRef.current = false;
          if (heldMs >= 350) void stop();
        }
      });
      return () => {
        off();
        if (onRef.current) void stop();
      };
    }, [owner, start, stop, triggerEnabled]),
  );

  useEffect(() => () => { onRef.current = false; offs.current.forEach((f) => f()); void reader.stopInventory().catch(() => {}); void reader.release(owner).catch(() => {}); }, [owner]);
  return { on, problem, start, stop, toggle: () => (onRef.current ? stop() : start()) };
}
