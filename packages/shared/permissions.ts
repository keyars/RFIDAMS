export interface PermissionDefinition {
  key: string;
  module: string;
  label: string;
  supportsScope: boolean;
  needsSecondPerson: boolean;
}

export const PERMISSIONS: readonly PermissionDefinition[] = [
  // Assets
  { key: 'asset.read', module: 'assets', label: 'View assets', supportsScope: true, needsSecondPerson: false },
  { key: 'asset.create', module: 'assets', label: 'Create assets', supportsScope: true, needsSecondPerson: false },
  { key: 'asset.update', module: 'assets', label: 'Edit assets', supportsScope: true, needsSecondPerson: false },
  { key: 'asset.import', module: 'assets', label: 'Import assets', supportsScope: true, needsSecondPerson: false },
  { key: 'asset.export', module: 'assets', label: 'Export assets', supportsScope: true, needsSecondPerson: false },
  { key: 'asset.view_financial', module: 'assets', label: 'View financial values', supportsScope: true, needsSecondPerson: false },
  { key: 'asset.report_issue', module: 'assets', label: 'Report asset or tag issue', supportsScope: true, needsSecondPerson: false },
  { key: 'asset.resolve_issue', module: 'assets', label: 'Resolve asset issues', supportsScope: true, needsSecondPerson: false },

  // Locations
  { key: 'location.read', module: 'locations', label: 'View locations', supportsScope: true, needsSecondPerson: false },
  { key: 'location.manage', module: 'locations', label: 'Create, edit and move locations', supportsScope: true, needsSecondPerson: false },

  // Masters
  { key: 'master.read', module: 'masters', label: 'View master lists', supportsScope: false, needsSecondPerson: false },
  { key: 'master.manage', module: 'masters', label: 'Manage master lists and custom fields', supportsScope: false, needsSecondPerson: false },

  // Tags & Printing
  { key: 'tag.read', module: 'tags', label: 'View tags and print batches', supportsScope: true, needsSecondPerson: false },
  { key: 'tag.print', module: 'tags', label: 'Generate ZPL print batches', supportsScope: true, needsSecondPerson: false },
  { key: 'tag.bind_handheld', module: 'tags', label: 'Bind or replace RFID tags on handheld', supportsScope: true, needsSecondPerson: false },
  { key: 'tag.template_manage', module: 'tags', label: 'Manage ZPL templates', supportsScope: false, needsSecondPerson: false },

  // Audits
  { key: 'audit.read', module: 'audits', label: 'View audits and results', supportsScope: true, needsSecondPerson: false },
  { key: 'audit.plan', module: 'audits', label: 'Create audit plans and assign tasks', supportsScope: true, needsSecondPerson: false },
  { key: 'audit.execute_handheld', module: 'audits', label: 'Count audits on handheld', supportsScope: true, needsSecondPerson: false },
  { key: 'audit.approve', module: 'audits', label: 'Approve or reject submitted audits', supportsScope: true, needsSecondPerson: true },

  // Missing
  { key: 'missing.read', module: 'missing', label: 'View missing assets and watchlists', supportsScope: true, needsSecondPerson: false },
  { key: 'missing.manage', module: 'missing', label: 'Manage watchlists and recoveries', supportsScope: true, needsSecondPerson: false },
  { key: 'writeoff.request', module: 'missing', label: 'Request asset write-off', supportsScope: true, needsSecondPerson: false },
  { key: 'writeoff.approve', module: 'missing', label: 'Approve asset write-off', supportsScope: true, needsSecondPerson: true },

  // Operations
  { key: 'operation.read', module: 'operations', label: 'View operations', supportsScope: true, needsSecondPerson: false },
  { key: 'transfer.request', module: 'operations', label: 'Request transfers', supportsScope: true, needsSecondPerson: false },
  { key: 'transfer.approve', module: 'operations', label: 'Approve transfers', supportsScope: true, needsSecondPerson: true },
  { key: 'transfer.scan_handheld', module: 'operations', label: 'Scan out / receive transfers on handheld', supportsScope: true, needsSecondPerson: false },
  { key: 'checkout.manage', module: 'operations', label: 'Manage check-outs and employee clearance', supportsScope: true, needsSecondPerson: false },
  { key: 'maintenance.manage', module: 'operations', label: 'Schedule and log maintenance', supportsScope: true, needsSecondPerson: false },
  { key: 'disposal.request', module: 'operations', label: 'Request disposal', supportsScope: true, needsSecondPerson: false },
  { key: 'disposal.approve', module: 'operations', label: 'Approve disposal', supportsScope: true, needsSecondPerson: true },

  // Reports
  { key: 'report.read', module: 'reports', label: 'View and run reports', supportsScope: true, needsSecondPerson: false },
  { key: 'report.schedule', module: 'reports', label: 'Schedule recurring reports', supportsScope: true, needsSecondPerson: false },
  { key: 'report.export', module: 'reports', label: 'Export reports', supportsScope: true, needsSecondPerson: false },

  // Devices
  { key: 'device.read', module: 'devices', label: 'View handheld devices', supportsScope: true, needsSecondPerson: false },
  { key: 'device.enrol', module: 'devices', label: 'Enrol and approve handhelds', supportsScope: true, needsSecondPerson: false },
  { key: 'device.manage', module: 'devices', label: 'Configure or disable handhelds', supportsScope: true, needsSecondPerson: false },
  { key: 'device.wipe', module: 'devices', label: 'Approve remote handheld wipe', supportsScope: true, needsSecondPerson: true },
  { key: 'device.release_manage', module: 'devices', label: 'Publish and roll out handheld APK releases', supportsScope: false, needsSecondPerson: false },

  // Users & Roles
  { key: 'user.read', module: 'users', label: 'View users and roles', supportsScope: true, needsSecondPerson: false },
  { key: 'user.manage', module: 'users', label: 'Invite, edit and deactivate users', supportsScope: true, needsSecondPerson: false },
  { key: 'role.manage', module: 'users', label: 'Manage roles and permissions', supportsScope: false, needsSecondPerson: false },

  // Settings & Data
  { key: 'settings.read', module: 'settings', label: 'View company settings', supportsScope: false, needsSecondPerson: false },
  { key: 'settings.manage', module: 'settings', label: 'Update company, security and numbering settings', supportsScope: false, needsSecondPerson: false },
  { key: 'integration.manage', module: 'settings', label: 'Manage API keys, webhooks and integrations', supportsScope: false, needsSecondPerson: false },
  { key: 'backup.restore', module: 'settings', label: 'Request or approve point-in-time restore', supportsScope: false, needsSecondPerson: true },

  // Activity Log
  { key: 'activity.read', module: 'activity', label: 'View activity log', supportsScope: true, needsSecondPerson: false },
  { key: 'activity.export', module: 'activity', label: 'Export activity log', supportsScope: true, needsSecondPerson: false },
] as const;

export type PermissionKey = (typeof PERMISSIONS)[number]['key'];
