import { mkdir, open } from "node:fs/promises";
import { join } from "node:path";
import { parseArgs } from "node:util";
import { ERROR_HINTS, ExportError, isExportError } from "./core/errors.ts";
import { BubbleDataApi, type FetchLike } from "./core/bubble/data-api.ts";
import { exportTypes } from "./core/export.ts";
import { generateSchema, planMaps, type SchemaOptions } from "./core/schema-gen.ts";
import { freshSummary, loadStatements } from "./core/load.ts";
import { assertSafeType, SAFE_TYPE } from "./core/ndjson.ts";
import { inferSchema } from "./core/infer.ts";
import { exportedTypes, inferFromDir, readSchemaFile, schemaForDir, writeSchemaFile } from "./core/schema-io.ts";
import { scrubSecrets } from "./core/tokens.ts";
import { CloudflareD1 } from "./target/d1-rest.ts";
import type { SourceSchema } from "./core/types.ts";
import type { TargetDb } from "./core/target.ts";
import { writeFile } from "node:fs/promises";

export const VERSION = "0.1.0";

export const HELP = `bubble-data-export ${VERSION}
Export a Bubble app's data through the official Data API and turn it into SQLite or Cloudflare D1 SQL.

Usage:
  bubble-data-export export --app <address> [--types a,b] [--out out] [--limit N] [--test]
  bubble-data-export schema [--dir out | --from schema.json | --app <address>] [--sample N] [--types a,b] [--out file.sql]
  bubble-data-export load --dir out [--schema schema.json] [--types a,b] [--out file.sql] [--create-tables]
  bubble-data-export load --dir out --d1                 dry run: prints tables and row counts, changes nothing
  bubble-data-export load --dir out --d1 --apply         writes to Cloudflare D1

Commands:
  export   Read the app's data types through the Data API and write one <type>.ndjson file each, plus _schema.json.
  schema   Write CREATE TABLE statements (SQLite and D1) for the exported types.
  load     Turn the exported records into INSERT OR REPLACE statements, in a .sql file (default) or in D1.

Options:
  --app <address>     The Bubble app, for example https://yourapp.bubbleapps.io
  --test              Read the app's test database (version-test) instead of the live one.
  --types a,b         Only these data types (Data API names, for example booking,customer).
  --limit N           At most N records per type, for a quick try.
  --out <path>        export: the output folder (default out). schema and load: the .sql file (default: schema prints, load writes <dir>/load.sql).
  --dir <folder>      Folder written by export.
  --from <file>       A schema or type catalog JSON file.
  --schema <file>     load: use this schema file instead of <dir>/_schema.json.
  --sample N          schema --app: records read per type to work out the fields (default 50).
  --d1                load: target a Cloudflare D1 database. Without --apply nothing is sent.
  --apply             load --d1: really write to D1. Needs the Cloudflare variables below.
  --create-tables     load: put the CREATE TABLE IF NOT EXISTS statements before the inserts.
  -h, --help          Show this help.
  -v, --version       Show the version.

Environment variables (never pass tokens as arguments):
  BUBBLE_API_TOKEN       Optional. The app's Data API token, if its data is not public.
  CLOUDFLARE_API_TOKEN   load --d1 --apply. A token with Account, D1, Edit permission.
  CLOUDFLARE_ACCOUNT_ID  load --d1 --apply.
  D1_DATABASE_ID         load --d1 --apply.

Bubble is a registered trademark of Bubble Group, Inc. This tool is not affiliated with it.
`;

export interface Deps {
  env: Record<string, string | undefined>;
  fetch?: FetchLike;
  /** Pause between retries; tests pass a fake. */
  sleep?: (ms: number) => Promise<void>;
  out: (line: string) => void;
  err: (line: string) => void;
}

const SECRET_VARS = ["BUBBLE_API_TOKEN", "CLOUDFLARE_API_TOKEN"] as const;

function typeList(v: string | undefined): string[] | undefined {
  if (v === undefined) return undefined;
  const list = v.split(",").map((s) => s.trim()).filter(Boolean);
  if (!list.length) throw new ExportError("INVALID_INPUT", "--types needs at least one data type name.");
  return list.map(assertSafeType);
}

function intFlag(name: string, v: string | undefined): number | undefined {
  if (v === undefined) return undefined;
  if (!/^\d+$/.test(v) || Number(v) < 1) throw new ExportError("INVALID_INPUT", `${name} must be a whole number of at least 1.`);
  return Number(v);
}

function source(app: string | undefined, test: boolean, deps: Deps): BubbleDataApi {
  if (!app) throw new ExportError("INVALID_INPUT", "--app is needed, for example --app https://yourapp.bubbleapps.io");
  return new BubbleDataApi({ appBaseUrl: app, token: deps.env.BUBBLE_API_TOKEN || undefined, version: test ? "test" : "live", fetch: deps.fetch, sleep: deps.sleep, minIntervalMs: 150 });
}

async function typesFor(src: BubbleDataApi, wanted: string[] | undefined, deps: Deps): Promise<string[]> {
  if (wanted) return wanted;
  const { types } = await src.exposedTypes();
  if (!types || !types.length) throw new ExportError("INVALID_INPUT", "The app lists no exposed data types. Expose them in Settings, API tab, or name them with --types.");
  const usable = types.filter((t) => SAFE_TYPE.test(t));
  const skipped = types.length - usable.length;
  if (skipped) deps.err(`Skipped ${skipped} type name(s) that cannot be used as file names.`);
  return usable;
}

/** Schema options that keep only the wanted types. */
function onlyTypes(schema: SourceSchema, types: string[] | undefined): SchemaOptions {
  if (!types) return {};
  return { skip_types: schema.entities.filter((e) => !types.includes(e.apiType)).map((e) => e.key) };
}

async function cmdExport(args: Record<string, string | boolean | undefined>, deps: Deps) {
  const src = source(args.app as string | undefined, Boolean(args.test), deps);
  const dir = (args.out as string | undefined) ?? "out";
  const types = await typesFor(src, typeList(args.types as string | undefined), deps);
  await mkdir(dir, { recursive: true });
  deps.out(`Exporting ${types.length} data type(s) to ${dir}`);
  const results = await exportTypes({ source: src, dir, types, limit: intFlag("--limit", args.limit as string | undefined) });
  const done = results.filter((r) => r.status !== "not exposed").map((r) => r.type);
  for (const r of results) {
    const of = r.total !== null && r.total !== r.exported ? ` of ${r.total}` : "";
    deps.out(`  ${r.type}: ${r.exported}${of} records${r.status === "not exposed" ? " (not exposed in the Data API, skipped)" : ""}`);
  }
  if (done.length) {
    const schema = await inferFromDir(dir, new URL(`https://${String(args.app).replace(/^https?:\/\//i, "")}`).hostname, done);
    await writeSchemaFile(dir, schema);
    deps.out(`Schema written to ${join(dir, "_schema.json")}`);
  }
  deps.out(`Done after ${src.requestsMade} request(s).`);
}

async function cmdSchema(args: Record<string, string | boolean | undefined>, deps: Deps) {
  const types = typeList(args.types as string | undefined);
  let schema: SourceSchema;
  if (args.from) schema = await readSchemaFile(args.from as string);
  else if (args.dir) schema = await schemaForDir(args.dir as string);
  else if (args.app) {
    const src = source(args.app as string, Boolean(args.test), deps);
    const names = await typesFor(src, types, deps);
    const sample = intFlag("--sample", args.sample as string | undefined) ?? 50;
    const samples: { apiType: string; rows: Record<string, unknown>[] }[] = [];
    for (const apiType of names) {
      try {
        samples.push({ apiType, rows: (await src.page(apiType, { cursor: 0, limit: Math.min(sample, 100) })).results.slice(0, sample) });
      } catch (e) {
        if (isExportError(e) && e.code === "TYPE_NOT_EXPOSED") deps.err(`${apiType} is not exposed in the Data API, skipped.`);
        else throw e;
      }
    }
    schema = await inferSchema(new URL(`https://${String(args.app).replace(/^https?:\/\//i, "")}`).hostname, samples.map((s) => ({ apiType: s.apiType, records: async function* () { yield* s.rows; } })));
  } else throw new ExportError("INVALID_INPUT", "schema needs one of --dir, --from or --app.");
  const gen = generateSchema(schema, onlyTypes(schema, types));
  const sql = `-- Tables for ${schema.app}. Safe to run more than once: only CREATE ... IF NOT EXISTS.\n\n${gen.statements.join("\n\n")}\n`;
  for (const m of gen.maps) for (const n of m.notes) deps.err(n);
  if (args.out) {
    await writeFile(args.out as string, sql);
    deps.out(`Wrote ${gen.statements.length} statement(s) for ${gen.maps.length} table(s) to ${args.out}`);
  } else deps.out(sql.trimEnd());
}

async function cmdLoad(args: Record<string, string | boolean | undefined>, deps: Deps) {
  const dir = args.dir as string | undefined;
  if (!dir) throw new ExportError("INVALID_INPUT", "load needs --dir, the folder written by export.");
  const d1 = Boolean(args.d1);
  const apply = Boolean(args.apply);
  if (apply && !d1) throw new ExportError("INVALID_INPUT", "--apply only works with --d1. Without --d1 the load is written to a .sql file.");
  if (d1 && args.out) throw new ExportError("INVALID_INPUT", "--out writes a .sql file; it cannot be combined with --d1.");
  const types = typeList(args.types as string | undefined);
  const available = await exportedTypes(dir);
  const schema = await schemaForDir(dir, args.schema as string | undefined);
  if (types) {
    const unknown = types.filter((t) => !schema.entities.some((e) => e.apiType === t));
    if (unknown.length) throw new ExportError("INVALID_INPUT", `Not in the schema: ${unknown.join(", ")}.`);
  }
  const opts = onlyTypes(schema, types);
  const entities = planMaps(schema, opts);
  const createStatements = args["create-tables"] ? generateSchema(schema, opts).statements : [];
  const lo = { dir, entities, enums: schema.enums };
  const summary = freshSummary();

  const report = (verb: string) => {
    for (const [t, n] of Object.entries(summary.tables)) deps.out(`  ${t}: ${n} row(s)`);
    if (summary.missingFiles.length) deps.err(`No exported file for: ${summary.missingFiles.join(", ")} (skipped).`);
    const unmapped = Object.keys(summary.stats.unmapped).length;
    if (unmapped) deps.err(`${unmapped} field(s) in the records are not in the schema and were left out: ${Object.keys(summary.stats.unmapped).slice(0, 8).join(", ")}${unmapped > 8 ? ", ..." : ""}`);
    deps.out(`${verb} ${Object.values(summary.tables).reduce((a, b) => a + b, 0)} row(s) from ${summary.stats.records} record(s) in ${Object.keys(summary.tables).length} table(s).`);
  };
  if (!available.length) throw new ExportError("INVALID_INPUT", `No .ndjson files found in ${dir}. Run export first.`);

  if (!d1) {
    const file = (args.out as string | undefined) ?? join(dir, "load.sql");
    const fh = await open(file, "w");
    try {
      await fh.write(`-- Generated by bubble-data-export. INSERT OR REPLACE keyed on the Bubble record id: safe to run more than once.\n`);
      for (const s of createStatements) await fh.write(`${s}\n`);
      for await (const st of loadStatements(lo, summary)) await fh.write(`${st.sql}\n`);
    } finally {
      await fh.close();
    }
    report("Wrote");
    deps.out(`SQL file: ${file}`);
    deps.out(`Run it with: wrangler d1 execute <database> --remote --file ${file}`);
    return;
  }

  if (!apply) {
    let statements = createStatements.length;
    for await (const _ of loadStatements(lo, summary)) statements++;
    deps.out("Dry run: nothing was sent to Cloudflare and nothing was changed.");
    report("Would write");
    deps.out(`That is ${statements} statement(s)${createStatements.length ? `, including ${createStatements.length} CREATE TABLE IF NOT EXISTS` : ""}. Add --apply to write to D1.`);
    return;
  }

  const need = ["CLOUDFLARE_API_TOKEN", "CLOUDFLARE_ACCOUNT_ID", "D1_DATABASE_ID"].filter((k) => !deps.env[k]);
  if (need.length) throw new ExportError("INVALID_INPUT", `Set these environment variables for --apply: ${need.join(", ")}.`);
  const db: TargetDb = new CloudflareD1({ accountId: deps.env.CLOUDFLARE_ACCOUNT_ID!, databaseId: deps.env.D1_DATABASE_ID!, token: deps.env.CLOUDFLARE_API_TOKEN!, fetch: deps.fetch, sleep: deps.sleep });
  let sent = 0;
  for (const s of createStatements) {
    await db.run(s);
    sent++;
  }
  for await (const st of loadStatements(lo, summary)) {
    await db.run(st.sql);
    sent++;
    if (sent % 50 === 0) deps.out(`  ${sent} statement(s) sent...`);
  }
  report("Wrote to D1:");
  deps.out(`${sent} statement(s) sent. Running it again gives the same result.`);
}

/** Runs one command line. Returns the process exit code. Tokens in the environment are removed from any message printed. */
export async function main(argv: string[], deps: Deps): Promise<number> {
  const secrets = SECRET_VARS.map((k) => deps.env[k]);
  const safe = (s: string) => scrubSecrets(s, secrets);
  const out = (l: string) => deps.out(safe(l));
  const err = (l: string) => deps.err(safe(l));
  const d: Deps = { ...deps, out, err };
  try {
    const [cmd, ...rest] = argv;
    if (!cmd || cmd === "-h" || cmd === "--help" || cmd === "help") {
      out(HELP.trimEnd());
      return 0;
    }
    if (cmd === "-v" || cmd === "--version") {
      out(VERSION);
      return 0;
    }
    if (cmd !== "export" && cmd !== "schema" && cmd !== "load") {
      err(`Unknown command "${cmd.slice(0, 40)}". Run with --help.`);
      return 2;
    }
    let values: Record<string, string | boolean | undefined>;
    try {
      ({ values } = parseArgs({
        args: rest,
        strict: true,
        allowPositionals: false,
        options: {
          app: { type: "string" }, test: { type: "boolean" }, types: { type: "string" }, limit: { type: "string" }, out: { type: "string" },
          dir: { type: "string" }, from: { type: "string" }, schema: { type: "string" }, sample: { type: "string" },
          d1: { type: "boolean" }, apply: { type: "boolean" }, "create-tables": { type: "boolean" }, help: { type: "boolean", short: "h" },
        },
      }));
    } catch (e) {
      err(`${(e as Error).message}. Run with --help.`);
      return 2;
    }
    if (values.help) {
      out(HELP.trimEnd());
      return 0;
    }
    if (cmd === "export") await cmdExport(values, d);
    else if (cmd === "schema") await cmdSchema(values, d);
    else await cmdLoad(values, d);
    return 0;
  } catch (e) {
    if (isExportError(e)) {
      err(`Error (${e.code}): ${e.message}`);
      err(ERROR_HINTS[e.code]);
    } else {
      // Unexpected: no stack and no original text, which could carry a value from a record or a token.
      err(`Error (INTERNAL): ${ERROR_HINTS.INTERNAL}`);
    }
    return 1;
  }
}
