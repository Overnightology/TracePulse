import { vi } from "vitest";

type Handler = unknown | ((init: RequestInit | undefined, url: string) => unknown);

/** Routes fetch calls by longest matching URL prefix. `{ __status, body }` values produce errors. */
export function mockFetch(routes: Record<string, Handler>) {
  const keys = Object.keys(routes).sort((a, b) => b.length - a.length);
  const fn = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = String(input);
    const key = keys.find((k) => url.startsWith(k));
    if (!key) return new Response(JSON.stringify({ error: { code: "NOT_MOCKED", message: url } }), { status: 500 });
    const handler = routes[key];
    const value = typeof handler === "function" ? (handler as (i: RequestInit | undefined, u: string) => unknown)(init, url) : handler;
    const v = value as { __status?: number; body?: unknown };
    if (v && typeof v === "object" && "__status" in v) return new Response(JSON.stringify(v.body), { status: v.__status });
    return new Response(JSON.stringify(value), { status: 200, headers: { "Content-Type": "application/json" } });
  });
  vi.stubGlobal("fetch", fn);
  return fn;
}
