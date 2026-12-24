/** Every screen route from MOBILE_APP.md section 5.5. `design` is the file name in docs/mobile/screenshots and source. */
export type Frame = 'tab' | 'inner' | 'start';
export type RouteDef = { id: string; title: string; module: string; design: string; frame: Frame; note?: string };

const r = (id: string, title: string, module: string, design: string, frame: Frame = 'inner', note?: string): RouteDef => ({ id, title, module, design, frame, note });

export const routes: RouteDef[] = [
  r('S-01', 'Splash', 'M0 Start and security', 'S01-Splash', 'start'),
  r('S-02', 'Enrol this handheld', 'M0 Start and security', 'S02-Enrol', 'start'),
  r('S-03', 'Waiting for approval', 'M0 Start and security', 'S03-Approval', 'start'),
  r('S-04', 'Sign in', 'M0 Start and security', 'S04-SignIn', 'start'),
  r('S-05', 'Set your PIN', 'M0 Start and security', 'S05-SetPin', 'start'),
  r('S-06', 'Choose branch', 'M0 Start and security', 'S06-Branch', 'start'),
  r('S-07', 'Blocked', 'M0 Start and security', 'S07-Blocked', 'start', 'States A–E'),
  r('S-08', 'Locked', 'M0 Start and security', 'S08-AutoLock', 'start'),

  r('SD-02', 'Scanner', 'M2 Scanner device', 'SD02-Panel', 'inner', 'Bottom sheet opened from the scanner bar'),
  r('SD-03', 'Reader check', 'M2 Scanner device', 'SD03-ReaderCheck'),
  r('SD-04', 'Scanner settings', 'M2 Scanner device', 'SD04-Settings'),
  r('SD-05', 'Troubleshoot scanner', 'M2 Scanner device', 'SD05-Troubleshoot'),

  r('D-01', 'Dashboard', 'M3 Dashboard', 'D01-Dashboard', 'tab'),
  r('D-02', 'Card detail', 'M3 Dashboard', 'D02-CardDetail'),
  r('D-03', 'Coverage', 'M3 Dashboard', 'D03-Coverage'),
  r('D-04', 'Missing and misplaced', 'M3 Dashboard', 'D04-Missing'),
  r('D-05', 'My performance', 'M3 Dashboard', 'D05-Performance'),
  r('D-06', 'Customize dashboard', 'M3 Dashboard', 'D06-Customize'),

  r('I-01', 'Inventory', 'M4 Inventory', 'I01-Inventory', 'tab'),
  r('I-02', 'Locations', 'M4 Inventory', 'I02-Locations'),
  r('I-03', 'Location', 'M4 Inventory', 'I03-Location'),
  r('I-04', 'Categories', 'M4 Inventory', 'I04-Categories'),
  r('I-05', 'Assets', 'M4 Inventory', 'I05-AssetList'),
  r('I-06', 'Search', 'M4 Inventory', 'I06-Search'),
  r('I-07', 'Filter', 'M4 Inventory', 'I07-Filter'),
  r('I-08', 'Asset', 'M4 Inventory', 'I08-Asset'),
  r('I-09', 'Report an issue', 'M4 Inventory', 'I09-ReportIssue'),

  r('SC-01', 'Scan', 'M5 Scan', 'SC01-Scan', 'tab'),
  r('SC-02', 'Choose location', 'M5 Scan', 'SC02-Location'),
  r('SC-03', 'Audit scan', 'M5 Scan', 'SC03-AuditScan', 'inner', 'Live design: SC03-AuditScan-Live; sheets SC03a to SC03e'),
  r('SC-04', 'Assign tags', 'M5 Scan', 'SC04-AssignScan', 'inner', 'Live design: SC04-AssignScan-Live'),
  r('SC-05', 'Look up', 'M5 Scan', 'SC05-Lookup'),
  r('SC-06', 'Several tags read', 'M5 Scan', 'SC06-Several'),
  r('SC-07', 'Unknown tag', 'M5 Scan', 'SC07-Unknown'),
  r('SC-08', 'Signal finder', 'M5 Scan', 'SC08-Finder'),
  r('SC-10', 'Audit report', 'M5 Scan', 'SC10-AuditReport', 'inner', 'SC-09 Write tag is not built: tags are factory-encoded'),

  r('T-01', 'Tasks', 'M6 Tasks', 'T01-Tasks', 'tab', 'Calendar toggle: T01-Tasks-Calendar'),
  r('T-02', 'Task', 'M6 Tasks', 'T02-TaskDetail'),
  r('MA-01', 'Manual & QR Audit', 'M6 Tasks', 'MA01-ManualAudit'),
  r('A-01', 'Start audit', 'M6 Audit', 'SC01-Scan', 'inner', 'Opens SC-01 / SC-02 with the task location'),
  r('A-02', 'Audit', 'M6 Audit', 'SC03-AuditScan-Live', 'inner', 'Opens SC-03 Live'),
  r('A-03', 'Audit item', 'M6 Audit', 'A03-AuditItem'),
  r('A-04', 'Misplaced asset', 'M6 Audit', 'SC03e-Misplaced'),
  r('A-05', 'Find missing', 'M6 Audit', 'SC08-Finder', 'inner', 'SC-08 in missing-list mode'),
  r('A-06', 'Audit report', 'M6 Audit', 'SC10-AuditReport'),
  r('A-07', 'Audit status', 'M6 Audit', 'A07-AuditStatus'),
  r('TA-01', 'Which assets to tag', 'M6 Tag assign', 'TA01-TagScope'),
  r('TA-02', 'Tagging method', 'M6 Tag assign', 'TA02-TagMethod', 'inner', 'Bind-only: tags are factory-encoded'),
  r('TA-03', 'Tagging', 'M6 Tag assign', 'SC04-AssignScan-Live', 'inner', 'Opens SC-04 Live'),
  r('TA-04', 'Tag problems', 'M6 Tag assign', 'TA04-TagProblem'),
  r('TA-05', 'Tagging summary', 'M6 Tag assign', 'TA05-TagSummary'),
  r('TA-06', 'Replace tag', 'M6 Tag assign', 'TA06-ReplaceTag'),
  r('F-01', 'Missing near me', 'M6 Find', 'F01-MissingNearMe'),
  r('F-02', 'Find', 'M6 Find', 'SC08-Finder', 'inner', 'Opens SC-08'),
  r('F-03', 'Found result', 'M6 Find', 'F03-FoundResult'),
  r('TR-01', 'Transfers', 'M6 Transfers', 'TR01-Transfers'),
  r('TR-02', 'Scan out', 'M6 Transfers', 'TR02-ScanOut'),
  r('TR-03', 'Scan in', 'M6 Transfers', 'TR03-ScanIn'),
  r('CO-01', 'Check out', 'M6 Other', 'CO01-CheckOut'),
  r('CO-02', 'Check in', 'M6 Other', 'CO02-CheckIn'),
  r('MV-01', 'Move', 'M6 Other', 'MV01-Move'),
  r('MT-01', 'Maintenance', 'M6 Other', 'MT01-Maintenance'),

  r('CA-01', 'Calendar', 'M7 Calendar', 'CA01-Month'),
  r('CA-02', 'Week', 'M7 Calendar', 'CA02-Week'),
  r('CA-03', 'Day', 'M7 Calendar', 'CA03-Day'),
  r('CA-04', 'Calendar filters', 'M7 Calendar', 'CA04-Filters'),

  r('R-01', 'Reports', 'M8 Reports', 'R01-Reports'),
  r('R-02', 'Audit history', 'M8 Reports', 'R02-AuditHistory'),
  r('R-03', 'Session result', 'M8 Reports', 'R03-SessionResult'),
  r('R-04', 'Coverage', 'M8 Reports', 'R04-Coverage'),
  r('R-05', 'Missing by age', 'M8 Reports', 'R05-MissingAge'),
  r('R-06', 'Tagging', 'M8 Reports', 'R06-Tagging'),
  r('R-07', 'Productivity', 'M8 Reports', 'R07-Productivity'),

  r('SY-01', 'Sync center', 'M9 Sync', 'SY01-SyncCenter'),
  r('SY-02', 'Upload queue', 'M9 Sync', 'SY02-UploadQueue'),
  r('SY-03', 'Conflicts', 'M9 Sync', 'SY03-Conflicts'),
  r('SY-04', 'Offline data', 'M9 Sync', 'SY04-OfflineData'),

  r('N-01', 'Notifications', 'M10 Notifications', 'N01-Notifications'),

  r('MO-01', 'More', 'M11 More', 'MO01-More', 'tab'),
  r('MO-02', 'Profile', 'M11 More', 'MO02-Profile'),
  r('MO-03', 'App settings', 'M11 More', 'MO03-Settings'),
  r('MO-04', 'About', 'M11 More', 'MO04-About'),
  r('MO-05', 'Help', 'M11 More', 'MO05-Help'),
  r('MO-06', 'Lock or sign out', 'M11 More', 'MO06-SignOut'),
];

export const byId = new Map(routes.map((x) => [x.id, x]));

/** The five tabs in order (D1). */
export const tabs = [
  { id: 'D-01', label: 'Dashboard', icon: 'dashboard' },
  { id: 'I-01', label: 'Inventory', icon: 'inventory' },
  { id: 'SC-01', label: 'Scan', icon: 'scan' },
  { id: 'T-01', label: 'Tasks', icon: 'tasks' },
  { id: 'MO-01', label: 'More', icon: 'more' },
] as const;
