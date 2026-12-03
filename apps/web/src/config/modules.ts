export type ModuleKey =
  | 'dashboard'
  | 'assets'
  | 'locations'
  | 'masters'
  | 'tags'
  | 'audits'
  | 'missing'
  | 'operations'
  | 'reports'
  | 'devices'
  | 'users'
  | 'settings'
  | 'activity';

export interface ModuleConfig {
  key: ModuleKey;
  name: string;
  route: string;
  group: 'Overview' | 'Register' | 'RFID' | 'Operations' | 'Administration';
  colorVar: string;
  tintVar: string;
  textVar: string;
  iconPath: string;
  permission: string;
  badgeCountKey?: 'missingCount';
}

export const MODULES: Record<ModuleKey, ModuleConfig> = {
  dashboard: {
    key: 'dashboard',
    name: 'Dashboard',
    route: '/',
    group: 'Overview',
    colorVar: 'var(--m-dashboard)',
    tintVar: 'var(--m-dashboard-tint)',
    textVar: 'var(--m-dashboard-text)',
    iconPath: 'M4 4h7v7H4zM13 4h7v7h-7zM4 13h7v7H4zM13 13h7v7h-7z',
    permission: 'view_dashboard',
  },
  assets: {
    key: 'assets',
    name: 'Assets',
    route: '/assets',
    group: 'Register',
    colorVar: 'var(--m-assets)',
    tintVar: 'var(--m-assets-tint)',
    textVar: 'var(--m-assets-text)',
    iconPath: 'M3 7l9-4 9 4-9 4-9-4zM3 7v10l9 4 9-4V7M12 11v10',
    permission: 'view_assets',
  },
  locations: {
    key: 'locations',
    name: 'Locations',
    route: '/locations',
    group: 'Register',
    colorVar: 'var(--m-locations)',
    tintVar: 'var(--m-locations-tint)',
    textVar: 'var(--m-locations-text)',
    iconPath: 'M12 21s-7-6.2-7-11a7 7 0 0 1 14 0c0 4.8-7 11-7 11zM12 12.5a2.5 2.5 0 1 0 0-5 2.5 2.5 0 0 0 0 5z',
    permission: 'view_locations',
  },
  masters: {
    key: 'masters',
    name: 'Masters',
    route: '/masters',
    group: 'Register',
    colorVar: 'var(--m-masters)',
    tintVar: 'var(--m-masters-tint)',
    textVar: 'var(--m-masters-text)',
    iconPath: 'M12 3l9 4.5-9 4.5-9-4.5zM3 12l9 4.5 9-4.5M3 16.5l9 4.5 9-4.5',
    permission: 'view_masters',
  },
  tags: {
    key: 'tags',
    name: 'Tags & Printing',
    route: '/tags/print',
    group: 'RFID',
    colorVar: 'var(--m-tags)',
    tintVar: 'var(--m-tags-tint)',
    textVar: 'var(--m-tags-text)',
    iconPath: 'M20.6 13.4l-7.2 7.2a2 2 0 0 1-2.8 0L3 13V3h10l7.6 7.6a2 2 0 0 1 0 2.8zM7.5 7.5h.01',
    permission: 'view_tags',
  },
  audits: {
    key: 'audits',
    name: 'Audits',
    route: '/audits/today',
    group: 'RFID',
    colorVar: 'var(--m-audits)',
    tintVar: 'var(--m-audits-tint)',
    textVar: 'var(--m-audits-text)',
    iconPath: 'M9 4h6v3H9zM9 5H6a1 1 0 0 0-1 1v14a1 1 0 0 0 1 1h12a1 1 0 0 0 1-1V6a1 1 0 0 0-1-1h-3M9 14l2 2 4-4',
    permission: 'view_audits',
  },
  missing: {
    key: 'missing',
    name: 'Missing',
    route: '/missing/workbench',
    group: 'RFID',
    colorVar: 'var(--m-missing)',
    tintVar: 'var(--m-missing-tint)',
    textVar: 'var(--m-missing-text)',
    iconPath: 'M10.5 18a7.5 7.5 0 1 0 0-15 7.5 7.5 0 0 0 0 15zM21 21l-5.2-5.2M10.5 7.5v4M10.5 14h.01',
    permission: 'view_missing',
    badgeCountKey: 'missingCount',
  },
  operations: {
    key: 'operations',
    name: 'Operations',
    route: '/operations/transfers',
    group: 'Operations',
    colorVar: 'var(--m-operations)',
    tintVar: 'var(--m-operations-tint)',
    textVar: 'var(--m-operations-text)',
    iconPath: 'M7 7h13l-3-3M17 17H4l3 3',
    permission: 'view_operations',
  },
  reports: {
    key: 'reports',
    name: 'Reports',
    route: '/reports',
    group: 'Operations',
    colorVar: 'var(--m-reports)',
    tintVar: 'var(--m-reports-tint)',
    textVar: 'var(--m-reports-text)',
    iconPath: 'M4 20V10M10 20V4M16 20v-7M22 20H2',
    permission: 'view_reports',
  },
  devices: {
    key: 'devices',
    name: 'Devices',
    route: '/devices/handhelds',
    group: 'Administration',
    colorVar: 'var(--m-devices)',
    tintVar: 'var(--m-devices-tint)',
    textVar: 'var(--m-devices-text)',
    iconPath: 'M8 2h8a1 1 0 0 1 1 1v18a1 1 0 0 1-1 1H8a1 1 0 0 1-1-1V3a1 1 0 0 1 1-1zM11 18h2M10 6h4',
    permission: 'view_devices',
  },
  users: {
    key: 'users',
    name: 'Users & Roles',
    route: '/users',
    group: 'Administration',
    colorVar: 'var(--m-users)',
    tintVar: 'var(--m-users-tint)',
    textVar: 'var(--m-users-text)',
    iconPath: 'M9 11a4 4 0 1 0 0-8 4 4 0 0 0 0 8zM2 21v-1a6 6 0 0 1 12 0v1M16 3.1a4 4 0 0 1 0 7.8M22 21v-1a6 6 0 0 0-4-5.6',
    permission: 'view_users',
  },
  settings: {
    key: 'settings',
    name: 'Settings',
    route: '/settings/company',
    group: 'Administration',
    colorVar: 'var(--m-settings)',
    tintVar: 'var(--m-settings-tint)',
    textVar: 'var(--m-settings-text)',
    iconPath: 'M4 6h10M18 6h2M4 12h4M12 12h8M4 18h12M16 4v4M10 10v4M18 16v4',
    permission: 'manage_settings',
  },
  activity: {
    key: 'activity',
    name: 'Activity log',
    route: '/activity',
    group: 'Administration',
    colorVar: 'var(--m-activity)',
    tintVar: 'var(--m-activity-tint)',
    textVar: 'var(--m-activity-text)',
    iconPath: 'M12 8v4l3 2M21 12a9 9 0 1 1-18 0 9 9 0 0 1 18 0z',
    permission: 'view_activity',
  },
};

export const SIDEBAR_GROUPS: Array<{
  label: ModuleConfig['group'];
  keys: ModuleKey[];
}> = [
  { label: 'Overview', keys: ['dashboard'] },
  { label: 'Register', keys: ['assets', 'locations', 'masters'] },
  { label: 'RFID', keys: ['tags', 'audits', 'missing'] },
  { label: 'Operations', keys: ['operations', 'reports'] },
  { label: 'Administration', keys: ['devices', 'users', 'settings', 'activity'] },
];

export const SHOW_SAMPLE_DATA_BADGE =
  import.meta.env.VITE_SHOW_SAMPLE_BADGE !== 'false';
