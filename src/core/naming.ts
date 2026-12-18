/** snake_case keys and safe SQL identifiers. */

export function snake(name: string): string {
  let s = name
    .normalize("NFKD")
    .replace(/[̀-ͯ]/g, "")
    .replace(/([a-z0-9])([A-Z])/g, "$1_$2")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "")
    .replace(/_+/g, "_");
  if (!s) s = "field";
  if (/^[0-9]/.test(s)) s = `n_${s}`;
  return s;
}

/** SQLite keywords (sqlite.org/lang_keywords.html, all 147) that cannot be used bare as a table or column name. Quoting would work, but plain names are kinder. */
const RESERVED = new Set(
  "abort action add after all alter always analyze and as asc attach autoincrement before begin between by cascade case cast check collate column commit conflict constraint create cross current current_date current_time current_timestamp database default deferrable deferred delete desc detach distinct do drop each else end escape except exclude exclusive exists explain fail filter first following for foreign from full generated glob group groups having if ignore immediate in index indexed initially inner insert instead intersect into is isnull join key last left like limit match materialized natural no not nothing notnull null nulls of offset on or order others outer over partition plan pragma preceding primary query raise range recursive references regexp reindex release rename replace restrict returning right rollback row rows savepoint select set table temp temporary then ties to transaction trigger unbounded union unique update using vacuum values view virtual when where window with without".split(
    " ",
  ),
);

export function sqlIdent(key: string): string {
  const s = snake(key);
  return RESERVED.has(s) ? `${s}_` : s;
}

/** Makes `key` unique within `taken` by adding _2, _3 and so on. Adds the result to `taken`. */
export function uniqueKey(key: string, taken: Set<string>): string {
  let k = key;
  for (let i = 2; taken.has(k); i++) k = `${key}_${i}`;
  taken.add(k);
  return k;
}
