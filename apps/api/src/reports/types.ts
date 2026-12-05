import type { PoolClient } from 'pg';
import type { AuthSessionContext } from '../middleware/auth.js';

export type ColumnType = 'text' | 'int' | 'num' | 'pct' | 'money' | 'date' | 'datetime' | 'status';

export interface Column {
  key: string;
  label: string;
  type?: ColumnType;
  /** Removed from every response and file without asset.view_financial */
  money?: boolean;
  sortable?: boolean;
  /** Never null, so paging can compare (sort value, id) as one row */
  notNull?: boolean;
  /** `to` + row[id] makes the cell a link in the app */
  link?: { to: string; id: string };
}

export type Row = Record<string, unknown>;

export interface Kpi {
  label: string;
  value: number | string | null;
  type?: ColumnType;
  sub?: string;
  money?: boolean;
  tone?: 'danger' | 'warning' | 'success';
}

export interface Chart {
  type: 'bar' | 'stacked' | 'hbar' | 'line' | 'donut';
  title: string;
  unit: 'pct' | 'int' | 'money';
  x: string;
  series: Array<{ key: string; label: string; money?: boolean }>;
  data: Row[];
}

export interface Table {
  title: string;
  columns: Column[];
  rows: Row[];
  total?: Row;
  /** Set when the screen shows only part of the rows; exports carry all of them */
  truncated?: number;
}

export interface Summary {
  kpis?: Kpi[];
  charts?: Chart[];
  tables?: Table[];
  notes?: string[];
}

export interface Detail {
  title: string;
  subtitle?: string;
  facts: Array<{ label: string; value: unknown; type?: ColumnType; money?: boolean }>;
  sections: Table[];
}

export interface Option {
  value: string;
  label: string;
}

export interface FilterDef {
  key: string;
  label: string;
  type: 'select' | 'subject';
  /** What a value looks like. Select filters with fixed options accept only those. */
  kind?: 'uuid' | 'code' | 'int';
  options?: Option[] | ((ctx: ReportContext) => Promise<Option[]>);
  default?: string;
  money?: boolean;
  /** Hidden until added with "+ Filter" */
  optional?: boolean;
}

/** Positional query parameters. `p(value)` returns the placeholder for it. */
export type Params = (value: unknown) => string;

export interface Period {
  key: string;
  from: string | null;
  to: string;
  label: string;
}

export interface ReportContext {
  client: PoolClient;
  auth: AuthSessionContext;
  timeZone: string;
  currency: string;
  fiscalStartMonth: number;
  /** Today in the company time zone, yyyy-mm-dd */
  today: string;
  money: boolean;
  filters: Record<string, string>;
  period: Period;
  compare: Period | null;
  /** Branches the result is limited to; null means every branch */
  branchIds: string[] | null;
  /** True while building a file: detail sections are not cut short */
  exporting: boolean;
  /** Branch condition for a column. Always TRUE only for company-wide users with no branch filter. */
  branch(p: Params, column: string): string;
  /** Timestamp column inside the period, using company-local day boundaries */
  during(p: Params, column: string, period?: Period): string;
  /** Date column inside the period */
  onDate(p: Params, column: string, period?: Period): string;
  /** timestamptz formatted as company-local text */
  local(p: Params, column: string, withTime?: boolean): string;
  query<T extends Row = Row>(build: (p: Params) => string): Promise<T[]>;
}

export interface ListDef {
  title?: string;
  columns: Column[];
  /** Must return a column `rid` unique per row, plus one column per `columns` key */
  sql(ctx: ReportContext, p: Params): string;
  sort: { key: string; dir: 'asc' | 'desc' };
  /** Very large list whose sortable columns are all indexed */
  indexOrder?: boolean;
}

export interface ReportDef {
  key: string;
  /** Adds the Period filter, with this default */
  period?: string;
  /** Adds a second "Compared with" period */
  compare?: string;
  filters?: FilterDef[];
  /** Work needed before the list query can be built */
  prepare?(ctx: ReportContext): Promise<void>;
  summary?(ctx: ReportContext): Promise<Summary>;
  list?: ListDef;
  subject?: { label: string; search(ctx: ReportContext, term: string): Promise<Option[]> };
  detail?(ctx: ReportContext, id: string): Promise<Detail | null>;
  /** Opening the report is written to the activity log */
  sensitive?: boolean;
}
