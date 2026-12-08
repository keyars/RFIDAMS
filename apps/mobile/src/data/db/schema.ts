import { searchText } from '../../inventory/text';
/**
 * The handheld's local database (MOBILE_APP.md section 7.1). Names follow DATABASE.md.
 * Each downloaded table keeps the few columns the app filters or sorts on, plus `data` (the whole server row as JSON),
 * so a new field on the server never needs a new column here to be carried along.
 * Migrations only ever add: the list is applied in order and the position is kept in PRAGMA user_version.
 */
const synced = (name: string, cols: string, indexes: string[] = []) => [
  `CREATE TABLE IF NOT EXISTS ${name} (id TEXT PRIMARY KEY NOT NULL, ${cols}${cols ? ', ' : ''}data TEXT NOT NULL)`,
  ...indexes.map((i, n) => `CREATE INDEX IF NOT EXISTS ix_${name}_${n} ON ${name} (${i})`),
];

export const MIGRATIONS: string[][] = [
  [
    ...synced('categories', 'name TEXT, sort_order INTEGER'),
    ...synced('sub_categories', 'category_id TEXT, name TEXT'),
    ...synced('lookup_values', 'list_type TEXT, label TEXT, sort_order INTEGER', ['list_type']),
    ...synced('tag_types', 'name TEXT'),
    ...synced('employees', 'employee_code TEXT, full_name TEXT'),
    ...synced('locations', 'parent_id TEXT, path TEXT, name TEXT, expected_asset_count INTEGER, next_audit_due TEXT, last_audited_at TEXT', ['path', 'parent_id']),
    ...synced('assets', 'asset_code TEXT, name TEXT, category_id TEXT, location_id TEXT, status TEXT, current_epc TEXT, barcode_value TEXT, last_audited_at TEXT, missing_since TEXT', ['current_epc', 'location_id', 'asset_code', 'barcode_value']),
    ...synced('asset_tags', 'asset_id TEXT, epc TEXT, state TEXT', ['epc', 'asset_id']),
    ...synced('missing_cases', 'asset_id TEXT, category_id TEXT, home_location_id TEXT, status TEXT, missing_since TEXT, recovered_at TEXT, book_value REAL', ['status', 'home_location_id']),
    ...synced('audit_tasks', 'location_id TEXT, due_date TEXT, status TEXT', ['status', 'due_date']),
    ...synced('tagging_jobs', 'due_date TEXT, status TEXT'),
    ...synced('transfers', 'needed_by TEXT, status TEXT'),
    ...synced('checkouts', 'due_at TEXT, status TEXT'),
    ...synced('watchlists', 'name TEXT'),
    ...synced('watchlist_hits', 'watchlist_id TEXT, asset_id TEXT, seen_at TEXT', ['seen_at']),
    ...synced('notifications', 'created_at TEXT, read_at TEXT', ['created_at']),
    // Where each download stands, per stream and branch (DATABASE.md 13.2).
    'CREATE TABLE IF NOT EXISTS sync_cursors (stream TEXT NOT NULL, branch_id TEXT NOT NULL, cursor TEXT, last_pulled_at INTEGER, PRIMARY KEY (stream, branch_id))',
    // Small named values: company settings, clock offset, last summary time.
    'CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY NOT NULL, value TEXT NOT NULL)',
    // Server aggregates kept for offline display, with the time they were taken.
    'CREATE TABLE IF NOT EXISTS dashboard_snapshots (key TEXT NOT NULL, branch_id TEXT NOT NULL, fetched_at INTEGER NOT NULL, json TEXT NOT NULL, PRIMARY KEY (key, branch_id))',
    'CREATE TABLE IF NOT EXISTS dashboard_layout (id INTEGER PRIMARY KEY CHECK (id = 1), widgets TEXT NOT NULL, saved_at INTEGER NOT NULL, synced INTEGER NOT NULL DEFAULT 0)',
    // Handheld-only uploads (section 7.3). Nothing writes to it until the scan phases; the count is real from the start.
    "CREATE TABLE IF NOT EXISTS outbox (id TEXT PRIMARY KEY NOT NULL, kind TEXT NOT NULL, entity_id TEXT, payload TEXT NOT NULL, created_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 0, status TEXT NOT NULL DEFAULT 'waiting', last_error TEXT)",
  ],
  // M4 Inventory: the asset columns the lists filter, sort and search on, and the small tables the screens keep.
  [
    ...['tag_state', 'custodian_employee_id', 'sub_category_id', 'serial_number', 'condition', 'last_seen_at', 'last_seen_location_id', 'location_path', 'search_text'].map((c) => `ALTER TABLE assets ADD COLUMN ${c} TEXT`),
    'CREATE INDEX IF NOT EXISTS ix_assets_tag_state ON assets (tag_state)',
    'CREATE INDEX IF NOT EXISTS ix_assets_category ON assets (category_id, sub_category_id)',
    'CREATE INDEX IF NOT EXISTS ix_assets_custodian ON assets (custodian_employee_id)',
    'CREATE INDEX IF NOT EXISTS ix_assets_last_seen ON assets (last_seen_at)',
    'CREATE INDEX IF NOT EXISTS ix_assets_path ON assets (location_path)',
    'CREATE INDEX IF NOT EXISTS ix_assets_name ON assets (name COLLATE NOCASE)',
    // What the server told us about one asset that the handheld does not keep for every asset: history, audits, files, custody.
    'CREATE TABLE IF NOT EXISTS asset_details (asset_id TEXT PRIMARY KEY NOT NULL, fetched_at INTEGER NOT NULL, json TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS recent_assets (asset_id TEXT PRIMARY KEY NOT NULL, viewed_at INTEGER NOT NULL)',
    'CREATE TABLE IF NOT EXISTS recent_searches (query TEXT PRIMARY KEY NOT NULL, searched_at INTEGER NOT NULL)',
    // Locations kept on this handheld, and why (task = cannot be removed by hand).
    'CREATE TABLE IF NOT EXISTS offline_locations (location_id TEXT PRIMARY KEY NOT NULL, reason TEXT NOT NULL, asset_count INTEGER NOT NULL DEFAULT 0, downloaded_at INTEGER)',
    // Old rows lack the new columns: download assets again (rows are replaced in place, so lists keep working meanwhile).
    "DELETE FROM sync_cursors WHERE stream IN ('assets', 'asset-tags')",
  ],
  // M5 Scan: audit sessions kept on the handheld until the server has them. Every read is saved as it arrives.
  [
    'CREATE TABLE IF NOT EXISTS scan_sessions (id TEXT PRIMARY KEY NOT NULL, purpose TEXT NOT NULL, location_id TEXT NOT NULL, location_path TEXT NOT NULL, location_name TEXT NOT NULL, task_id TEXT, status TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, active_ms INTEGER NOT NULL DEFAULT 0, resumed_at INTEGER, last_new_at INTEGER, power INTEGER, read_mode TEXT, note TEXT, expected_count INTEGER NOT NULL DEFAULT 0, chosen_by TEXT, place_confirmed INTEGER NOT NULL DEFAULT 0, partial INTEGER NOT NULL DEFAULT 0, confirmed INTEGER NOT NULL DEFAULT 0, branch_id TEXT, server_result TEXT)',
    'CREATE INDEX IF NOT EXISTS ix_scan_sessions_status ON scan_sessions (status, started_at)',
    'CREATE TABLE IF NOT EXISTS scan_expected (session_id TEXT NOT NULL, asset_id TEXT NOT NULL, epc TEXT, home_location_id TEXT, PRIMARY KEY (session_id, asset_id))',
    'CREATE TABLE IF NOT EXISTS scan_reads (session_id TEXT NOT NULL, epc TEXT NOT NULL, class TEXT NOT NULL, asset_id TEXT, home_location_id TEXT, first_seen INTEGER NOT NULL, last_seen INTEGER NOT NULL, rssi INTEGER, reads INTEGER NOT NULL DEFAULT 1, PRIMARY KEY (session_id, epc))',
    'CREATE INDEX IF NOT EXISTS ix_scan_reads_class ON scan_reads (session_id, class, first_seen)',
    'CREATE TABLE IF NOT EXISTS scan_decisions (session_id TEXT NOT NULL, item_key TEXT NOT NULL, result TEXT NOT NULL, action TEXT NOT NULL, linked_asset_id TEXT, location_id TEXT, new_asset TEXT, decided_at INTEGER NOT NULL, PRIMARY KEY (session_id, item_key))',
  ],  // M5 decisions: a short note on a decision (why a tag was reported), and the report note's tick.
  [
    'ALTER TABLE scan_decisions ADD COLUMN note TEXT',
  ],
  // M6 Tasks: the audits this person ran on any handheld (A-07), as the server last said, kept for offline.
  [
    // A-03: an asset marked found by its barcode or QR because its tag did not answer
    'ALTER TABLE scan_reads ADD COLUMN barcode TEXT',
    'CREATE TABLE IF NOT EXISTS my_audits (id TEXT PRIMARY KEY NOT NULL, task_id TEXT, status TEXT NOT NULL, started_at TEXT, submitted_at TEXT, data TEXT NOT NULL, fetched_at INTEGER NOT NULL)',
  ],
  // M6 Tag assign (bulk): local tagging runs saved after every read so a run survives closing the app.
  [
    'CREATE TABLE IF NOT EXISTS tag_runs (id TEXT PRIMARY KEY NOT NULL, job_id TEXT, client_job_id TEXT NOT NULL, branch_id TEXT NOT NULL, scope_kind TEXT NOT NULL, scope_id TEXT, scope_label TEXT NOT NULL, batch_code TEXT, method TEXT NOT NULL, status TEXT NOT NULL, started_at INTEGER NOT NULL, finished_at INTEGER, target_count INTEGER NOT NULL DEFAULT 0, done_count INTEGER NOT NULL DEFAULT 0, skipped_count INTEGER NOT NULL DEFAULT 0, problem_count INTEGER NOT NULL DEFAULT 0, due_date TEXT, from_task INTEGER NOT NULL DEFAULT 0)',
    'CREATE INDEX IF NOT EXISTS ix_tag_runs_status ON tag_runs (status, started_at)',
    "CREATE TABLE IF NOT EXISTS tag_run_items (run_id TEXT NOT NULL, asset_id TEXT NOT NULL, sequence INTEGER NOT NULL, code TEXT NOT NULL, name TEXT NOT NULL, place TEXT, path TEXT, barcode TEXT, qr TEXT, planned_epc TEXT, print_batch_item_id TEXT, needed_tag_type_id TEXT, needed_tag_type_name TEXT, needed_tag_type_prefixes TEXT, state TEXT NOT NULL DEFAULT 'pending', epc TEXT, problem_kind TEXT, reason TEXT, note TEXT, updated_at INTEGER, sent INTEGER NOT NULL DEFAULT 0, outbox_id TEXT, PRIMARY KEY (run_id, asset_id))",
    'CREATE INDEX IF NOT EXISTS ix_tag_run_items_run ON tag_run_items (run_id, state, sequence)',
  ],
  // M6 Find missing & Transfers: cached transfer details, persistent transfer scans, and local find-search notes.
  [
    'CREATE TABLE IF NOT EXISTS transfer_cache (transfer_id TEXT PRIMARY KEY NOT NULL, branch_id TEXT NOT NULL, direction TEXT NOT NULL, status TEXT NOT NULL, data TEXT NOT NULL, items_json TEXT NOT NULL, fetched_at INTEGER NOT NULL)',
    'CREATE INDEX IF NOT EXISTS ix_transfer_cache_branch ON transfer_cache (branch_id, direction)',
    'CREATE TABLE IF NOT EXISTS transfer_scans (transfer_id TEXT NOT NULL, mode TEXT NOT NULL, asset_id TEXT NOT NULL, epc TEXT, kind TEXT NOT NULL, damaged INTEGER NOT NULL DEFAULT 0, scanned_at INTEGER NOT NULL, PRIMARY KEY (transfer_id, mode, asset_id))',
    'CREATE TABLE IF NOT EXISTS find_notes (id TEXT PRIMARY KEY NOT NULL, asset_id TEXT NOT NULL, location_id TEXT, kind TEXT NOT NULL, note TEXT NOT NULL, created_at INTEGER NOT NULL)',
    'CREATE INDEX IF NOT EXISTS ix_find_notes_asset ON find_notes (asset_id, created_at)',
  ],
  // M9 Sync: conflicts surfaced on SY-03 when the server answers 409 for an offline upload.
  [
    "CREATE TABLE IF NOT EXISTS sync_conflicts (id TEXT PRIMARY KEY NOT NULL, outbox_id TEXT, kind TEXT NOT NULL, entity_type TEXT NOT NULL, entity_id TEXT NOT NULL, label TEXT NOT NULL, mine_json TEXT NOT NULL, server_reason TEXT NOT NULL, server_json TEXT, status TEXT NOT NULL DEFAULT 'open', resolution TEXT, created_at INTEGER NOT NULL, resolved_at INTEGER)",
    'CREATE INDEX IF NOT EXISTS ix_sync_conflicts_status ON sync_conflicts (status, created_at)',
  ],
  // Scan v2 (S4 / §7): local columns, indexes, location_counts rollup table, and print_batches cache.
  [
    'ALTER TABLE assets ADD COLUMN code_suffix TEXT',
    'ALTER TABLE assets ADD COLUMN qr_value TEXT',
    'CREATE INDEX IF NOT EXISTS ix_assets_code_suffix ON assets (code_suffix)',
    'CREATE INDEX IF NOT EXISTS ix_assets_qr_value ON assets (qr_value)',
    'ALTER TABLE asset_tags ADD COLUMN label_barcode TEXT',
    'ALTER TABLE asset_tags ADD COLUMN label_qr TEXT',
    'ALTER TABLE asset_tags ADD COLUMN replace_reason TEXT',
    'ALTER TABLE asset_tags ADD COLUMN replace_note TEXT',
    'ALTER TABLE asset_tags ADD COLUMN replaced_by_tag_id TEXT',
    'CREATE INDEX IF NOT EXISTS ix_asset_tags_label_qr ON asset_tags (label_qr)',
    'CREATE INDEX IF NOT EXISTS ix_asset_tags_label_bc ON asset_tags (label_barcode)',
    'ALTER TABLE locations ADD COLUMN location_tag_qr TEXT',
    'ALTER TABLE locations ADD COLUMN has_children INTEGER NOT NULL DEFAULT 0',
    'CREATE INDEX IF NOT EXISTS ix_locations_qr ON locations (location_tag_qr)',
    'ALTER TABLE scan_sessions ADD COLUMN not_tagged_count INTEGER NOT NULL DEFAULT 0',
    'ALTER TABLE scan_sessions ADD COLUMN tag_method TEXT',
    'ALTER TABLE scan_sessions ADD COLUMN print_batch_id TEXT',
    "ALTER TABLE scan_reads ADD COLUMN source TEXT NOT NULL DEFAULT 'rfid'",
    'ALTER TABLE scan_reads ADD COLUMN weak INTEGER NOT NULL DEFAULT 0',
    'CREATE TABLE IF NOT EXISTS location_counts (location_id TEXT PRIMARY KEY NOT NULL, total INTEGER NOT NULL DEFAULT 0, tagged INTEGER NOT NULL DEFAULT 0, not_tagged INTEGER NOT NULL DEFAULT 0, updated_at INTEGER NOT NULL DEFAULT 0)',
    'CREATE TABLE IF NOT EXISTS print_batches (id TEXT PRIMARY KEY NOT NULL, batch_code TEXT NOT NULL, status TEXT NOT NULL, total_items INTEGER NOT NULL DEFAULT 0, applied_items INTEGER NOT NULL DEFAULT 0, created_at TEXT, data TEXT NOT NULL)',
    'CREATE TABLE IF NOT EXISTS print_batch_items (id TEXT PRIMARY KEY NOT NULL, print_batch_id TEXT NOT NULL, asset_id TEXT NOT NULL, epc_planned TEXT NOT NULL, label_barcode TEXT, label_qr TEXT, state TEXT NOT NULL, location_id TEXT, location_name TEXT)',
    'CREATE INDEX IF NOT EXISTS ix_pbi_batch ON print_batch_items (print_batch_id, state)',
    'CREATE INDEX IF NOT EXISTS ix_pbi_epc ON print_batch_items (epc_planned)',
    'CREATE INDEX IF NOT EXISTS ix_pbi_qr ON print_batch_items (label_qr)',
    'CREATE INDEX IF NOT EXISTS ix_pbi_bc ON print_batch_items (label_barcode)',
  ],
];

/** Tables whose rows come from a server stream, and the columns copied out of each server row (snake_case, as sent). */
export type TableSpec = { table: string; columns: string[]; derived?: Record<string, (row: Record<string, unknown>) => string | null> };
export const TABLES = {
  categories: { table: 'categories', columns: ['name', 'sort_order'] },
  'sub-categories': { table: 'sub_categories', columns: ['category_id', 'name'] },
  'lookup-values': { table: 'lookup_values', columns: ['list_type', 'label', 'sort_order'] },
  'tag-types': { table: 'tag_types', columns: ['name'] },
  employees: { table: 'employees', columns: ['employee_code', 'full_name'] },
  locations: { table: 'locations', columns: ['parent_id', 'path', 'name', 'expected_asset_count', 'next_audit_due', 'last_audited_at', 'location_tag_qr', 'has_children'] },
  assets: {
    table: 'assets',
    columns: ['asset_code', 'name', 'category_id', 'location_id', 'status', 'current_epc', 'barcode_value', 'qr_value', 'code_suffix', 'last_audited_at', 'missing_since', 'tag_state', 'custodian_employee_id', 'sub_category_id', 'serial_number', 'condition', 'last_seen_at', 'last_seen_location_id', 'location_path'],
    derived: { search_text: (r) => searchText(r) },
  },
  'asset-tags': { table: 'asset_tags', columns: ['asset_id', 'epc', 'state', 'label_barcode', 'label_qr', 'replace_reason', 'replace_note', 'replaced_by_tag_id'] },
  missing: { table: 'missing_cases', columns: ['asset_id', 'category_id', 'home_location_id', 'status', 'missing_since', 'recovered_at', 'book_value'] },
} as const satisfies Record<string, TableSpec>;
export type CursorStream = keyof typeof TABLES;

export const REPLACE_TABLES = {
  auditTasks: { table: 'audit_tasks', columns: ['location_id', 'due_date', 'status'] },
  taggingJobs: { table: 'tagging_jobs', columns: ['due_date', 'status'] },
  transfers: { table: 'transfers', columns: ['needed_by', 'status'] },
  checkouts: { table: 'checkouts', columns: ['due_at', 'status'] },
  watchlists: { table: 'watchlists', columns: ['name'] },
  hits: { table: 'watchlist_hits', columns: ['watchlist_id', 'asset_id', 'seen_at'] },
  rows: { table: 'notifications', columns: ['created_at', 'read_at'] },
} as const satisfies Record<string, TableSpec>;
