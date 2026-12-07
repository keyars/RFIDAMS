/** The few database calls the app uses, so the sync logic can be tested without a native database. */
export type SqlValue = string | number | null;
export interface Db {
  run(sql: string, params?: SqlValue[]): Promise<void>;
  all<T = Record<string, unknown>>(sql: string, params?: SqlValue[]): Promise<T[]>;
  /** Everything inside `fn` happens together or not at all. */
  transaction<T>(fn: (tx: Db) => Promise<T>): Promise<T>;
}
