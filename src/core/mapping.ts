import type { SourceEntity, SourceField, SourceSchema } from "./types.ts";
import { snake, sqlIdent } from "./naming.ts";

/**
 * Bubble data to SQLite (D1) mapping rules. Pure: the same input always gives the same tables.
 *
 * The tables carry no foreign keys and no cascades, and lists are stored as JSON text. That keeps every load a plain
 * INSERT OR REPLACE keyed on the record id, so repeating a load never deletes or reorders anything.
 *
 * D1 limits that shape the mapping: 100 columns per table, 100 KB per statement, 10 GB per database.
 */
export const D1_MAX_COLUMNS = 100;
/** Columns per table before a type is split into extension tables, leaving room to add a column later. */
export const PLAN_MAX_COLUMNS = 90;

/** Stands for a column's own final name inside its SQL, since a column can be renamed to stay unique. */
const SELF = "@@";

export interface Column {
  name: string;
  sql: string; // type and constraints, e.g. "INTEGER NOT NULL DEFAULT 0 CHECK (x IN (0,1))"
  field?: string; // source field key
  /** A column the source has no field for, filled from the user record's login data (never from a password). */
  synthetic?: "email_confirmed" | "signed_up";
  /** What part of the source field this column holds. */
  part?: "plain" | "id" | "json" | "start" | "end" | "ms" | "legacy" | "address" | "lat" | "lng";
  /** Table the column refers to; used for an index, not a foreign key. */
  references?: string;
  note?: string;
}

export interface TableMap {
  entity: string;
  table: string;
  columns: Column[];
  /** Overflow tables when the entity has more columns than one D1 table allows. Each has id + some columns. */
  extensions: { table: string; columns: Column[] }[];
  indexes: { name: string; table: string; columns: string[] }[];
  notes: string[];
}

export interface MappingOptions {
  /** Columns per table before a type is split into extension tables. Default PLAN_MAX_COLUMNS. */
  maxColumns?: number;
  skipFields?: string[]; // "entity.field"
  /** Every table and index name already taken in this database (tables, indexes and views share one namespace). */
  names?: Set<string>;
}

/** Every name an app's own tables must avoid: one lookup table per option set. */
export function reservedNames(schema: SourceSchema): string[] {
  return schema.enums.map((e) => `enum_${snake(e.key)}`);
}

export function tableName(entity: SourceEntity): string {
  if (entity.isUser || entity.key === "user") return "users";
  const s = snake(entity.key);
  // A reserved word becomes its plural (order to orders, match to matches), which reads better than order_.
  return sqlIdent(s) === s ? s : plural(s);
}

/** English plural of a snake_case name: match to matches, entry to entries, check to checks. */
export function plural(s: string): string {
  if (/(s|x|z|ch|sh)$/.test(s)) return `${s}es`;
  if (/[^aeiou]y$/.test(s)) return `${s.slice(0, -1)}ies`;
  return `${s}s`;
}

function columnsFor(f: SourceField, tables: Map<string, string>): Column[] {
  const c = sqlIdent(f.key);
  // Composite columns (window_start, photo_url) are built from the plain name: only a bare column can clash with a keyword.
  const b = snake(f.key);
  if (f.list) {
    return [{ name: c, sql: `TEXT CHECK (${SELF} IS NULL OR json_valid(${SELF}))`, field: f.key, part: "json", note: `list of ${f.type}, JSON array` }];
  }
  switch (f.type) {
    case "text":
    case "email":
      return [{ name: c, sql: "TEXT", field: f.key, part: "plain" }];
    case "number":
      return [{ name: c, sql: "REAL", field: f.key, part: "plain" }];
    case "boolean":
      return [{ name: c, sql: `INTEGER NOT NULL DEFAULT 0 CHECK (${SELF} IN (0, 1))`, field: f.key, part: "plain", note: "missing means 0, as in the source" }];
    case "date":
      return [{ name: c, sql: "TEXT", field: f.key, part: "plain", note: "ISO 8601 UTC" }];
    case "date_range":
    case "number_range": {
      const t = f.type === "date_range" ? "TEXT" : "REAL";
      return [{ name: `${b}_start`, sql: t, field: f.key, part: "start" }, { name: `${b}_end`, sql: t, field: f.key, part: "end" }];
    }
    case "date_interval":
      return [{ name: `${b}_ms`, sql: "INTEGER", field: f.key, part: "ms", note: "date interval in milliseconds" }];
    case "reference": {
      const target = tables.get(f.ref ?? "");
      const name = sqlIdent(`${f.key}_id`);
      return [{ name, sql: "TEXT", field: f.key, part: "id", ...(target ? { references: target } : { note: `refers to ${f.ref}, which is not exported` }) }];
    }
    case "enum":
      return [{ name: c, sql: "TEXT", field: f.key, part: "plain", note: `option set ${f.enum}, stored by its key` }];
    case "file":
    case "image":
      return [{ name: `${b}_url`, sql: "TEXT", field: f.key, part: "legacy", note: "the file's address in the source; the file itself is not copied" }];
    case "geographic_address":
      return [
        { name: `${b}_address`, sql: "TEXT", field: f.key, part: "address" },
        { name: `${b}_lat`, sql: "REAL", field: f.key, part: "lat" },
        { name: `${b}_lng`, sql: "REAL", field: f.key, part: "lng" },
      ];
    default:
      return [{ name: c, sql: "TEXT", field: f.key, part: "json", note: `unknown source type ${f.sourceType ?? ""}, stored as JSON text` }];
  }
}

/** Built-in fields have fixed columns. */
function builtInColumns(f: SourceField, usersTable: string | undefined): Column[] | null {
  switch (f.key) {
    case "created_at":
      return [{ name: "created_at", sql: "TEXT", field: f.key, part: "plain", note: "ISO 8601 UTC" }];
    case "updated_at":
      return [{ name: "updated_at", sql: "TEXT", field: f.key, part: "plain", note: "ISO 8601 UTC" }];
    case "created_by":
      return [{ name: "created_by_id", sql: "TEXT", field: f.key, part: "id", ...(usersTable ? { references: usersTable } : {}) }];
    case "slug":
      return [{ name: "slug", sql: "TEXT", field: f.key, part: "plain" }];
    case "email":
      return [{ name: "email", sql: "TEXT", field: f.key, part: "plain" }];
    default:
      return null;
  }
}

export function mapEntity(entity: SourceEntity, tables: Map<string, string>, opts: MappingOptions = {}): TableMap {
  const table = tables.get(entity.key) ?? tableName(entity);
  const names = opts.names ?? new Set<string>([...tables.values()]);
  const alloc = (n: string) => {
    let out = n;
    for (let i = 2; names.has(out); i++) out = `${n}_${i}`;
    names.add(out);
    return out;
  };
  const skip = new Set((opts.skipFields ?? []).filter((s) => s.startsWith(`${entity.key}.`)).map((s) => s.slice(entity.key.length + 1)));
  const usersTable = tables.get("user");
  const notes: string[] = [];
  const builtIn: Column[] = [];
  const own: Column[] = [];
  for (const f of entity.fields) {
    if (skip.has(f.key)) continue;
    const b = f.builtIn ? builtInColumns(f, usersTable) : null;
    if (b) {
      builtIn.push(...b);
      continue;
    }
    own.push(...columnsFor(f, tables));
  }
  // Login facts the Data API returns outside the fields: whether the email was confirmed, whether the user signed up.
  // Placed before the custom fields so they stay in the base table even when the user type is split.
  if (entity.isUser) {
    builtIn.push(
      { name: "email_confirmed", sql: `INTEGER NOT NULL DEFAULT 0 CHECK (${SELF} IN (0, 1))`, synthetic: "email_confirmed", part: "plain", note: "authentication.email.email_confirmed as exported" },
      { name: "signed_up", sql: `INTEGER NOT NULL DEFAULT 0 CHECK (${SELF} IN (0, 1))`, synthetic: "signed_up", part: "plain", note: "user_signed_up as exported" },
    );
  }
  // Column names must be unique even when two fields map to similar names.
  const seen = new Set<string>(["id"]);
  for (const col of [...builtIn, ...own]) {
    let n = col.name;
    for (let i = 2; seen.has(n); i++) n = `${col.name}_${i}`;
    seen.add(n);
    col.name = n;
    col.sql = col.sql.split(SELF).join(n);
  }
  const idCol: Column = { name: "id", sql: "TEXT PRIMARY KEY", note: "the Bubble record's _id" };
  const all = [idCol, ...builtIn, ...own];
  const max = Math.max(4, opts.maxColumns ?? PLAN_MAX_COLUMNS);
  const columns = all.slice(0, max);
  const extensions: TableMap["extensions"] = [];
  for (let i = max, n = 1; i < all.length; i += max - 1, n++) {
    extensions.push({ table: alloc(`${table}_ext${n}`), columns: [{ name: "id", sql: "TEXT PRIMARY KEY" }, ...all.slice(i, i + max - 1)] });
  }
  if (extensions.length) {
    notes.push(`${all.length} columns is more than one D1 table holds (${D1_MAX_COLUMNS}). Split into ${table} plus ${extensions.map((e) => e.table).join(", ")}, joined on id.`);
  }
  const indexes: TableMap["indexes"] = [];
  if (columns.some((c) => c.name === "updated_at")) indexes.push({ name: alloc(`idx_${table}_updated_at`), table, columns: ["updated_at"] });
  for (const t of [{ table, columns }, ...extensions]) {
    for (const c of t.columns) {
      if (c.references && c.name !== "id") indexes.push({ name: alloc(`idx_${t.table}_${c.name}`), table: t.table, columns: [c.name] });
    }
  }
  return { entity: entity.key, table, columns, extensions, indexes, notes };
}

export function tableNames(schema: SourceSchema, skipTypes: string[] = []): Map<string, string> {
  const m = new Map<string, string>();
  const taken = new Set<string>(reservedNames(schema));
  for (const e of schema.entities) {
    if (skipTypes.includes(e.key)) continue;
    let t = tableName(e);
    for (let i = 2; taken.has(t); i++) t = `${tableName(e)}_${i}`;
    taken.add(t);
    m.set(e.key, t);
  }
  return m;
}
