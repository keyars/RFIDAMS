export type PermissionKey =
  | 'view_dashboard'
  | 'view_assets'
  | 'edit_assets'
  | 'view_financial'
  | 'view_locations'
  | 'manage_locations'
  | 'view_masters'
  | 'manage_masters'
  | 'view_tags'
  | 'manage_zpl_templates'
  | 'view_audits'
  | 'approve_audits'
  | 'view_missing'
  | 'approve_write_offs'
  | 'view_operations'
  | 'view_reports'
  | 'view_devices'
  | 'wipe_devices'
  | 'view_users'
  | 'manage_users'
  | 'manage_settings'
  | 'view_activity';

export type RoleId =
  | 'company_admin'
  | 'branch_manager'
  | 'finance'
  | 'asset_officer'
  | 'auditor'
  | 'read_only';

export const ROLE_PERMISSIONS: Record<RoleId, PermissionKey[]> = {
  company_admin: [
    'view_dashboard',
    'view_assets',
    'edit_assets',
    'view_financial',
    'view_locations',
    'manage_locations',
    'view_masters',
    'manage_masters',
    'view_tags',
    'manage_zpl_templates',
    'view_audits',
    'approve_audits',
    'view_missing',
    'approve_write_offs',
    'view_operations',
    'view_reports',
    'view_devices',
    'wipe_devices',
    'view_users',
    'manage_users',
    'manage_settings',
    'view_activity',
  ],
  branch_manager: [
    'view_dashboard',
    'view_assets',
    'edit_assets',
    'view_locations',
    'view_tags',
    'view_audits',
    'approve_audits',
    'view_missing',
    'approve_write_offs',
    'view_operations',
    'view_reports',
    'view_devices',
    'view_activity',
  ],
  finance: [
    'view_dashboard',
    'view_assets',
    'view_financial',
    'view_missing',
    'approve_write_offs',
    'view_reports',
    'view_activity',
  ],
  asset_officer: [
    'view_dashboard',
    'view_assets',
    'edit_assets',
    'view_locations',
    'view_masters',
    'view_tags',
    'view_operations',
    'view_reports',
  ],
  auditor: [
    'view_dashboard',
    'view_assets',
    'view_locations',
    'view_audits',
    'view_missing',
    'view_reports',
  ],
  read_only: ['view_dashboard', 'view_assets', 'view_locations', 'view_reports'],
};
