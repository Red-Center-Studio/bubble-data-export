import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { BubbleDataApi } from "../src/core/bubble/data-api.ts";
import { CloudflareD1 } from "../src/target/d1-rest.ts";
import { main } from "../src/run.ts";
import { scrubSecrets, cleanBubbleKey } from "../src/core/tokens.ts";
import { APP, deps } from "./fixtures.ts";

const BUBBLE = "bbl_secret_value_0123456789";
const CF = "cf_secret_value_abcdefghij";

async function messageOf(p: Promise<unknown>): Promise<string> {
  try {
    await p;
  } catch (e) {
    return String((e as Error).message);
  }
  throw new Error("expected a throw");
}

describe("tokens never appear in error text", () => {
  const sleep = async () => {};
  it("Bubble 401 whose body echoes the token", async () => {
    const f = async () => Response.json({ message: `invalid key ${BUBBLE}` }, { status: 401 });
    const api = new BubbleDataApi({ appBaseUrl: APP, token: BUBBLE, fetch: f, sleep });
    const m = await messageOf(api.page("customer", { cursor: 0, limit: 10 }));
    expect(m).toContain("refused");
    expect(m).not.toContain(BUBBLE);
  });
  it("Bubble 403 whose body echoes the token with a Bearer prefix", async () => {
    const f = async () => Response.json({ message: `Bearer ${BUBBLE} not allowed` }, { status: 403 });
    const api = new BubbleDataApi({ appBaseUrl: APP, token: BUBBLE, fetch: f, sleep });
    expect(await messageOf(api.exposedTypes())).not.toContain(BUBBLE);
  });
  it("a network error that carries the token", async () => {
    const f = async () => {
      throw new Error(`connect failed for Authorization: Bearer ${BUBBLE}`);
    };
    const api = new BubbleDataApi({ appBaseUrl: APP, token: BUBBLE, fetch: f, sleep });
    const m = await messageOf(api.page("customer", { cursor: 0, limit: 10 }));
    expect(m).not.toContain(BUBBLE);
  });
  it("a pasted token with a Bearer prefix and quotes is cleaned", () => {
    expect(cleanBubbleKey(`"Bearer ${BUBBLE}"`)).toBe(BUBBLE);
  });
  it("Cloudflare 403 and 400 bodies that echo the token, and a network error", async () => {
    const mk = (f: (u: string, i?: RequestInit) => Promise<Response>) => new CloudflareD1({ accountId: "acc123", databaseId: "db-456", token: CF, fetch: f, sleep });
    const m1 = await messageOf(mk(async () => Response.json({ success: false, errors: [{ code: 9109, message: `token ${CF} lacks access` }] }, { status: 403 })).run("SELECT 1"));
    expect(m1).toContain("403");
    expect(m1).not.toContain(CF);
    const m2 = await messageOf(mk(async () => Response.json({ success: false, errors: [{ message: `bad sql near ${CF}` }] }, { status: 400 })).run("SELECT 1"));
    expect(m2).not.toContain(CF);
    const m3 = await messageOf(mk(async () => { throw new Error(`socket closed ${CF}`); }).run("SELECT 1"));
    expect(m3).not.toContain(CF);
  });
  it("scrubSecrets removes every occurrence", () => {
    expect(scrubSecrets(`a ${CF} b ${CF}`, [CF])).toBe("a [redacted] b [redacted]");
  });
  it("the command line prints neither token, even when a value from the environment reaches an error", async () => {
    const f = async () => Response.json({ message: `key ${BUBBLE} refused` }, { status: 401 });
    const t = deps({ fetch: f, env: { BUBBLE_API_TOKEN: BUBBLE, CLOUDFLARE_API_TOKEN: CF } });
    expect(await main(["export", "--app", APP, "--types", "customer", "--out", mkdtempSync(join(tmpdir(), "bde-s-"))], t.d)).toBe(1);
    expect(t.text()).not.toContain(BUBBLE);
    expect(t.text()).not.toContain(CF);
  });
  it("tokens are not accepted as arguments", async () => {
    const t = deps();
    expect(await main(["export", "--app", APP, "--token", BUBBLE], t.d)).toBe(2);
    expect(t.text()).not.toContain(BUBBLE);
  });
});
