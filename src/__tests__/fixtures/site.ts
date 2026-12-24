// A Novamira site for the tests: it answers `fetch` from the recorded sample.

import { readFileSync } from "node:fs";
import { vi } from "vitest";

type Json = Record<string, any>;

export const sample: Json = JSON.parse(readFileSync(new URL("./novamira-2.0.5.json", import.meta.url), "utf8"));

export const PASSWORD = "abcd EFGH 1234 ijkl MNOP 5678";
/** The login as the site gets it, in the forms a site could send it back. */
export function secretForms(password: string): string[] {
  const compact = password.replaceAll(" ", "");
  const basic = Buffer.from(`admin:${password}`);
  const basicCompact = Buffer.from(`admin:${compact}`);
  return [
    password,
    compact,
    encodeURIComponent(password),
    ...[basic, basicCompact].flatMap((value) => [value.toString("base64"), value.toString("base64url")]),
  ];
}
export const LOGIN = { siteUrl: "https://site.example", userName: "admin", password: PASSWORD };

const SESSION = "session-1";
const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { "Content-Type": "application/json", ...headers } });

export function createSite() {
  const site = {
    tools: structuredClone(sample.tools) as Json[],
    abilities: structuredClone(sample.abilities) as Json[],
    /** The result of the tool that runs an ability. */
    runResult: { structuredContent: sample.readFile, content: [], isError: false } as Json,
    /** Every request, in order: "POST tools/call mcp-adapter-…" and so on. */
    log: [] as string[],
    runs: [] as Json[],
    /** How many tools one answer of tools/list holds. */
    toolsPerPage: 100,
    requests: [] as Array<{ url: string; init: RequestInit }>,
    fetch: vi.fn(async (input: unknown, init: RequestInit = {}): Promise<Response> => {
      const url = String(input);
      site.requests.push({ url, init });
      if (!url.endsWith("/wp-json/mcp/novamira")) {
        site.log.push(`${init.method ?? "GET"} ${url}`);
        return json(sample.rest.noRoute, 404);
      }
      if (init.method === "DELETE") {
        site.log.push("DELETE");
        return json(null);
      }
      const { id, method, params } = JSON.parse(String(init.body)) as Json;
      const called = method === "tools/call" ? `${method} ${params.name}` : method;
      site.log.push(called);
      if (method === "initialize") {
        return json({ jsonrpc: "2.0", id, result: sample.initialize }, 200, { "Mcp-Session-Id": SESSION });
      }
      if (new Headers(init.headers).get("mcp-session-id") !== SESSION) {
        return json({ jsonrpc: "2.0", id, error: { code: -32600, message: "Missing Mcp-Session-Id header" } }, 400);
      }
      if (method === "notifications/initialized") return new Response(null, { status: 202 });
      if (method === "tools/list") {
        const start = Number(params.cursor ?? 0);
        const end = start + site.toolsPerPage;
        const next = end < site.tools.length ? { nextCursor: String(end) } : {};
        return json({ jsonrpc: "2.0", id, result: { tools: site.tools.slice(start, end), ...next } });
      }
      return json({ jsonrpc: "2.0", id, result: call(params.name, params.arguments) });
    }),
  };

  function call(name: string, args: Json): Json {
    const [discover, describe, run] = site.tools.map((tool) => tool.name);
    if (name === discover) {
      const abilities = site.abilities.map(({ name, label, description }) => ({ name, label, description }));
      return { structuredContent: { novamira_instructions: "", abilities }, content: [] };
    }
    if (name === describe) {
      const found = site.abilities.find((ability) => ability.name === args.ability_name);
      return { structuredContent: found ?? { error: `Ability '${args.ability_name}' not found` }, content: [] };
    }
    if (name === run) {
      site.runs.push(args);
      return site.runResult;
    }
    throw new Error(`The connector must not call ${name}.`);
  }

  return site;
}

export { json };
