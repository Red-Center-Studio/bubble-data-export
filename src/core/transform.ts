import type { SourceEntity, SourceEnum, SourceField } from "./types.ts";
import type { Column, TableMap } from "./mapping.ts";

/**
 * Source records to table rows, by the mapping rules. Pure: no I/O, so load and the tests share one definition.
 * Every row holds every column of its table, so an INSERT OR REPLACE writes a complete row.
 */

export type Row = Record<string, unknown>;

export interface TransformStats {
  records: number;
  /** Keys present in records that no field covers, with how many records had each. */
  unmapped: Record<string, number>;
  unknownLabels: Record<string, number>;
  missingBooleans: number;
}

export interface TransformResult {
  rows: Map<string, Row[]>;
  stats: TransformStats;
}

/** Bubble keys present on every record or handled elsewhere, not fields of the data type. */
const KNOWN_EXTRAS = new Set(["_id", "authentication", "user_signed_up"]);

/** Label to key per option set. A label two options share maps to null: it cannot be told apart, so it is kept as the label and counted. */
export type EnumLookup = Map<string, Map<string, string | null>>;

export function enumLookup(enums: SourceEnum[]): EnumLookup {
  return new Map(
    enums.map((e) => {
      const m = new Map<string, string | null>();
      for (const v of e.values) m.set(v.label, m.has(v.label) && m.get(v.label) !== v.key ? null : v.key);
      return [e.key, m];
    }),
  );
}

/** One option value, from the label the Data API returns to the stored key. */
function mapLabel(f: SourceField, s: string, enums: EnumLookup, stats: TransformStats): string {
  const m = f.enum ? enums.get(f.enum) : undefined;
  const hit = m?.get(s);
  if (typeof hit === "string") return hit;
  const note = hit === null ? `${f.enum ?? "?"}:${s} (two options share this label)` : [...(m?.values() ?? [])].includes(s) ? null : `${f.enum ?? "?"}:${s}`;
  if (note) stats.unknownLabels[note] = (stats.unknownLabels[note] ?? 0) + 1;
  return s;
}

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Bubble file URLs come without a scheme (//hash.cdn.bubble.io/...). */
export function normalizeUrl(u: unknown): string | null {
  if (typeof u !== "string") return null;
  const t = u.trim();
  if (!t) return null;
  return t.startsWith("//") ? `https:${t}` : t;
}

function pair(v: unknown): [unknown, unknown] {
  if (Array.isArray(v)) return [v[0] ?? null, v[1] ?? null];
  if (isObj(v)) return [v.start ?? null, v.end ?? null];
  return [null, null];
}

const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) ? v : typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v)) ? Number(v) : null);
const text = (v: unknown) => (v === undefined || v === null ? null : typeof v === "string" ? v : typeof v === "number" || typeof v === "boolean" ? String(v) : JSON.stringify(v));

export function transformRecords(entity: SourceEntity, map: TableMap, records: Record<string, unknown>[], enums: EnumLookup): TransformResult {
  const result: TransformResult = { rows: new Map(), stats: { records: 0, unmapped: {}, unknownLabels: {}, missingBooleans: 0 } };
  const fields = new Map(entity.fields.map((f) => [f.key, f]));
  const known = new Set(entity.fields.map((f) => f.apiName));
  const tables: { table: string; columns: Column[] }[] = [{ table: map.table, columns: map.columns }, ...map.extensions];

  for (const rec of records) {
    const id = typeof rec._id === "string" && rec._id ? rec._id : null;
    if (!id) continue;
    result.stats.records++;
    for (const k of Object.keys(rec)) {
      if (!known.has(k) && !KNOWN_EXTRAS.has(k)) result.stats.unmapped[k] = (result.stats.unmapped[k] ?? 0) + 1;
    }
    for (const t of tables) {
      const row: Row = { id };
      for (const col of t.columns) {
        if (col.name === "id") continue;
        row[col.name] = null;
        if (col.synthetic === "email_confirmed") {
          const a = rec.authentication;
          row[col.name] = isObj(a) && isObj(a.email) && a.email.email_confirmed === true ? 1 : 0;
          continue;
        }
        if (col.synthetic === "signed_up") {
          row[col.name] = rec.user_signed_up === true ? 1 : 0;
          continue;
        }
        const f = col.field ? fields.get(col.field) : undefined;
        if (!f) continue;
        if (col.part === "id") {
          const v = rec[f.apiName];
          row[col.name] = typeof v === "string" && v ? v : null;
          continue;
        }
        row[col.name] = value(f, col, rec, enums, result.stats);
      }
      const list = result.rows.get(t.table) ?? [];
      list.push(row);
      result.rows.set(t.table, list);
    }
  }
  return result;
}

function value(f: SourceField, col: Column, rec: Record<string, unknown>, enums: EnumLookup, stats: TransformStats): unknown {
  let v = rec[f.apiName];
  if (f.type === "email" && v === undefined) {
    const a = rec.authentication;
    v = isObj(a) && isObj(a.email) ? a.email.email : undefined;
  }
  switch (col.part) {
    case "json":
      if (f.type === "enum" && f.list && Array.isArray(v)) return JSON.stringify(v.map((x) => (typeof x === "string" ? mapLabel(f, x, enums, stats) : x)));
      return v === undefined || v === null ? null : JSON.stringify(v);
    case "start":
      return pair(v)[0];
    case "end":
      return pair(v)[1];
    case "ms":
      return num(v);
    case "legacy":
      return normalizeUrl(v);
    case "address":
      return isObj(v) ? text(v.address) : text(v);
    case "lat":
      return isObj(v) ? num(v.lat) : null;
    case "lng":
      return isObj(v) ? num(v.lng) : null;
    default:
      break;
  }
  switch (f.type) {
    case "boolean":
      if (v === undefined || v === null) stats.missingBooleans++;
      return v === true || v === "yes" ? 1 : 0;
    case "number":
      return num(v);
    case "enum": {
      const s = text(v);
      return s === null ? null : mapLabel(f, s, enums, stats);
    }
    default:
      return text(v);
  }
}
