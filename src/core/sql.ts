import type { TableMap } from "./mapping.ts";
import type { SourceEnum } from "./types.ts";
import { snake } from "./naming.ts";

/** Renders mapped tables as SQLite DDL for D1. Deterministic text. Only ever CREATE ... IF NOT EXISTS: nothing is dropped or altered. */

const colLine = (c: { name: string; sql: string }) => `  ${c.name} ${c.sql}`;

function createTable(name: string, cols: { name: string; sql: string }[]): string {
  return `CREATE TABLE IF NOT EXISTS ${name} (\n${cols.map(colLine).join(",\n")}\n);`;
}

/** One statement per entry, each ending in a semicolon. */
export function renderTableStatements(m: TableMap): string[] {
  const out: string[] = [createTable(m.table, m.columns)];
  for (const e of m.extensions) out.push(createTable(e.table, e.columns));
  for (const i of m.indexes) out.push(`CREATE INDEX IF NOT EXISTS ${i.name} ON ${i.table}(${i.columns.join(", ")});`);
  return out;
}

const q = (s: string) => `'${s.replace(/'/g, "''").replace(/\u0000/g, "")}'`;

/** One lookup table per option set: key and label. Written with INSERT OR REPLACE, so repeating it changes nothing. */
export function renderEnumStatements(e: SourceEnum): string[] {
  const t = `enum_${snake(e.key)}`;
  const out = [
    createTable(t, [
      { name: "key", sql: "TEXT PRIMARY KEY" },
      { name: "label", sql: "TEXT NOT NULL" },
      { name: "position", sql: "INTEGER NOT NULL" },
    ]),
  ];
  if (e.values.length) {
    const rows = e.values.map((v, i) => `(${q(v.key)}, ${q(v.label)}, ${i})`).join(",\n  ");
    out.push(`INSERT OR REPLACE INTO ${t} (key, label, position) VALUES\n  ${rows};`);
  }
  return out;
}
