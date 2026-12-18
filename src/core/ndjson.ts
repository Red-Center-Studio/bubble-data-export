import { createReadStream } from "node:fs";
import { createInterface } from "node:readline";
import { ExportError } from "./errors.ts";

/** A type name that is safe to use as a file name and a URL path piece. Bubble's own names are lowercase letters and digits. */
export const SAFE_TYPE = /^[A-Za-z0-9_][A-Za-z0-9_-]{0,99}$/;

export function assertSafeType(t: string): string {
  if (!SAFE_TYPE.test(t)) throw new ExportError("INVALID_INPUT", `"${t.slice(0, 60)}" is not a usable data type name. Use letters, digits, - and _ only.`);
  return t;
}

export const ndjsonName = (apiType: string) => `${assertSafeType(apiType)}.ndjson`;

/** Reads a file of one JSON object per line, one record at a time. */
export async function* readNdjson(path: string): AsyncGenerator<Record<string, unknown>> {
  const rl = createInterface({ input: createReadStream(path, { encoding: "utf8" }), crlfDelay: Infinity });
  let n = 0;
  for await (const line of rl) {
    n++;
    if (!line.trim()) continue;
    let v: unknown;
    try {
      v = JSON.parse(line);
    } catch {
      throw new ExportError("INVALID_INPUT", `Line ${n} of ${path.split(/[\\/]/).pop()} is not valid JSON.`);
    }
    if (typeof v !== "object" || v === null || Array.isArray(v)) throw new ExportError("INVALID_INPUT", `Line ${n} of ${path.split(/[\\/]/).pop()} is not a JSON object.`);
    yield v as Record<string, unknown>;
  }
}
