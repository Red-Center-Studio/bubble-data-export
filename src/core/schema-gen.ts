import type { SourceSchema } from "./types.ts";
import { mapEntity, reservedNames, tableNames, type MappingOptions, type TableMap } from "./mapping.ts";
import type { LoadEntity } from "./load.ts";
import { renderEnumStatements, renderTableStatements } from "./sql.ts";

export interface SchemaOptions {
  /** Entity keys left out. */
  skip_types?: string[];
  skip_fields?: string[];
  /** Columns per table before a split into extension tables (default 90). */
  max_columns?: number;
}

export interface GeneratedSchema {
  maps: TableMap[];
  statements: string[];
}

/** The entities that are exported and their table maps. Schema and load both use this, so they agree. */
export function planMaps(schema: SourceSchema, opts: SchemaOptions = {}): LoadEntity[] {
  const skipTypes = opts.skip_types ?? [];
  const tables = tableNames(schema, skipTypes);
  // One set of names for the whole database, filled in order, so the same schema always gives the same names.
  const names = new Set<string>([...tables.values(), ...reservedNames(schema)]);
  const mapOpts: MappingOptions = { skipFields: opts.skip_fields ?? [], names, ...(opts.max_columns ? { maxColumns: opts.max_columns } : {}) };
  return schema.entities.filter((e) => !skipTypes.includes(e.key)).map((entity) => ({ entity, map: mapEntity(entity, tables, mapOpts) }));
}

export function generateSchema(schema: SourceSchema, opts: SchemaOptions = {}): GeneratedSchema {
  const skipTypes = opts.skip_types ?? [];
  const maps = planMaps(schema, opts).map((x) => x.map);
  const used = new Set(schema.entities.filter((e) => !skipTypes.includes(e.key)).flatMap((e) => e.fields.filter((f) => f.type === "enum" && f.enum).map((f) => f.enum!)));
  const enumStatements = schema.enums.filter((e) => used.has(e.key)).flatMap(renderEnumStatements);
  const tableStatements = maps.flatMap(renderTableStatements);
  return { maps, statements: [...enumStatements, ...tableStatements] };
}
