import type { IconName } from '../ui/Icon';
import type { ReaderStatus } from '../reader/types';
import type { ShellState } from '../state/shellStore';

export type BannerTone = 'danger' | 'warning' | 'info' | 'update';
export type BannerModel = {
  key: 'update' | 'scanner' | 'sync' | 'offlineLimit' | 'offline' | 'battery';
  title: string; sub: string; tone: BannerTone; icon: IconName; action?: 'install' | 'reconnect' | 'retry' | 'sync';
};

const LOW_BATTERY_PCT = 30;

/**
 * G-03: one banner at a time. Order: update required > scanner disconnected > sync failed >
 * offline (limit warning first) > low battery. Returns null when nothing applies.
 */
export function pickBanner(shell: Pick<ShellState, 'online' | 'syncFailed' | 'offlineLimit' | 'update'>, reader: ReaderStatus, scannerExpected: boolean): BannerModel | null {
  if (shell.update) return { key: 'update', title: `Update ready · ${shell.update.versionName}`, sub: 'Installs when no audit is running', tone: 'update', icon: 'download', action: 'install' };
  if (scannerExpected && !reader.connected) return { key: 'scanner', title: 'Scanner disconnected', sub: 'Reconnect to keep scanning', tone: 'danger', icon: 'readerOff', action: 'reconnect' };
  if (shell.syncFailed) return { key: 'sync', title: 'Sync failed', sub: `Last try ${shell.syncFailed.lastTry} · will retry`, tone: 'danger', icon: 'syncFailed', action: 'retry' };
  if (shell.offlineLimit) {
    const h = shell.offlineLimit.hoursLeft;
    return { key: 'offlineLimit', title: `Offline limit in ${h} ${h === 1 ? 'hour' : 'hours'}`, sub: `Sync before ${shell.offlineLimit.syncBefore} to keep scanning`, tone: 'warning', icon: 'clock', action: 'sync' };
  }
  if (!shell.online) return { key: 'offline', title: 'You’re offline', sub: 'Your work is saved on this handheld', tone: 'info', icon: 'offline' };
  if (reader.connected && reader.batteryPct !== null && reader.batteryPct < LOW_BATTERY_PCT) return { key: 'battery', title: 'Battery low', sub: 'Charge the handheld soon', tone: 'warning', icon: 'battery' };
  return null;
}

/** SD-01 states A–F. */
export type BarState = 'connected' | 'reading' | 'batteryLow' | 'batteryCritical' | 'notConnected' | 'tooHot';
export const BATTERY_CRITICAL_PCT = 15;

export function barState(r: ReaderStatus): BarState {
  if (!r.connected) return 'notConnected';
  if (r.overheated) return 'tooHot';
  if (r.batteryPct !== null && r.batteryPct < BATTERY_CRITICAL_PCT) return 'batteryCritical';
  if (r.readingTags !== undefined) return 'reading';
  if (r.batteryPct !== null && r.batteryPct < LOW_BATTERY_PCT) return 'batteryLow';
  return 'connected';
}
