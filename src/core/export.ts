import { appendFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { SourceReader } from "./source.ts";
import { ExportError } from "./errors.ts";
import { ndjsonName } from "./ndjson.ts";

export const PAGE_SIZE = 100;

export interface TypeResult {
  type: string;
  exported: number;
  /** Records the app reported for this type (with --limit, more than were exported). */
  total: number | null;
  status: "done" | "limited" | "not exposed";
}

/**
 * Pages through each type of the source into <dir>/<type>.ndjson, one JSON record per line, oldest first. Each page is
 * appended as it arrives, so memory stays small. A type's file is rewritten from the start on every run.
 * `limit` caps the records per type, for a quick try.
 */
export async function exportTypes(o: {
  source: SourceReader;
  dir: string;
  types: string[];
  limit?: number;
  onProgress?: (type: string, exported: number, total: number | null) => void;
}): Promise<TypeResult[]> {
  if (!o.types.length) throw new ExportError("INVALID_INPUT", "No data types to export. Pass --types, or leave it out to export every type the app exposes.");
  if (o.limit !== undefined && (!Number.isInteger(o.limit) || o.limit < 1)) throw new ExportError("INVALID_INPUT", "--limit must be a whole number of at least 1.");
  const results: TypeResult[] = [];
  for (const type of o.types) {
    const file = join(o.dir, ndjsonName(type));
    await writeFile(file, "");
    let exported = 0;
    let total: number | null = null;
    let cursor = 0;
    let status: TypeResult["status"] = "done";
    try {
      for (;;) {
        const want = o.limit === undefined ? PAGE_SIZE : Math.min(PAGE_SIZE, o.limit - exported);
        const page = await o.source.page(type, { cursor, limit: want });
        total ??= page.total;
        const results_ = o.limit === undefined ? page.results : page.results.slice(0, o.limit - exported);
        if (results_.length) {
          await appendFile(file, results_.map((r) => JSON.stringify(r)).join("\n") + "\n");
          exported += results_.length;
          o.onProgress?.(type, exported, total);
        }
        if (page.nextCursor === null) break;
        if (o.limit !== undefined && exported >= o.limit) {
          status = "limited";
          break;
        }
        if (page.nextCursor <= cursor) throw new ExportError("SOURCE_UNREACHABLE", `The app returned the same page again for ${type}; stopping so the export does not loop.`);
        cursor = page.nextCursor;
      }
    } catch (e) {
      if (e instanceof ExportError && e.code === "TYPE_NOT_EXPOSED") {
        await rm(file, { force: true });
        results.push({ type, exported: 0, total: null, status: "not exposed" });
        continue;
      }
      throw e;
    }
    results.push({ type, exported, total, status });
  }
  return results;
}
