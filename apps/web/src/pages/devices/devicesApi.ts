export { api } from '../missing/missingApi';
export { download, num, plural, shortDate } from '../operations/operationsApi';

export type DeviceState = 'pending' | 'online' | 'syncing' | 'offline' | 'disabled' | 'wiped';

export interface DeviceRow {
  id: string;
  name: string;
  model: string;
  serialNumber: string;
  branchId: string;
  branch: string;
  state: DeviceState;
  user: string | null;
  battery: number | null;
  charging: boolean | null;
  appVersion: string | null;
  outdated: boolean;
  pending: number;
  lastSeenAt: string | null;
  reason: string | null;
  isPilot: boolean;
  wipe: 'requested' | 'approved' | null;
}

export interface DeviceList {
  rows: DeviceRow[];
  total: number;
  page: number;
  pageSize: number;
}

export interface DeviceSummary {
  online: number;
  syncing: number;
  offline: number;
  disabled: number;
  pending: number;
  total: number;
  syncingScans: number;
  offlineOverDay: number;
  wiping: number;
  onlineMinutes: number;
  pilotCount: number;
  models: string[];
  appVersions: string[];
  branches: Array<{ id: string; name: string }>;
  profiles: Array<{ id: string; name: string }>;
  can: { enrol: boolean; manage: boolean; wipe: boolean; release: boolean };
}

export interface Settings {
  rfidPowerDbm: number;
  gen2Session: string;
  scanMode: string;
  autoLockMinutes: number;
  allowedBranchIds: string[];
  offlineLimitHours: number;
  weakReadDbm?: number;
}

export interface SettingOptions {
  gen2Session: string[];
  scanMode: string[];
  autoLockMinutes: number[];
  offlineLimitHours: number[];
}

export interface DeviceDetail extends DeviceRow {
  osVersion: string | null;
  readerFirmware: string | null;
  approvedAt: string | null;
  approvedBy: string | null;
  lastSyncAt: string | null;
  batteryHours: number | null;
  storageUsed: number | null;
  storageTotal: number | null;
  activity: 'audit' | 'tagging' | null;
  profileId: string | null;
  profile: string | null;
  settings: Settings;
  profileSettings: Settings;
  changed: string[];
  settingsVersion: number;
  settingsApplied: boolean;
  wipeRequest: { by: string; reason: string | null; approved: boolean; mine: boolean } | null;
  options: SettingOptions;
}

export interface ActivityItem {
  id: string;
  at: string;
  module: string;
  text: string;
  by: string | null;
}

export interface EnrolCode {
  id: string;
  branch: string;
  name: string;
  createdAt: string;
  expiresAt: string;
  usedAt: string | null;
  by: string | null;
  serialNumber: string | null;
  status: 'active' | 'waiting' | 'used' | 'expired' | 'cancelled';
  deviceId: string | null;
}

export interface Profile {
  id: string;
  name: string;
  devices: number;
  settings: Settings;
}

export interface Release {
  id: string;
  versionName: string;
  versionCode: number;
  status: 'rolling_out' | 'paused' | 'released' | 'withdrawn';
  badge: string;
  whatsNew: string | null;
  installTiming: string;
  releasedAt: string | null;
  uploadedAt: string;
  uploadedBy: string | null;
  sizeBytes: number;
  hasFile: boolean;
  target: 'pilot' | 'ten' | 'all';
  installed: number;
  of: number;
  failed: number;
  replacedBy: string | null;
}

export interface ReleasePage {
  releases: Release[];
  rules: { minVersionName: string | null; minVersionCode: number; releaseCertSha256: string | null };
  versions: Array<{ code: number; name: string }>;
  fleet: number;
  canManage: boolean;
}

export const sizeMb = (bytes: number) => `${(bytes / 1024 / 1024).toFixed(1)} MB`;
export const sizeGb = (bytes: number) => `${(bytes / 1024 ** 3).toFixed(1)}`;

export function ago(iso: string | null): string {
  if (!iso) return 'Never';
  const d = new Date(iso);
  const mins = Math.floor((Date.now() - d.getTime()) / 60_000);
  if (mins < 1) return 'Now';
  if (mins < 60) return `${mins} min ago`;
  const time = d.toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit' });
  const day = new Date();
  if (d.toDateString() === day.toDateString()) return `Today ${time}`;
  day.setDate(day.getDate() - 1);
  if (d.toDateString() === day.toDateString()) return `Yesterday ${time}`;
  return d.toLocaleDateString('en-GB', { day: 'numeric', month: 'short', ...(d.getFullYear() === new Date().getFullYear() ? {} : { year: 'numeric' }) });
}
