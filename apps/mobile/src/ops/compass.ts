import { useEffect, useState } from 'react';
import { NativeEventEmitter, NativeModules, Platform } from 'react-native';

export type SignalTrend = 'closer' | 'farther' | 'steady' | 'none';

export type DirectionHint = {
  /** Signed angle in degrees (-180..+180) to turn from current heading toward peak RSSI heading. null until swept. */
  relativeAngle: number | null;
  /** Peak signal % observed during this hunt. */
  peakPct: number;
  /** Compass heading (0..359) where peak signal was observed. */
  peakHeading: number | null;
  /** Human-readable turn prompt. */
  label: string;
  /** Warmer / colder trend over the last ~1.2 seconds. */
  trend: SignalTrend;
  /** Trend label for UI badge. */
  trendLabel: string;
};

type Sample = { pct: number; heading: number | null; at: number };

const WINDOW_MS = 1400;
const PEAK_DECAY_MS = 18_000;

/** Shortest signed angular difference from `fromDeg` to `toDeg` in [-180, +180]. */
export function shortestAngle(fromDeg: number, toDeg: number): number {
  return ((toDeg - fromDeg + 540) % 360) - 180;
}

export function directionLabel(relAngle: number | null): string {
  if (relAngle === null) return 'Pan slowly left & right to lock direction';
  const abs = Math.abs(relAngle);
  if (abs <= 22) return 'Straight ahead ↑';
  if (abs >= 150) return 'Behind you ↓';
  if (relAngle > 0) return abs <= 60 ? 'Slightly right ↗' : 'Turn right →';
  return abs <= 60 ? 'Slightly left ↖' : 'Turn left ←';
}

export function trendText(trend: SignalTrend): string {
  if (trend === 'closer') return '↑ Getting closer';
  if (trend === 'farther') return '↓ Moving away';
  if (trend === 'steady') return '● Holding steady';
  return 'Move to test signal';
}

/**
 * Tracks Warmer/Colder signal trend + Sweep-to-Point (Compass + RSSI) peak heading.
 * Pure class so it can be unit-tested cleanly.
 */
export class SignalDirectionTracker {
  private samples: Sample[] = [];
  private peak: { pct: number; heading: number; at: number } | null = null;
  private overallPeakPct = 0;

  reset() {
    this.samples = [];
    this.peak = null;
    this.overallPeakPct = 0;
  }

  record(pct: number, heading: number | null, now = Date.now()) {
    if (pct > 0) {
      this.samples.push({ pct, heading, at: now });
      if (pct > this.overallPeakPct) this.overallPeakPct = pct;
      if (heading !== null && Number.isFinite(heading)) {
        // Update peak if stronger, or if old peak expired, or if within 3% of peak (keeps heading fresh as you walk)
        if (!this.peak || now - this.peak.at > PEAK_DECAY_MS || pct >= this.peak.pct - 2) {
          this.peak = { pct: Math.max(pct, this.peak && now - this.peak.at <= PEAK_DECAY_MS ? this.peak.pct : pct), heading, at: now };
        }
      }
    }
    const cutoff = now - WINDOW_MS * 2;
    while (this.samples.length > 0 && this.samples[0]!.at < cutoff) {
      this.samples.shift();
    }
  }

  snapshot(currentPct: number, currentHeading: number | null, now = Date.now()): DirectionHint {
    // Expire stale peak heading
    if (this.peak && now - this.peak.at > PEAK_DECAY_MS) {
      this.peak = null;
    }

    // Compute Warmer / Colder trend by comparing older half vs newer half of recent samples
    let trend: SignalTrend = 'none';
    const recent = this.samples.filter((s) => now - s.at <= WINDOW_MS);
    if (currentPct > 0 && recent.length >= 2) {
      const mid = Math.floor(recent.length / 2);
      const avgOld = recent.slice(0, mid).reduce((a, b) => a + b.pct, 0) / mid;
      const avgNew = recent.slice(mid).reduce((a, b) => a + b.pct, 0) / (recent.length - mid);
      const diff = avgNew - avgOld;
      if (diff >= 3) trend = 'closer';
      else if (diff <= -3) trend = 'farther';
      else trend = 'steady';
    } else if (currentPct > 0) {
      trend = 'steady';
    }

    const relativeAngle =
      this.peak && currentHeading !== null && Number.isFinite(currentHeading)
        ? Math.round(shortestAngle(currentHeading, this.peak.heading))
        : null;

    return {
      relativeAngle,
      peakPct: this.overallPeakPct,
      peakHeading: this.peak?.heading ?? null,
      label: directionLabel(relativeAngle),
      trend,
      trendLabel: trendText(trend),
    };
  }
}

/** Subscribes to Android's native compass sensor via RfidHalModule while `active` is true. */
export function useCompassHeading(active: boolean): number | null {
  const [heading, setHeading] = useState<number | null>(null);

  useEffect(() => {
    if (!active || Platform.OS !== 'android') return;
    const mod = NativeModules.RfidHalModule as
      | { startCompass?: () => Promise<boolean>; stopCompass?: () => Promise<boolean> }
      | undefined;
    if (!mod?.startCompass) return;

    const emitter = new NativeEventEmitter(NativeModules.RfidHalModule);
    const sub = emitter.addListener('RfidHalCompass', (ev: { heading?: number }) => {
      if (typeof ev?.heading === 'number' && Number.isFinite(ev.heading)) {
        setHeading(ev.heading);
      }
    });
    void mod.startCompass().catch(() => {});

    return () => {
      sub.remove();
      void mod.stopCompass?.().catch(() => {});
    };
  }, [active]);

  return heading;
}
