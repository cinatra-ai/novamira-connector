// What the connector sends to the site, and what it makes of each answer.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FAILURE_TEXTS, type FailureCode } from "../failures";
import { verifyLogin } from "../site";
import { createSite, forbidden, json, noRoute, PASSWORD, wrongPassword } from "./fixtures/site";

const LOGIN = { siteUrl: "https://site.example/blog", userName: "admin", password: PASSWORD };
const ENDPOINT = "https://site.example/blog/wp-json/mcp/novamira";

let site: ReturnType<typeof createSite>;

beforeEach(() => {
  site = createSite();
  vi.stubGlobal("fetch", site.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

it("opens one session with the login and ends it", async () => {
  await verifyLogin(LOGIN);
  expect(site.requests.map(({ method, url, body }) => [method, url, body?.method])).toEqual([
    ["POST", ENDPOINT, "initialize"],
    ["DELETE", ENDPOINT, undefined],
  ]);
  for (const { headers, redirect } of site.requests) {
    expect(headers.get("authorization")).toBe(`Basic ${Buffer.from(`admin:${PASSWORD}`).toString("base64")}`);
    expect(redirect).toBe("manual");
  }
  expect(site.requests[1].headers.get("mcp-session-id")).toBe("session-1");
});

it("accepts the login also when the end of the session fails", async () => {
  const answer = site.fetch.getMockImplementation()!;
  site.fetch.mockImplementation(async (url, init) => {
    if (init?.method === "DELETE") throw new Error("down");
    return answer(url, init);
  });
  await expect(verifyLogin(LOGIN)).resolves.toBeUndefined();
});

const answers: Array<[string, FailureCode, () => Response | Promise<Response>]> = [
  ["a wrong password", "wrong-password", wrongPassword],
  ["a user without the right", "not-allowed", forbidden],
  ["an address without Novamira", "not-novamira", noRoute],
  ["a redirect", "redirected", () => new Response(null, { status: 301, headers: { Location: "https://www.site.example/" } })],
  ["a page", "not-json", () => new Response("<html></html>")],
  ["a page of a firewall", "not-json", () => new Response("<html></html>", { status: 403 })],
  ["a server error", "site-error", () => json({ code: "internal_server_error" }, 500)],
  ["an error of the MCP server", "site-error", () => json({ jsonrpc: "2.0", id: 1, error: { code: -32603, message: "x" } })],
  ["a result that is null", "site-error", () => json({ jsonrpc: "2.0", id: 1, result: null })],
  ["a result without a protocol version", "site-error", () => json({ jsonrpc: "2.0", id: 1, result: {} })],
  ["JSON of something else", "site-error", () => json({ ok: true })],
  ["no connection", "unreachable", () => Promise.reject(new Error("connect failed"))],
];

it.each(answers)("gives %s its own text", async (_case, code, answer) => {
  site.initialize = answer;
  await expect(verifyLogin(LOGIN)).rejects.toMatchObject({ code, message: FAILURE_TEXTS[code] });
});

it("stops reading an answer that is too large", async () => {
  let sent = 0;
  const chunk = new Uint8Array(1024 * 1024).fill(32);
  const endless = new ReadableStream({
    pull(controller) {
      sent += 1;
      if (sent > 50) controller.close();
      else controller.enqueue(chunk);
    },
  });
  site.initialize = () => new Response(endless);
  await expect(verifyLogin(LOGIN)).rejects.toMatchObject({ code: "answer-too-large" });
  expect(sent).toBeLessThan(10);
});

it("tells switched-off abilities from an address without Novamira", async () => {
  site.initialize = noRoute;
  site.other = () => json({ namespace: "novamira/v1", routes: {} });
  await expect(verifyLogin(LOGIN)).rejects.toThrow(FAILURE_TEXTS["abilities-off"]);
  expect(site.requests[1].url).toBe("https://site.example/blog/wp-json/novamira/v1");
});

it("stops after 30 seconds", async () => {
  vi.useFakeTimers();
  site.fetch.mockImplementation(
    (_url, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted")))),
  );
  const outcome = expect(verifyLogin(LOGIN)).rejects.toThrow(FAILURE_TEXTS.timeout);
  await vi.advanceTimersByTimeAsync(30_000);
  await outcome;
});

it("never repeats what the site or the network says", async () => {
  const log = (["log", "info", "warn", "error", "debug"] as const).map((name) => vi.spyOn(console, name));
  const echo = `${PASSWORD} ${Buffer.from(`admin:${PASSWORD}`).toString("base64")}`;
  const echoes = [
    () => json({ jsonrpc: "2.0", id: 1, error: { code: 1, message: echo } }),
    () => json({ message: echo }, 500),
    () => new Response(echo),
    () => new Response(null, { status: 302, headers: { Location: `https://x.example/?${encodeURIComponent(echo)}` } }),
    () => Promise.reject(new Error(echo)),
  ];
  for (const answer of echoes) {
    site.initialize = answer;
    const error: Error = await verifyLogin(LOGIN).then(
      () => expect.unreachable(),
      (reason) => reason,
    );
    expect(Object.values(FAILURE_TEXTS)).toContain(error.message);
    expect(error.cause).toBeUndefined();
  }
  for (const spy of log) expect(spy).not.toHaveBeenCalled();
  vi.restoreAllMocks();
});
