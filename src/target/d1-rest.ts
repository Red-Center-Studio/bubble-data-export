import type { QueryResult, TargetDb } from "../core/target.ts";
import { ExportError } from "../core/errors.ts";
import { fetchWithRetry, type Sleep } from "../core/retry.ts";
import { cleanIdValue, cleanSecretValue, scrubSecrets } from "../core/tokens.ts";

/**
 * A D1 database through the Cloudflare REST API, with a token the user scoped. One statement per call.
 * POST .../d1/database/{id}/query with {sql} answers {success, errors, result: [{results, meta: {changes}}]}.
 */
const API = "https://api.cloudflare.com/client/v4";
type FetchLike = (url: string, init?: RequestInit) => Promise<Response>;

interface Envelope<T> {
  success: boolean;
  errors?: { code?: number; message?: string }[];
  result: T;
}

function formatCfErrors(json: Envelope<unknown> | null, secrets: (string | undefined)[]): string {
  const raw = json?.errors
    ?.map((e) => {
      const msg = e.message?.trim() ?? "";
      return e.code !== undefined ? `code ${e.code}${msg ? `: ${msg}` : ""}` : msg;
    })
    .filter(Boolean)
    .join("; ");
  return raw ? scrubSecrets(raw, secrets).slice(0, 260) : "";
}

export interface D1Options {
  accountId: string;
  databaseId: string;
  token: string;
  fetch?: FetchLike;
  /** Extra tries for a 429, 5xx or dropped connection (default 3) and the pause between them. */
  retries?: number;
  sleep?: Sleep;
}

/** SQL that gives the same result when sent twice (a read, an upsert, IF [NOT] EXISTS): safe to resend after a 5xx or a dropped connection. */
export function repeatable(sql: string): boolean {
  return /^\s*(select|with|pragma|explain)\b/i.test(sql) || /\bon\s+conflict\b|^\s*insert\s+or\s+(replace|ignore)\b|\bif\s+(not\s+)?exists\b/i.test(sql);
}

export class CloudflareD1 implements TargetDb {
  private readonly o: D1Options;
  private readonly url: string;
  private readonly token: string;
  private readonly secrets: (string | undefined)[];
  constructor(o: D1Options) {
    this.o = o;
    this.token = cleanSecretValue(o.token, { stripBearer: true });
    this.secrets = [o.token, this.token];
    const account = cleanIdValue(o.accountId);
    const db = cleanIdValue(o.databaseId);
    if (!/^[A-Za-z0-9-]+$/.test(account) || !/^[A-Za-z0-9-]+$/.test(db)) throw new ExportError("INVALID_INPUT", "CLOUDFLARE_ACCOUNT_ID and D1_DATABASE_ID may contain only letters, digits and hyphens.");
    this.url = `${API}/accounts/${account}/d1/database/${db}/query`;
  }

  async run(sql: string): Promise<QueryResult> {
    const f = this.o.fetch ?? fetch;
    let res: Response;
    try {
      res = await fetchWithRetry(
        () =>
          f(this.url, {
            method: "POST",
            headers: { authorization: `Bearer ${this.token}`, "content-type": "application/json", "user-agent": "bubble-data-export/0.1" },
            body: JSON.stringify({ sql }),
            redirect: "manual",
          }),
        { retries: this.o.retries, sleep: this.o.sleep, onlyRateLimit: !repeatable(sql) },
      );
    } catch {
      throw new ExportError("CF_ERROR", "The Cloudflare API could not be reached.");
    }
    if (res.status === 429) throw new ExportError("CF_RATE_LIMIT", "Cloudflare's API limit for this token was reached.");
    const json = (await res.json().catch(() => null)) as Envelope<{ results?: Record<string, unknown>[]; meta?: { changes?: number } }[]> | null;
    const detail = formatCfErrors(json, this.secrets);
    if (res.status === 401 || res.status === 403) {
      throw new ExportError("CF_AUTH", `Cloudflare answered HTTP ${res.status}${detail ? ` (${detail})` : ""}. Check the account id, the database id and that the token has Account, D1, Edit permission.`);
    }
    if (!json || !res.ok || !json.success) throw new ExportError("CF_ERROR", `Cloudflare D1 answered an error: ${(detail || `HTTP ${res.status}`).slice(0, 300)}`);
    const first = json.result[0] ?? {};
    return { rows: first.results ?? [], changes: first.meta?.changes ?? 0 };
  }
}
