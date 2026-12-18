/**
 * The source model: entities (Bubble data types) and fields, as the Data API names them, plus what the SQL mapping
 * needs on top (a snake_case key per field, the type a reference points to).
 */

export type FieldType =
  | "text"
  | "number"
  | "boolean"
  | "date"
  | "date_range"
  | "number_range"
  | "date_interval"
  | "file"
  | "image"
  | "geographic_address"
  | "email"
  | "reference"
  | "enum"
  | "unknown";

export interface SourceField {
  /** snake_case key used for the column name. */
  key: string;
  /** Display name. */
  name: string;
  /** The editor's own field id, when the schema came from a type catalog. */
  sourceKey?: string;
  /** The name the Data API uses in records. For Bubble this is the display name. */
  apiName: string;
  type: FieldType;
  list: boolean;
  /** Entity key, when type is reference. */
  ref?: string;
  /** Enum key, when type is enum. */
  enum?: string;
  builtIn?: boolean;
  /** The raw source type, kept for anything the mapping marks unknown. */
  sourceType?: string;
}

export interface SourceEntity {
  key: string;
  name: string;
  sourceId?: string;
  /** Name used in Data API paths (/obj/<apiType>), also the name of the NDJSON file. */
  apiType: string;
  isUser?: boolean;
  fields: SourceField[];
}

export interface SourceEnumValue {
  key: string;
  label: string;
}

export interface SourceEnum {
  key: string;
  name: string;
  values: SourceEnumValue[];
}

export interface SourceSchema {
  platform: "bubble";
  app: string;
  entities: SourceEntity[];
  enums: SourceEnum[];
  /** Where the schema came from. */
  origin: ("data_api_meta" | "editor_catalog" | "inferred_from_records")[];
}
