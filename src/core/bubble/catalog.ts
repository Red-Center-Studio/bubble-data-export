import type { FieldType, SourceEntity, SourceEnum, SourceField, SourceSchema } from "../types.ts";
import { snake, uniqueKey } from "../naming.ts";

/**
 * Reads a type catalog: {types, optionSets} as the Bubble editor lists them (types with their properties, option sets with their options).
 * A catalog names every data type with its declared fields and option sets, so it gives exact field kinds where the records alone only suggest them.
 */

export interface CatalogProperty {
  name: string;
  caption: string;
  btype: string;
  isList: boolean;
  builtIn?: boolean;
}
export interface CatalogType {
  id: string;
  key: string;
  caption: string;
  properties: CatalogProperty[];
}
export interface CatalogOptionSet {
  id: string;
  key: string;
  caption: string;
  options: { name: string; caption: string }[];
  attributes?: unknown[];
}
export interface EditorCatalog {
  types: CatalogType[];
  optionSets: CatalogOptionSet[];
  apiTypes?: { id: string; caption: string }[];
}

const PRIMITIVES: Record<string, FieldType> = {
  text: "text",
  number: "number",
  boolean: "boolean",
  date: "date",
  date_range: "date_range",
  number_range: "number_range",
  dateinterval: "date_interval",
  file: "file",
  image: "image",
  geographic_address: "geographic_address",
};

const BUILT_IN_KEYS: Record<string, string> = {
  "Created By": "created_by",
  "Created Date": "created_at",
  "Modified Date": "updated_at",
  Slug: "slug",
  email: "email",
};

/** The entity key a btype refers to: `user` for user, `vehicle` for custom.vehicle. */
export function refKey(btype: string): string | undefined {
  if (btype === "user") return "user";
  if (btype.startsWith("custom.")) return btype.slice("custom.".length);
  return undefined;
}

/** Strips Bubble's type suffix from a field name (odometer_number to odometer). */
export function stripSuffix(name: string, btype: string, isList = false): string {
  let suffix: string | undefined;
  if (PRIMITIVES[btype] || btype === "user") suffix = `_${btype}`;
  else if (btype.startsWith("custom.")) suffix = `_custom_${btype.slice(7)}`;
  else if (btype.startsWith("option.")) suffix = `_option_${btype.slice(7)}`;
  // List fields are named <x>_list_<type> (tags_list_text, notes_list_custom_note): the _list marker goes too.
  if (suffix && isList && name.endsWith(`_list${suffix}`) && name.length > suffix.length + 5) return name.slice(0, -(suffix.length + 5));
  if (suffix && name.endsWith(suffix) && name.length > suffix.length) return name.slice(0, -suffix.length);
  return name;
}

function mapType(btype: string, builtInName?: string): Pick<SourceField, "type" | "ref" | "enum"> {
  if (builtInName === "email") return { type: "email" };
  if (PRIMITIVES[btype]) return { type: PRIMITIVES[btype] };
  const ref = refKey(btype);
  if (ref) return { type: "reference", ref };
  if (btype.startsWith("option.")) return { type: "enum", enum: btype.slice(7) };
  return { type: "unknown" };
}

export function fieldsFromCatalog(t: CatalogType): SourceField[] {
  const fields: SourceField[] = [];
  const taken = new Set<string>();
  // Built-ins first get their fixed keys, so a custom field cannot take created_at.
  const builtIns = t.properties.filter((p) => p.builtIn);
  const custom = t.properties.filter((p) => !p.builtIn);
  for (const p of builtIns) {
    const key = BUILT_IN_KEYS[p.name] ?? snake(p.name);
    taken.add(key);
    fields.push({ key, name: p.caption, sourceKey: p.name, apiName: p.name, ...mapType(p.btype, p.name), list: p.isList, builtIn: true, sourceType: p.btype });
  }
  for (const p of custom) {
    let key = snake(stripSuffix(p.name, p.btype, p.isList));
    if (taken.has(key)) key = snake(p.name);
    let n = 2;
    const base = key;
    while (taken.has(key)) key = `${base}_${n++}`;
    taken.add(key);
    // Data API records name custom fields by their display name (checked on real responses, see docs/data-api-shapes.md).
    fields.push({ key, name: p.caption, sourceKey: p.name, apiName: p.caption, ...mapType(p.btype), list: p.isList, sourceType: p.btype });
  }
  // Custom fields first in the target, in editor order; built-ins last. Keeps tables readable.
  return [...fields.filter((f) => !f.builtIn), ...fields.filter((f) => f.builtIn)];
}

/**
 * The Data API's name for a type: its display name, lowercased, with spaces removed ("Household Member" is
 * householdmember), not the editor key (household_member). `user` stays user.
 */
export function dataApiTypeName(caption: string | undefined, fallback: string, isUser = false): string {
  if (isUser) return "user";
  const n = (caption ?? "").toLowerCase().replace(/\s+/g, "");
  return n || fallback;
}

export function entityFromCatalog(t: CatalogType): SourceEntity {
  return {
    key: snake(t.key),
    name: t.caption,
    sourceId: t.id,
    apiType: dataApiTypeName(t.caption, t.key, t.id === "user"),
    ...(t.id === "user" ? { isUser: true } : {}),
    fields: fieldsFromCatalog(t),
  };
}

export function enumFromCatalog(o: CatalogOptionSet): SourceEnum {
  return { key: snake(o.key), name: o.caption, values: o.options.map((v) => ({ key: v.name, label: v.caption })) };
}

export function schemaFromCatalog(app: string, catalog: EditorCatalog): SourceSchema {
  // Keys must be unique: names with no letters a-z (a type called in another script) all snake_case to the same word.
  const used = new Set<string>();
  const entKeys = new Map<string, string>();
  for (const t of catalog.types) entKeys.set(t.id === "user" ? "user" : t.key, uniqueKey(snake(t.key), used));
  const enumUsed = new Set<string>();
  const enumKeys = new Map<string, string>();
  for (const o of catalog.optionSets) enumKeys.set(o.key, uniqueKey(snake(o.key), enumUsed));
  const entities = catalog.types.map((t) => {
    const e = entityFromCatalog(t);
    return {
      ...e,
      key: entKeys.get(t.id === "user" ? "user" : t.key)!,
      fields: e.fields.map((f) => ({ ...f, ...(f.ref ? { ref: entKeys.get(f.ref) ?? snake(f.ref) } : {}), ...(f.enum ? { enum: enumKeys.get(f.enum) ?? snake(f.enum) } : {}) })),
    };
  });
  return {
    platform: "bubble",
    app,
    entities,
    enums: catalog.optionSets.map((o) => ({ ...enumFromCatalog(o), key: enumKeys.get(o.key)! })),
    origin: ["editor_catalog"],
  };
}
