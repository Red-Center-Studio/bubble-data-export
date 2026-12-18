import type { FieldType, SourceEntity, SourceField, SourceSchema } from "./types.ts";
import { snake, uniqueKey } from "./naming.ts";

/**
 * Builds a schema from the records themselves. The Data API's own type list names the types but not their fields, so the
 * fields, their kinds and the types references point to are read from what the records contain. Anything that cannot be
 * told apart safely is stored as text, never guessed narrower.
 */

type Kind = "text" | "number" | "boolean" | "date" | "address" | "unknown" | `ref:${string}`;

export interface TypeRecords {
  apiType: string;
  records: () => AsyncIterable<Record<string, unknown>>;
}

/** A Bubble unique id: milliseconds, an x, then 18 digits. */
const BUBBLE_ID = /^\d{10,}x\d{15,}$/;
const ISO_DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(\.\d+)?Z$/;

const BUILT_INS: Record<string, { key: string; type: FieldType }> = {
  "Created Date": { key: "created_at", type: "date" },
  "Modified Date": { key: "updated_at", type: "date" },
  "Created By": { key: "created_by", type: "reference" },
  Slug: { key: "slug", type: "text" },
};
const SKIP_KEYS = new Set(["_id", "authentication", "user_signed_up"]);

interface FieldStat {
  kinds: Set<Kind>;
  sawList: boolean;
  sawScalar: boolean;
}

function kindOf(v: unknown, idOwner: Map<string, string>): Kind | null {
  if (v === null || v === undefined) return null;
  if (typeof v === "number") return "number";
  if (typeof v === "boolean") return "boolean";
  if (typeof v === "string") {
    if (ISO_DATE.test(v)) return "date";
    const owner = BUBBLE_ID.test(v) ? idOwner.get(v) : undefined;
    return owner ? `ref:${owner}` : "text";
  }
  if (typeof v === "object" && !Array.isArray(v)) {
    const o = v as Record<string, unknown>;
    return "address" in o || "lat" in o || "lng" in o ? "address" : "unknown";
  }
  return "unknown";
}

function settle(stat: FieldStat): { type: FieldType; ref?: string } {
  const kinds = [...stat.kinds];
  if (kinds.length === 1) {
    const k = kinds[0];
    if (k.startsWith("ref:")) return { type: "reference", ref: k.slice(4) };
    if (k === "address") return { type: "geographic_address" };
    return { type: k as "text" | "number" | "boolean" | "date" | "unknown" };
  }
  if (kinds.length === 0) return { type: "text" };
  if (kinds.every((k) => k === "unknown" || k === "address")) return { type: "unknown" };
  // Mixed kinds (a date and some text, ids of two types): text holds all of them without loss.
  return { type: "text" };
}

export async function inferSchema(app: string, types: TypeRecords[]): Promise<SourceSchema> {
  const idOwner = new Map<string, string>();
  for (const t of types) for await (const r of t.records()) if (typeof r._id === "string") idOwner.set(r._id, t.apiType);

  const usedEntityKeys = new Set<string>();
  const entityKey = new Map<string, string>();
  for (const t of types) entityKey.set(t.apiType, t.apiType === "user" ? "user" : uniqueKey(snake(t.apiType), usedEntityKeys));

  const entities: SourceEntity[] = [];
  for (const t of types) {
    const stats = new Map<string, FieldStat>();
    let sawAuth = false;
    for await (const r of t.records()) {
      if (typeof r.authentication === "object" && r.authentication !== null) sawAuth = true;
      for (const [k, v] of Object.entries(r)) {
        if (SKIP_KEYS.has(k)) continue;
        const s = stats.get(k) ?? { kinds: new Set<Kind>(), sawList: false, sawScalar: false };
        stats.set(k, s);
        if (Array.isArray(v)) {
          s.sawList = true;
          for (const x of v) {
            const kind = kindOf(x, idOwner);
            if (kind) s.kinds.add(kind);
          }
        } else {
          const kind = kindOf(v, idOwner);
          if (kind) {
            s.sawScalar = true;
            s.kinds.add(kind);
          }
        }
      }
    }
    const taken = new Set<string>(["id"]);
    const fields: SourceField[] = [];
    for (const [apiName, stat] of [...stats].sort((a, b) => a[0].localeCompare(b[0]))) {
      const built = BUILT_INS[apiName];
      const settled = settle(stat);
      // A field that was a list in some records and a single value in others is kept as text (its JSON), never split.
      const list = stat.sawList && !stat.sawScalar;
      const mixed = stat.sawList && stat.sawScalar;
      const type: FieldType = mixed ? "text" : settled.type;
      if (built) {
        const key = uniqueKey(built.key, taken);
        fields.push({ key, name: apiName, apiName, type: built.type, list: false, builtIn: true, ...(built.type === "reference" ? { ref: entityKey.get("user") ?? "user" } : {}) });
        continue;
      }
      const key = uniqueKey(snake(apiName), taken);
      const ref = type === "reference" && settled.ref ? entityKey.get(settled.ref) : undefined;
      fields.push({ key, name: apiName, apiName, type: type === "reference" && !ref ? "text" : type, list, ...(ref ? { ref } : {}) });
    }
    if (t.apiType === "user" && sawAuth) fields.push({ key: uniqueKey("email", taken), name: "email", apiName: "email", type: "email", list: false, builtIn: true });
    entities.push({ key: entityKey.get(t.apiType)!, name: t.apiType, apiType: t.apiType, ...(t.apiType === "user" ? { isUser: true } : {}), fields });
  }
  return { platform: "bubble", app, entities, enums: [], origin: ["inferred_from_records"] };
}
