import { auditReports } from './audits.js';
import { financeReports } from './finance.js';
import { maintenanceReports } from './maintenance.js';
import { missingReports } from './missing.js';
import { movementReports } from './movements.js';
import { registerReports } from './register.js';
import { systemReports } from './system.js';
import { taggingReports } from './tagging.js';
import type { ReportDef } from './types.js';

export const REPORTS: ReadonlyMap<string, ReportDef> = new Map(
  [...registerReports, ...taggingReports, ...auditReports, ...missingReports, ...movementReports, ...maintenanceReports, ...financeReports, ...systemReports].map((r) => [r.key, r]),
);
