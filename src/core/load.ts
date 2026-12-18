import { join } from "node:path";
import { existsSync } from "node:fs";
import type { SourceEntity, SourceEnum } from "./types.ts";
import type { Column, TableMap } from "./mapping.ts";
import { enumLookup, transformRecords, type Row, type TransformStats } from "./transform.ts";
import { ndjsonName, readNdjson } from "./ndjson.ts";

/**
 * Turns exported NDJSON into INSERT OR REPLACE statements keyed on the record id. A row that already exists is replaced
 * by the same values, so running a load twice leaves the database as it was after the first. Nothing is dropped or deleted.
 */

export interface LoadEntity {
  entity: SourceEntity;
  map: TableMap;
}

/** Records read per step: the unit that bounds memory, whatever the size of the export. */
const RECORDS_PER_STEP = 500;
/** D1 allows 100 KB per statement. 20,000 characters stays under it even for text that takes 4 bytes a character. */
export const MAX_STATEMENT_CHARS = 20_000;
export const MAX_ROWS_PER_STATEMENT = 50;

export interface LoadSummary {
  /** Rows written per table. */
  tables: Record<string, number>;
  /** Types in the schema that have no file in the folder. */
  missingFiles: string[];
  stats: TransformStats;
}

export const freshSummary = (): LoadSummary => ({ tables: {}, missingFiles: [], stats: { records: 0, unmapped: {}, unknownLabels: {}, missingBooleans: 0 } });

/** A value as an SQL literal. Text is single-quoted with quotes doubled; a NUL character, which SQLite text cannot hold in a literal, is dropped. */
export function sqlLiteral(v: unknown): string {
  if (v === null || v === undefined) return "NULL";
  if (typeof v === "number") return Number.isFinite(v) ? String(v) : "NULL";
  if (typeof v === "boolean") return v ? "1" : "0";
  return `'${String(v).replace(/\u0000/g, "").replace(/'/g, "''")}'`;
}

/** Multi-row INSERT OR REPLACE statements for one table, each within the statement size limits. */
export function insertStatements(table: string, columns: string[], rows: Row[]): string[] {
  const head = `INSERT OR REPLACE INTO ${table} (${columns.join(", ")}) VALUES\n`;
  const out: string[] = [];
  let cur: string[] = [];
  let size = head.length;
  const flush = () => {
    if (cur.length) out.push(`${head}${cur.join(",\n")};`);
    cur = [];
    size = head.length;
  };
  for (const r of rows) {
    const tuple = `(${columns.map((c) => sqlLiteral(r[c])).join(", ")})`;
    if (cur.length && (cur.length >= MAX_ROWS_PER_STATEMENT || size + tuple.length + 2 > MAX_STATEMENT_CHARS)) flush();
    cur.push(tuple);
    size += tuple.length + 2;
  }
  flush();
  return out;
}

export interface LoadOptions {
  dir: string;
  entities: LoadEntity[];
  enums: SourceEnum[];
}

/**
 * Every statement of the load, in order, one table at a time, read from disk in small steps. The summary fills in as the
 * generator runs, so a dry run can count rows by walking the generator and discarding the text.
 */
export async function* loadStatements(o: LoadOptions, summary: LoadSummary): AsyncGenerator<{ table: string; sql: string }> {
  const lookup = enumLookup(o.enums);
  for (const le of o.entities) {
    const file = join(o.dir, ndjsonName(le.entity.apiType));
    if (!existsSync(file)) {
      summary.missingFiles.push(le.entity.apiType);
      continue;
    }
    const tables: { table: string; columns: Column[] }[] = [{ table: le.map.table, columns: le.map.columns }, ...le.map.extensions];
    for (const tb of tables) summary.tables[tb.table] ??= 0;
    let batch: Record<string, unknown>[] = [];
    const drain = function* () {
      const t = transformRecords(le.entity, le.map, batch, lookup);
      batch = [];
      summary.stats.records += t.stats.records;
      summary.stats.missingBooleans += t.stats.missingBooleans;
      for (const [k, n] of Object.entries(t.stats.unmapped)) summary.stats.unmapped[`${le.entity.apiType}.${k}`] = (summary.stats.unmapped[`${le.entity.apiType}.${k}`] ?? 0) + n;
      for (const [k, n] of Object.entries(t.stats.unknownLabels)) summary.stats.unknownLabels[k] = (summary.stats.unknownLabels[k] ?? 0) + n;
      for (const tb of tables) {
        const rows = t.rows.get(tb.table) ?? [];
        if (!rows.length) continue;
        summary.tables[tb.table] = (summary.tables[tb.table] ?? 0) + rows.length;
        for (const sql of insertStatements(tb.table, tb.columns.map((c) => c.name), rows)) yield { table: tb.table, sql };
      }
    };
    for await (const rec of readNdjson(file)) {
      batch.push(rec);
      if (batch.length >= RECORDS_PER_STEP) yield* drain();
    }
    if (batch.length) yield* drain();
  }
}
