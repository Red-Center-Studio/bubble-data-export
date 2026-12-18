import { mkdtempSync, readFileSync, existsSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { main } from "../src/run.ts";
import { USER_AGENT, normalizeBaseUrl } from "../src/core/bubble/data-api.ts";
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
const lines = (f: string) => readFileSync(f, "utf8").trim().split("\n").map((l) => JSON.parse(l));

describe("export", () => {
  it("pages through every record of every exposed type and writes NDJSON plus a schema", async () => {
    const api = fakeBubble({ customer: customers, booking: bookings(250) });
    const dir = tmp();
    const t = deps({ fetch: api.fetch });
    expect(await main(["export", "--app", APP, "--out", dir], t.d)).toBe(0);
    expect(lines(join(dir, "booking.ndjson"))).toHaveLength(250);
    expect(lines(join(dir, "customer.ndjson"))).toHaveLength(3);
    expect(existsSync(join(dir, "_schema.json"))).toBe(true);
    // 3 pages of 100/100/50 for booking, 1 for customer, 1 for /meta
    expect(api.calls).toHaveLength(5);
    expect(api.calls.every((c) => c.method === "GET" && c.url.startsWith(APP))).toBe(true);
    expect(api.calls.every((c) => c.headers["user-agent"] === USER_AGENT)).toBe(true);
  });

  it("--limit caps the records per type", async () => {
    const api = fakeBubble({ booking: bookings(250) });
    const dir = tmp();
    const t = deps({ fetch: api.fetch });
    expect(await main(["export", "--app", APP, "--out", dir, "--limit", "20"], t.d)).toBe(0);
    expect(lines(join(dir, "booking.ndjson"))).toHaveLength(20);
    expect(t.text()).toContain("20 of 250");
  });

  it("sends the token from the environment as a Bearer header, only to the named app", async () => {
    const api = fakeBubble({ customer: customers }, { requireToken: "tok_sample_123456" });
    const dir = tmp();
    const t = deps({ fetch: api.fetch, env: { BUBBLE_API_TOKEN: "tok_sample_123456" } });
    expect(await main(["export", "--app", APP, "--out", dir], t.d)).toBe(0);
    expect(api.calls.every((c) => c.headers.authorization === "Bearer tok_sample_123456" && c.url.startsWith(APP))).toBe(true);
    expect(t.text()).not.toContain("tok_sample_123456");
  });

  it("sends no Authorization header when there is no token", async () => {
    const api = fakeBubble({ customer: customers });
    const t = deps({ fetch: api.fetch });
    await main(["export", "--app", APP, "--out", tmp()], t.d);
    expect(api.calls.some((c) => "authorization" in c.headers)).toBe(false);
  });

  it("skips a type the Data API does not expose and keeps going", async () => {
    const api = fakeBubble({ customer: customers }, { exposed: ["secret", "customer"] });
    const dir = tmp();
    const t = deps({ fetch: api.fetch });
    expect(await main(["export", "--app", APP, "--out", dir], t.d)).toBe(0);
    expect(existsSync(join(dir, "secret.ndjson"))).toBe(false);
    expect(t.text()).toContain("not exposed");
  });

  it("backs off and retries a 429 and a 503", async () => {
    let n = 0;
    const base = fakeBubble({ customer: customers });
    const sleeps: number[] = [];
    const flaky = async (u: string, i?: RequestInit) => {
      n++;
      if (n === 1) return new Response("", { status: 429, headers: { "retry-after": "2" } });
      if (n === 2) return new Response("", { status: 503 });
      return base.fetch(u, i);
    };
    const t = deps({ fetch: flaky, sleep: async (ms) => void sleeps.push(ms) });
    expect(await main(["export", "--app", APP, "--out", tmp(), "--types", "customer"], t.d)).toBe(0);
    expect(sleeps).toEqual([2000, 1000]);
  });

  it("rejects bad input with a plain message", async () => {
    const t = deps({ fetch: fakeBubble({}).fetch });
    expect(await main(["export", "--app", "http://insecure.example.com"], t.d)).toBe(1);
    expect(t.text()).toContain("https://");
    const u = deps();
    expect(await main(["export", "--app", APP, "--types", "../etc", "--out", tmp()], u.d)).toBe(1);
    const v = deps();
    expect(await main(["export", "--app", APP, "--types", "customer", "--limit", "0"], v.d)).toBe(1);
  });

  it("normalizes the app address to its origin", () => {
    expect(normalizeBaseUrl("sample.example.com/version-test/api/1.1")).toBe("https://sample.example.com");
    expect(() => normalizeBaseUrl("https://user:pw@sample.example.com")).toThrow();
  });
});
