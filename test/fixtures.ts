import type { Deps } from "../src/run.ts";

/** A made-up app, "Sample Bookings", served by a fake fetch. No real app, person or address is involved. */
export const APP = "https://sample-bookings.example.com";

const id = (n: number) => `1700000000000x1${String(n).padStart(17, "0")}`;

export const customers = Array.from({ length: 3 }, (_, i) => ({
  _id: id(i + 1),
  "Created Date": `2026-01-0${i + 1}T09:00:00.000Z`,
  "Modified Date": `2026-01-0${i + 1}T10:00:00.000Z`,
  "Name": ["Ada Sample", "Ben O'Example", "Cleo Test"][i],
  "Phone": i === 2 ? null : `0400 000 00${i}`,
  "Vip": i === 0,
  "Tags": i === 0 ? ["early", "repeat"] : [],
}));

export function bookings(n: number) {
  return Array.from({ length: n }, (_, i) => ({
    _id: id(1000 + i),
    "Created Date": `2026-02-01T09:${String(i % 60).padStart(2, "0")}:00.000Z`,
    "Modified Date": "2026-02-02T09:00:00.000Z",
    "Created By": id(1),
    "Customer": id((i % 3) + 1),
    "Nights": (i % 4) + 1,
    "Paid": i % 2 === 0,
    "Status": i % 5 === 0 ? "Pending" : "Confirmed",
    "Notes": i === 0 ? "It's a \"quoted\" note\nwith a line break" : null,
    "Venue": { address: "1 Example St, Sampletown", lat: -33.1, lng: 151.2 },
  }));
}

export interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body?: string;
}

/** A fake Bubble Data API. `exposed` lists what /meta reports; a type missing from `data` answers 404. */
export function fakeBubble(data: Record<string, Record<string, unknown>[]>, opts: { exposed?: string[]; requireToken?: string } = {}) {
  const calls: Call[] = [];
  const fetch = async (input: string, init?: RequestInit): Promise<Response> => {
    const headers = Object.fromEntries(Object.entries((init?.headers ?? {}) as Record<string, string>));
    calls.push({ url: input, method: init?.method ?? "GET", headers });
    const u = new URL(input);
    if (opts.requireToken && headers.authorization !== `Bearer ${opts.requireToken}`) {
      return Response.json({ status: "ERROR", message: `Bad token (you sent ${headers.authorization ?? "nothing"})` }, { status: 401 });
    }
    if (u.pathname.endsWith("/api/1.1/meta")) {
      return Response.json({ get: [], post: [], types: Object.fromEntries((opts.exposed ?? Object.keys(data)).map((t) => [t, {}])) });
    }
    const m = /\/api\/1\.1\/obj\/([^/]+)$/.exec(u.pathname);
    const rows = m ? data[decodeURIComponent(m[1])] : undefined;
    if (!rows) return Response.json({ status: "ERROR" }, { status: 404 });
    const limit = Number(u.searchParams.get("limit") ?? 100);
    const cursor = Number(u.searchParams.get("cursor") ?? 0);
    const results = rows.slice(cursor, cursor + limit);
    return Response.json({ response: { cursor, results, count: results.length, remaining: rows.length - cursor - results.length } });
  };
  return { fetch, calls };
}

export function deps(over: Partial<Deps> = {}) {
  const out: string[] = [];
  const err: string[] = [];
  const d: Deps = { env: {}, out: (l) => out.push(l), err: (l) => err.push(l), sleep: async () => {}, ...over };
  return { d, out, err, text: () => [...out, ...err].join("\n") };
}
