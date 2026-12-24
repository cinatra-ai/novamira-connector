// Asks a WordPress site whether a login may use Novamira. It hands out nothing
// the site says, only whether it worked or a fixed code for why not.

import { NovamiraError } from "./failures";

export type SiteLogin = { siteUrl: string; userName: string; password: string };

type Json = Record<string, unknown>;

const MCP_ROUTE = "/wp-json/mcp/novamira";
// Novamira registers this namespace also while its abilities are switched off;
// the MCP route exists only while they are on.
const NAMESPACE_ROUTE = "/wp-json/novamira/v1";
const PROTOCOL_VERSION = "2025-06-18";
const REQUEST_TIMEOUT_MS = 30_000;
const END_SESSION_TIMEOUT_MS = 5_000;
const ANSWER_LIMIT_BYTES = 5 * 1024 * 1024;

const asObject = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The text of an answer. One that is too large is not read to its end. */
async function readText(response: Response): Promise<string> {
  const reader = response.body?.getReader();
  if (!reader) return "";
  const decoder = new TextDecoder();
  let text = "";
  let size = 0;
  for (;;) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    size += value.byteLength;
    if (size > ANSWER_LIMIT_BYTES) {
      void reader.cancel().catch(() => undefined);
      throw new NovamiraError("answer-too-large");
    }
    text += decoder.decode(value, { stream: true });
  }
}

type Request = { method: string; route: string; headers?: Record<string, string>; body?: Json; timeout?: number };
type Answer = { status: number; headers: Headers; json: unknown };

async function send(login: SiteLogin, request: Request): Promise<Answer> {
  const basic = Buffer.from(`${login.userName}:${login.password}`, "utf8").toString("base64");
  const abort = new AbortController();
  const timer = setTimeout(() => abort.abort(), request.timeout ?? REQUEST_TIMEOUT_MS);
  try {
    const response = await fetch(login.siteUrl + request.route, {
      method: request.method,
      headers: {
        Accept: "application/json, text/event-stream",
        Authorization: `Basic ${basic}`,
        ...(request.body && { "Content-Type": "application/json" }),
        ...request.headers,
      },
      body: request.body && JSON.stringify(request.body),
      // The login must not follow the request to another address.
      redirect: "manual",
      cache: "no-store",
      signal: abort.signal,
    });
    return { status: response.status, headers: response.headers, json: parseJson(await readText(response)) };
  } catch (error) {
    if (error instanceof NovamiraError) throw error;
    // The error of `fetch` is left out: it can name the request with its headers.
    throw new NovamiraError(abort.signal.aborted ? "timeout" : "unreachable");
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Opens a session with the MCP server of Novamira and ends it again. Novamira
 * lets only a user who may manage it open one, so this proves the address, the
 * login and the right of the user. Throws a `NovamiraError` otherwise.
 */
export async function verifyLogin(login: SiteLogin): Promise<void> {
  const answer = await send(login, {
    method: "POST",
    route: MCP_ROUTE,
    body: {
      jsonrpc: "2.0",
      id: 1,
      method: "initialize",
      params: {
        protocolVersion: PROTOCOL_VERSION,
        capabilities: {},
        clientInfo: { name: "cinatra-novamira-connector", version: "0.1.0" },
      },
    },
  });
  const { status, json } = answer;
  if (status >= 300 && status < 400) throw new NovamiraError("redirected");
  if (status === 401) throw new NovamiraError("wrong-password");
  if (status === 404) throw await missingRoute(login);
  if (json === undefined) throw new NovamiraError("not-json");
  if (status === 403) throw new NovamiraError("not-allowed");
  const { jsonrpc, result } = asObject(json);
  if (status !== 200 || jsonrpc !== "2.0" || typeof asObject(result).protocolVersion !== "string") {
    throw new NovamiraError("site-error");
  }
  await endSession(login, answer.headers.get("mcp-session-id"));
}

/** Tells a site with switched-off abilities from an address without Novamira. */
async function missingRoute(login: SiteLogin): Promise<NovamiraError> {
  const { json } = await send(login, { method: "GET", route: NAMESPACE_ROUTE });
  return new NovamiraError(asObject(json).namespace === "novamira/v1" ? "abilities-off" : "not-novamira");
}

/** The site keeps a limited number of sessions. A failure here changes nothing. */
async function endSession(login: SiteLogin, sessionId: string | null): Promise<void> {
  if (!sessionId) return;
  await send(login, {
    method: "DELETE",
    route: MCP_ROUTE,
    headers: { "Mcp-Session-Id": sessionId, "Mcp-Protocol-Version": PROTOCOL_VERSION },
    timeout: END_SESSION_TIMEOUT_MS,
  }).catch(() => undefined);
}
