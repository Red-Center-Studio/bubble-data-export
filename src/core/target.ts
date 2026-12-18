/** Where SQL goes when it is applied to a database. The only real implementation is the D1 REST client in src/target/. */
export interface QueryResult {
  rows: Record<string, unknown>[];
  changes: number;
}

export interface TargetDb {
  /** One statement. */
  run(sql: string): Promise<QueryResult>;
}
