import { DatabaseSync } from "node:sqlite";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeAll, describe, expect, it } from "vitest";
import { main } from "../src/run.ts";
import { insertStatements, sqlLiteral } from "../src/core/load.ts";
import { generateSchema } from "../src/core/schema-gen.ts";
import { readSchemaFile } from "../src/core/schema-io.ts";
import { APP, bookings, customers, deps, fakeBubble } from "./fixtures.ts";

const dirs: string[] = [];
const tmp = () => {
  const d = mkdtempSync(join(tmpdir(), "bde-"));
  dirs.push(d);
  return d;
};
afterEach(() => {
  for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
});

let exported: string;
beforeAll(async () => {
  exported = mkdtempSync(join(tmpdir(), "bde-shared-"));
  const api = fakeBubble({ customer: customers, booking: bookings(120) });
  const t = deps({ fetch: api.fetch });
  expect(await main(["export", "--app", APP, "--out", exported], t.d)).toBe(0);
});

afterAll(() => rmSync(exported, { recursive: true, force: true }));

describe("schema", () => {
  it("is inferred from the records, with references found by id", async () => {
    const schema = await readSchemaFile(join(exported, "_schema.json"));
    const booking = schema.entities.find((e) => e.apiType === "booking")!;
    const by = (n: string) => booking.fields.find((f) => f.apiName === n)!;
    expect(by("Customer")).toMatchObject({ type: "reference", ref: "customer" });
    expect(by("Nights").type).toBe("number");
    expect(by("Paid").type).toBe("boolean");
    expect(by("Venue").type).toBe("geographic_address");
    expect(by("Created Date")).toMatchObject({ key: "created_at", builtIn: true });
    const customer = schema.entities.find((e) => e.apiType === "customer")!;
    expect(customer.fields.find((f) => f.apiName === "Tags")).toMatchObject({ list: true, type: "text" });
  });

  it("prints CREATE TABLE IF NOT EXISTS only: no foreign keys, no drops, no deletes", async () => {
    const t = deps();
    expect(await main(["schema", "--dir", exported], t.d)).toBe(0);
    const sql = t.out.join("\n");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS booking");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS customer");
    expect(sql).toContain("id TEXT PRIMARY KEY");
    expect(sql).toContain("customer_id TEXT");
    expect(sql).not.toMatch(/\b(drop|delete|alter|references|cascade)\b/i);
  });

  it("schema --app reads a small sample and infers the same tables", async () => {
    const api = fakeBubble({ customer: customers, booking: bookings(120) });
    const t = deps({ fetch: api.fetch });
    expect(await main(["schema", "--app", APP, "--sample", "10"], t.d)).toBe(0);
    expect(t.out.join("\n")).toContain("CREATE TABLE IF NOT EXISTS booking");
    expect(api.calls.filter((c) => c.url.includes("/obj/booking"))).toHaveLength(1);
  });

  it("accepts a type catalog file", async () => {
    const file = join(tmp(), "catalog.json");
    writeFileSync(file, JSON.stringify({ app: "Sample Bookings", types: [{ id: "custom.booking", key: "booking", caption: "Booking", properties: [{ name: "guest_text", caption: "Guest", btype: "text", isList: false }, { name: "Created Date", caption: "Created Date", btype: "date", isList: false, builtIn: true }] }], optionSets: [] }));
    const t = deps();
    expect(await main(["schema", "--from", file], t.d)).toBe(0);
    expect(t.out.join("\n")).toMatch(/CREATE TABLE IF NOT EXISTS booking \(\n  id TEXT PRIMARY KEY,\n  created_at TEXT,\n  guest TEXT/);
  });

  it("rejects a schema file of the wrong shape", async () => {
    const file = join(tmp(), "bad.json");
    writeFileSync(file, "{}");
    const t = deps();
    expect(await main(["schema", "--from", file], t.d)).toBe(1);
  });
});

describe("load to a .sql file", () => {
  it("writes INSERT OR REPLACE statements that run, and running them twice changes nothing", async () => {
    const out = join(tmp(), "load.sql");
    const t = deps();
    expect(await main(["load", "--dir", exported, "--out", out, "--create-tables"], t.d)).toBe(0);
    const sql = readFileSync(out, "utf8");
    expect(sql).toContain("INSERT OR REPLACE INTO booking");
    expect(sql).not.toMatch(/\b(drop|delete)\b/i);

    const db = new DatabaseSync(":memory:");
    db.exec(sql);
    const count = (t: string) => (db.prepare(`SELECT count(*) AS n FROM ${t}`).get() as { n: number }).n;
    expect([count("booking"), count("customer")]).toEqual([120, 3]);
    const snapshot = JSON.stringify(db.prepare("SELECT * FROM booking ORDER BY id").all());
    db.exec(sql);
    expect([count("booking"), count("customer")]).toEqual([120, 3]);
    expect(JSON.stringify(db.prepare("SELECT * FROM booking ORDER BY id").all())).toBe(snapshot);

    const first = db.prepare("SELECT * FROM booking WHERE id = ?").get("1700000000000x100000000000001000") as Record<string, unknown>;
    expect(first).toMatchObject({ nights: 1, paid: 1, status: "Pending", venue_lat: -33.1, venue_address: "1 Example St, Sampletown" });
    expect(String(first.customer_id)).toBe("1700000000000x100000000000000001");
    const ada = db.prepare("SELECT * FROM customer WHERE name = ?").get("Ben O'Example");
    expect(ada).toBeTruthy();
    expect(JSON.parse(String((db.prepare("SELECT tags FROM customer WHERE name = 'Ada Sample'").get() as { tags: string }).tags))).toEqual(["early", "repeat"]);
    db.close();
  });

  it("keeps quotes and line breaks in text intact", async () => {
    const out = join(tmp(), "load.sql");
    await main(["load", "--dir", exported, "--out", out, "--create-tables"], deps().d);
    const db = new DatabaseSync(":memory:");
    db.exec(readFileSync(out, "utf8"));
    const row = db.prepare("SELECT notes FROM booking WHERE notes IS NOT NULL").get() as { notes: string };
    expect(row.notes).toBe("It's a \"quoted\" note\nwith a line break");
    db.close();
  });

  it("--types loads only the named types", async () => {
    const out = join(tmp(), "load.sql");
    expect(await main(["load", "--dir", exported, "--out", out, "--types", "customer"], deps().d)).toBe(0);
    const sql = readFileSync(out, "utf8");
    expect(sql).toContain("INTO customer");
    expect(sql).not.toContain("INTO booking");
  });

  it("splits large loads into statements under the size limit", () => {
    const rows = Array.from({ length: 500 }, (_, i) => ({ id: `id${i}`, body: "x".repeat(900) }));
    const st = insertStatements("t", ["id", "body"], rows);
    expect(st.length).toBeGreaterThan(10);
    expect(st.every((s) => s.length < 25_000 && s.startsWith("INSERT OR REPLACE INTO t"))).toBe(true);
    expect(st.join("").match(/\('id\d+'/g)).toHaveLength(500);
  });

  it("writes literals safely", () => {
    expect(sqlLiteral("a'b")).toBe("'a''b'");
    expect(sqlLiteral("a\u0000b")).toBe("'ab'");
    expect(sqlLiteral(null)).toBe("NULL");
    expect(sqlLiteral(Number.NaN)).toBe("NULL");
    expect(sqlLiteral(1.5)).toBe("1.5");
  });

  it("a type whose name is a SQL keyword gets a safe table name", () => {
    const schema = {
      platform: "bubble" as const, app: "x", enums: [], origin: [],
      entities: [{ key: "order", name: "order", apiType: "order", fields: [{ key: "group", name: "Group", apiName: "Group", type: "text" as const, list: false }] }],
    };
    const sql = generateSchema(schema).statements.join("\n");
    expect(sql).toContain("CREATE TABLE IF NOT EXISTS orders");
    expect(sql).toContain("group_ TEXT");
  });
});

describe("load to D1", () => {
  const cf = { CLOUDFLARE_API_TOKEN: "cf_secret_value_abcdefghij", CLOUDFLARE_ACCOUNT_ID: "acc123", D1_DATABASE_ID: "db-456" };

  it("without --apply it is a dry run: zero fetch calls, even with every Cloudflare variable set", async () => {
    const calls: string[] = [];
    const f = async (u: string) => {
      calls.push(u);
      return Response.json({});
    };
    const real = globalThis.fetch;
    globalThis.fetch = (async (u: string) => {
      calls.push(String(u));
      return Response.json({});
    }) as typeof fetch;
    try {
      const t = deps({ fetch: f, env: cf });
      expect(await main(["load", "--dir", exported, "--d1"], t.d)).toBe(0);
      expect(calls).toEqual([]);
      const text = t.text();
      expect(text).toContain("Dry run");
      expect(text).toContain("booking: 120 row(s)");
      expect(text).toContain("customer: 3 row(s)");
      expect(text).toContain("nothing was changed");
      expect(text).not.toContain(cf.CLOUDFLARE_API_TOKEN);
    } finally {
      globalThis.fetch = real;
    }
  });

  it("the dry run needs no Cloudflare variables at all", async () => {
    const t = deps({ fetch: async () => { throw new Error("no network expected"); } });
    expect(await main(["load", "--dir", exported, "--d1"], t.d)).toBe(0);
  });

  it("--apply sends only INSERT OR REPLACE and CREATE ... IF NOT EXISTS to Cloudflare, with the token in the header", async () => {
    const sent: { url: string; sql: string; auth: string }[] = [];
    const f = async (u: string, init?: RequestInit) => {
      const h = init?.headers as Record<string, string>;
      sent.push({ url: u, sql: JSON.parse(String(init?.body)).sql, auth: h.authorization });
      return Response.json({ success: true, errors: [], result: [{ results: [], meta: { changes: 1 } }] });
    };
    const t = deps({ fetch: f, env: cf });
    expect(await main(["load", "--dir", exported, "--d1", "--apply", "--create-tables"], t.d)).toBe(0);
    expect(sent.length).toBeGreaterThan(3);
    expect(sent.every((s) => s.url === "https://api.cloudflare.com/client/v4/accounts/acc123/d1/database/db-456/query")).toBe(true);
    expect(sent.every((s) => s.auth === `Bearer ${cf.CLOUDFLARE_API_TOKEN}`)).toBe(true);
    expect(sent.every((s) => /^(INSERT OR REPLACE INTO|CREATE (TABLE|INDEX) IF NOT EXISTS)/.test(s.sql))).toBe(true);
    expect(sent.some((s) => /\b(drop|delete|update|alter)\b/i.test(s.sql.replace(/'[^']*'/g, "")))).toBe(false);
    expect(t.text()).not.toContain(cf.CLOUDFLARE_API_TOKEN);
  });

  it("--apply again sends the same statements, so a re-run is idempotent", async () => {
    const run = async () => {
      const sql: string[] = [];
      const f = async (_u: string, init?: RequestInit) => {
        sql.push(JSON.parse(String(init?.body)).sql);
        return Response.json({ success: true, errors: [], result: [{ meta: { changes: 0 } }] });
      };
      await main(["load", "--dir", exported, "--d1", "--apply"], deps({ fetch: f, env: cf }).d);
      return sql;
    };
    expect(await run()).toEqual(await run());
  });

  it("--apply without the Cloudflare variables stops before any call", async () => {
    const calls: string[] = [];
    const t = deps({ fetch: async (u) => { calls.push(u); return Response.json({}); }, env: { CLOUDFLARE_API_TOKEN: cf.CLOUDFLARE_API_TOKEN } });
    expect(await main(["load", "--dir", exported, "--d1", "--apply"], t.d)).toBe(1);
    expect(calls).toEqual([]);
    expect(t.text()).toContain("CLOUDFLARE_ACCOUNT_ID");
    expect(t.text()).not.toContain(cf.CLOUDFLARE_API_TOKEN);
  });

  it("a Cloudflare refusal is reported without the token", async () => {
    const f = async () => Response.json({ success: false, errors: [{ code: 10000, message: `Authentication error for ${cf.CLOUDFLARE_API_TOKEN}` }] }, { status: 403 });
    const t = deps({ fetch: f, env: cf });
    expect(await main(["load", "--dir", exported, "--d1", "--apply"], t.d)).toBe(1);
    expect(t.text()).toContain("CF_AUTH");
    expect(t.text()).not.toContain(cf.CLOUDFLARE_API_TOKEN);
  });

  it("--apply without --d1 is refused", async () => {
    const t = deps();
    expect(await main(["load", "--dir", exported, "--apply"], t.d)).toBe(1);
  });
});

describe("command line", () => {
  it("shows help and the version", async () => {
    const t = deps();
    expect(await main(["--help"], t.d)).toBe(0);
    expect(t.out.join("\n")).toContain("Usage:");
    const v = deps();
    expect(await main(["--version"], v.d)).toBe(0);
    expect(v.out).toEqual(["0.1.0"]);
  });
  it("rejects an unknown command", async () => {
    expect(await main(["wipe"], deps().d)).toBe(2);
  });
});
