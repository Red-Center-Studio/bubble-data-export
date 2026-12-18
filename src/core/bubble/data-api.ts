import type { SourcePage, SourceReader } from "../source.ts";
import { ExportError } from "../errors.ts";
import { fetchWithRetry } from "../retry.ts";
import { cleanBubbleKey, scrubSecrets } from "../tokens.ts";

/**
 * Bubble Data API reader (read only: GET requests, never POST, PATCH or DELETE).
 *
 * - GET {base}/api/1.1/meta answers {get, post, types, app_data}. `types` lists the types the owner exposed in Settings, API.
 * - GET {base}/api/1.1/obj/{type}?limit=N&cursor=C answers {response: {cursor, results, count, remaining}}. The total is
 *   count + remaining. Page size is at most 100.
 * - The test database is under {base}/version-test/api/1.1/...
 * The token is sent only as an Authorization header and never logged or returned.
 */

export const USER_AGENT = "bubble-data-export/0.1 (+https://github.com/Red-Center-Studio/bubble-data-export)";

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

export interface DataApiOptions {
  appBaseUrl: string;
  token?: string;
  version?: "live" | "test";
  fetch?: FetchLike;
  /** Minimum gap between requests, so a large export does not trip the app's rate limit. */
  minIntervalMs?: number;
  /** Extra tries for a 429, 5xx or dropped connection (default 3). */
  retries?: number;
  /** Pause between tries; tests pass a fake. */
  sleep?: (ms: number) => Promise<void>;
}

/** The app's address as an origin. Accepts a bare domain; a pasted /version-test or /api/1.1 path is dropped (`version` chooses the database). */
export function normalizeBaseUrl(raw: string): string {
  const s = String(raw ?? "").trim();
  let u: URL;
  try {
    u = new URL(/^https?:\/\//i.test(s) ? s : `https://${s}`);
  } catch {
    throw new ExportError("INVALID_INPUT", "The app address is not valid. Use the app's address, for example https://yourapp.bubbleapps.io");
  }
  if (u.protocol !== "https:") throw new ExportError("INVALID_INPUT", "The app address must start with https://");
  if (u.username || u.password) throw new ExportError("INVALID_INPUT", "The app address must not contain a user name or password.");
  if (!u.hostname.includes(".")) throw new ExportError("INVALID_INPUT", "The app address must be a public domain, for example https://yourapp.bubbleapps.io");
  return u.origin;
}

/** Bubble answers 401 JSON "does not expose an API" when the plan or settings lack the Data API, rather than rejecting a bad token. */
async function isApiNotExposed(res: Response): Promise<boolean> {
  if (res.status !== 401 && res.status !== 403) return false;
  if ((res.headers.get("content-type") ?? "").includes("text/html")) return false;
  try {
    const body = (await res.clone().json()) as { translation?: unknown; message?: unknown; body?: { message?: unknown; status?: unknown } } | null;
    const text = `${String(body?.translation ?? "")} ${String(body?.message ?? "")} ${String(body?.body?.message ?? "")} ${String(body?.body?.status ?? "")}`;
    return /(does not expose an API|upgrade your Bubble subscription)/i.test(text);
  } catch {
    return false;
  }
}

async function readBubbleError(res: Response, secrets: (string | undefined)[]): Promise<string> {
  if ((res.headers.get("content-type") ?? "").includes("text/html")) return "";
  try {
    const b = (await res.clone().json()) as { message?: unknown; translation?: unknown; body?: { message?: unknown; status?: unknown } } | null;
    const raw = [b?.message, b?.translation, b?.body?.message, b?.body?.status].filter((x): x is string => typeof x === "string" && x.trim().length > 0).join(" / ");
    return raw ? scrubSecrets(raw, secrets).slice(0, 220) : "";
  } catch {
    return "";
  }
}

/** 401, or a JSON 403, is the token. An HTML 403 is a firewall block page in front of the app, not the token. */
async function checkRefusal(res: Response, secrets: (string | undefined)[]): Promise<void> {
  if (res.status === 401) {
    const detail = await readBubbleError(res, secrets);
    throw new ExportError("SOURCE_AUTH", `The app refused the Data API token (HTTP 401${detail ? `: ${detail}` : ""}).`);
  }
  if (res.status === 403) {
    if ((res.headers.get("content-type") ?? "").includes("text/html")) {
      throw new ExportError("SOURCE_UNREACHABLE", "The app's firewall blocked the request (HTTP 403 block page). Check the app's firewall or bot settings.");
    }
    const detail = await readBubbleError(res, secrets);
    throw new ExportError("SOURCE_AUTH", `The app refused the Data API token (HTTP 403${detail ? `: ${detail}` : ""}).`);
  }
}

export class BubbleDataApi implements SourceReader {
  readonly platform = "bubble" as const;
  requestsMade = 0;
  private readonly base: string;
  private readonly f: FetchLike;
  private last = 0;
  private readonly opts: DataApiOptions;
  private readonly token: string | undefined;
  private readonly secrets: (string | undefined)[];
  constructor(opts: DataApiOptions) {
    this.opts = opts;
    this.token = opts.token ? cleanBubbleKey(opts.token) : undefined;
    this.secrets = [opts.token, this.token];
    this.base = normalizeBaseUrl(opts.appBaseUrl) + (opts.version === "test" ? "/version-test" : "") + "/api/1.1";
    this.f = opts.fetch ?? ((i, init) => fetch(i, init));
  }

  private async get(path: string): Promise<Response> {
    const gap = this.opts.minIntervalMs ?? 0;
    const wait = this.last + gap - Date.now();
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.last = Date.now();
    this.requestsMade++;
    const headers: Record<string, string> = { accept: "application/json", "user-agent": USER_AGENT };
    if (this.token) headers.authorization = `Bearer ${this.token}`;
    try {
      // A 429, a 5xx or a dropped connection is retried a few times (reads are safe to repeat) before it is reported.
      // Redirects are not followed, so the token is only ever sent to the address that was named.
      return await fetchWithRetry(() => this.f(this.base + path, { method: "GET", headers, redirect: "manual" }), { retries: this.opts.retries, sleep: this.opts.sleep });
    } catch {
      throw new ExportError("SOURCE_UNREACHABLE", "The app could not be reached.");
    }
  }

  private status(res: Response, what: string): ExportError {
    if (res.status >= 300 && res.status < 400) return new ExportError("SOURCE_UNREACHABLE", `The app redirected the request (HTTP ${res.status}) for ${what}. Use the address the app is served from, for example its custom domain.`);
    return new ExportError("SOURCE_UNREACHABLE", `The app's API answered HTTP ${res.status} for ${what}.`);
  }

  async exposedTypes(): Promise<{ types: string[] | null }> {
    const res = await this.get("/meta");
    if (await isApiNotExposed(res)) {
      throw new ExportError("SOURCE_AUTH", `This app does not expose a Data API (HTTP ${res.status}). Turn it on in the app's Settings, API tab, and check that the plan includes it.`);
    }
    await checkRefusal(res, this.secrets);
    if (res.status === 429) throw new ExportError("SOURCE_RATE_LIMIT", "The app is limiting requests.");
    if (!res.ok) throw this.status(res, "/meta");
    let body: { types?: Record<string, unknown> };
    try {
      body = await res.json();
    } catch {
      throw new ExportError("SOURCE_UNREACHABLE", "The app's API did not return JSON. Check the app address.");
    }
    return { types: body.types && typeof body.types === "object" ? Object.keys(body.types) : null };
  }

  /** Pages by offset, oldest first (sorted by Created Date, so records added mid-run land at the end). */
  async page(apiType: string, opts: { cursor: number; limit: number }): Promise<SourcePage> {
    const q = new URLSearchParams({ limit: String(Math.max(1, Math.min(opts.limit, 100))), cursor: String(opts.cursor), sort_field: "Created Date" });
    const res = await this.get(`/obj/${encodeURIComponent(apiType)}?${q}`);
    if (await isApiNotExposed(res)) throw new ExportError("TYPE_NOT_EXPOSED", `The data type ${apiType} is not exposed in the Data API.`);
    await checkRefusal(res, this.secrets);
    if (res.status === 429) throw new ExportError("SOURCE_RATE_LIMIT", "The app is limiting requests.");
    if (res.status === 404) throw new ExportError("TYPE_NOT_EXPOSED", `The data type ${apiType} is not exposed in the Data API.`);
    if (!res.ok) throw this.status(res, apiType);
    const body = (await res.json().catch(() => null)) as { response?: { results?: Record<string, unknown>[]; cursor?: number; count?: number; remaining?: number } } | null;
    const r = body?.response;
    if (!r || !Array.isArray(r.results) || typeof r.remaining !== "number") throw new ExportError("SOURCE_UNREACHABLE", `Unexpected response shape for ${apiType}.`);
    const start = typeof r.cursor === "number" ? r.cursor : opts.cursor;
    const end = start + r.results.length;
    return { results: r.results, nextCursor: r.remaining > 0 ? end : null, total: end + r.remaining };
  }
}
