import { heartbeat } from './handheld';
import { useDevice } from '../device/deviceStore';

let lastSent: boolean | null = null;
let keepaliveTimer: ReturnType<typeof setInterval> | null = null;
let lastBattery: number | null = null;
let lastCharging = false;

function sendPing(scanning: boolean) {
  const d = useDevice.getState();
  if (!d.server || !d.deviceId) return;
  void heartbeat(
    { server: d.server, deviceId: d.deviceId },
    {
      pendingUploads: 0,
      scanning,
      readerConnected: true,
      ...(lastBattery !== null ? { batteryPct: lastBattery } : {}),
      charging: lastCharging,
    },
  ).catch(() => {
    // Non-blocking: offline scanning must never fail or stall
  });
}

/** Reports live UHF scanning start/stop to the server so Web Admin shows live scanning handhelds. */
export function reportScanningState(scanning: boolean, batteryPct: number | null, charging: boolean) {
  lastBattery = batteryPct;
  lastCharging = charging;
  if (lastSent === scanning) return;
  lastSent = scanning;

  if (keepaliveTimer) {
    clearInterval(keepaliveTimer);
    keepaliveTimer = null;
  }

  sendPing(scanning);

  if (scanning) {
    keepaliveTimer = setInterval(() => {
      if (lastSent) sendPing(true);
    }, 60_000);
  }
}
