// A Novamira site for the tests. The answers are written by hand in the form the
// code of Novamira 2.0.5 and WordPress gives them.

import { vi } from "vitest";

export const PASSWORD = "abcd EFGH 1234 ijkl MNOP 5678";

export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

const refusal = (code: string, message: string, status: number) => () => json({ code, message, data: { status } }, status);

export const wrongPassword = refusal("incorrect_password", "The provided password is an invalid application password.", 401);
export const forbidden = refusal("rest_forbidden", "Sorry, you are not allowed to do that.", 403);
export const noRoute = refusal("rest_no_route", "No route was found matching the URL and request method.", 404);

export type SiteRequest = { method: string; url: string; headers: Headers; body: any; redirect?: string };

export function createSite() {
  const site = {
    requests: [] as SiteRequest[],
    /** The answer to `initialize`. */
    initialize: (): Response | Promise<Response> =>
      json(
        {
          jsonrpc: "2.0",
          id: 1,
          result: { protocolVersion: "2025-06-18", capabilities: { tools: {} }, serverInfo: { name: "Novamira" } },
        },
        200,
        { "Mcp-Session-Id": "session-1" },
      ),
    /** The answer to every request that is not for the MCP server. */
    other: noRoute,
    fetch: vi.fn(async (input: unknown, init: RequestInit = {}): Promise<Response> => {
      const url = String(input);
      const method = init.method ?? "GET";
      const body = init.body ? JSON.parse(String(init.body)) : undefined;
      site.requests.push({ method, url, headers: new Headers(init.headers), body, redirect: init.redirect });
      if (!url.endsWith("/wp-json/mcp/novamira")) return site.other();
      return method === "DELETE" ? json(null) : site.initialize();
    }),
  };
  return site;
}
