export { api } from '../missing/missingApi';
export { ago } from '../devices/devicesApi';

export interface NotificationItem { id: string; eventKey: string; title: string; body: string | null; link: string | null; area: string; at: string; readAt: string | null }
export interface NotificationList { items: NotificationItem[]; total: number; unread: number; page: number; pageSize: number }
export interface NotificationSummary { unread: number; byArea: Record<string, number>; areas: string[] }
export interface PreferenceEvent {
  key: string; module: string; label: string; who: string; required: boolean; handheldOk: boolean;
  company: { inApp: boolean; email: boolean; handheld: boolean }; mine: { inApp: boolean; email: boolean; handheld: boolean };
}
export interface Preferences { emailAvailable: boolean; handheldAvailable: boolean; events: PreferenceEvent[] }

export const AREA_LABEL: Record<string, string> = {
  missing: 'Missing', audits: 'Audits', operations: 'Operations', devices: 'Devices', users: 'Users & Roles', reports: 'Reports', settings: 'Settings', assets: 'Assets', other: 'Other',
};

/** Tells the bell to reload after something changed elsewhere on the page. */
export const NOTIFICATIONS_CHANGED = 'notifications:changed';
export const announceChange = () => window.dispatchEvent(new Event(NOTIFICATIONS_CHANGED));
export const countLabel = (n: number) => (n > 99 ? '99+' : String(n));
