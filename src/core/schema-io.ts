import { existsSync } from "node:fs";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SourceSchema } from "./types.ts";
import { ExportError } from "./errors.ts";
import { SAFE_TYPE, readNdjson } from "./ndjson.ts";
import { inferSchema } from "./infer.ts";
import { schemaFromCatalog, type EditorCatalog } from "./bubble/catalog.ts";

/** The schema inferred at export time is kept next to the data, so schema and load use the same one. */
export const SCHEMA_FILE = "_schema.json";

const isObj = (v: unknown): v is Record<string, unknown> => typeof v === "object" && v !== null && !Array.isArray(v);

/** Reads a schema file: either this tool's own schema (entities, enums) or a type catalog (types, optionSets). */
export async function readSchemaFile(path: string): Promise<SourceSchema> {
  let raw: unknown;
  try {
    raw = JSON.parse(await readFile(path, "utf8"));
  } catch (e) {
    const missing = (e as NodeJS.ErrnoException).code === "ENOENT";
    throw new ExportError("INVALID_INPUT", missing ? `The schema file ${path} does not exist.` : `The schema file ${path} is not valid JSON.`);
  }
  if (isObj(raw) && Array.isArray(raw.entities)) {
    for (const e of raw.entities) {
      if (!isObj(e) || typeof e.key !== "string" || typeof e.apiType !== "string" || !Array.isArray(e.fields)) {
        throw new ExportError("INVALID_INPUT", "Every entity in the schema file needs key, apiType and fields.");
      }
    }
    return { platform: "bubble", app: typeof raw.app === "string" ? raw.app : "app", entities: raw.entities as SourceSchema["entities"], enums: Array.isArray(raw.enums) ? (raw.enums as SourceSchema["enums"]) : [], origin: Array.isArray(raw.origin) ? (raw.origin as SourceSchema["origin"]) : [] };
  }
  if (isObj(raw) && Array.isArray(raw.types)) {
    const catalog = { types: raw.types, optionSets: Array.isArray(raw.optionSets) ? raw.optionSets : [] } as EditorCatalog;
    return schemaFromCatalog(typeof raw.app === "string" ? raw.app : "app", catalog);
  }
  throw new ExportError("INVALID_INPUT", "The schema file needs either an entities list or a types list (a type catalog).");
}

export async function writeSchemaFile(dir: string, schema: SourceSchema): Promise<void> {
  await writeFile(join(dir, SCHEMA_FILE), JSON.stringify(schema, null, 2) + "\n");
}

/** Every <type>.ndjson in a folder. */
export async function exportedTypes(dir: string): Promise<string[]> {
  let names: string[];
  try {
    names = await readdir(dir);
  } catch {
    throw new ExportError("INVALID_INPUT", `The folder ${dir} does not exist. Run export first, or pass --dir.`);
  }
  return names.filter((n) => n.endsWith(".ndjson") && SAFE_TYPE.test(n.slice(0, -".ndjson".length))).map((n) => n.slice(0, -".ndjson".length)).sort();
}

export async function inferFromDir(dir: string, app: string, types?: string[]): Promise<SourceSchema> {
  const all = types ?? (await exportedTypes(dir));
  if (!all.length) throw new ExportError("INVALID_INPUT", `No .ndjson files found in ${dir}. Run export first.`);
  return inferSchema(app, all.map((apiType) => ({ apiType, records: () => readNdjson(join(dir, `${apiType}.ndjson`)) })));
}

/** The schema for a folder of exported data: an explicit file, the one the export saved, or one inferred from the records. */
export async function schemaForDir(dir: string, schemaFile?: string): Promise<SourceSchema> {
  if (schemaFile) return readSchemaFile(schemaFile);
  const saved = join(dir, SCHEMA_FILE);
  if (existsSync(saved)) return readSchemaFile(saved);
  return inferFromDir(dir, "app");
}
