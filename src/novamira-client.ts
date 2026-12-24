// Talks to the MCP server that the Novamira plugin adds to a WordPress site.
//
// The server offers a few tools of its own: one lists the abilities of the site,
// one describes an ability and one runs an ability. This module finds the three
// by the form of their inputs, never by their names, and holds no list of
// abilities: what exists, and how it is marked, is what the site says.

import { NovamiraError, type FailureCode } from "./failures";

export type SiteLogin = { siteUrl: string; userName: string; password: string };

type Json = Record<string, unknown>;
type AbilityName = { name: string; label: string | null; description: string | null };

/** The marks of an ability as the site reports them; null where it reports none. */
export type AbilityMarks = {
  read_only: boolean | null;
  destructive: boolean | null;
  idempotent: boolean | null;
};

export type Ability = AbilityName & { input_schema: unknown; marks: AbilityMarks };
export type ListedAbility = Ability & { error?: string };

export type ReadResult =
  | { status: "done"; ability: string; result: unknown }
  | {
      status: "waiting_for_approval";
      ability: string;
      message: string;
      state: string;
      request_id: string;
      summary: string | null;
      dashboard_url: string | null;
    };

const MCP_ROUTE = "/wp-json/mcp/novamira";
// Novamira registers this namespace also while its abilities are switched off;
// the MCP route exists only while they are on.
const NAMESPACE_ROUTE = "/wp-json/novamira/v1";
const PROTOCOL_VERSION = "2025-06-18";
const REQUEST_TIMEOUT_MS = 30_000;
const END_SESSION_TIMEOUT_MS = 5_000;
const PARALLEL_DESCRIPTIONS = 5;
const TOOL_PAGES_LIMIT = 50;

const asObject = (value: unknown): Json =>
  typeof value === "object" && value !== null && !Array.isArray(value) ? (value as Json) : {};
const asText = (value: unknown): string | null => (typeof value === "string" ? value : null);
const asMark = (value: unknown): boolean | null => (typeof value === "boolean" ? value : null);

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

const escapePattern = (text: string) => text.replace(/[.*+?^${}()|[\]\\/]/g, "\\$&");

/**
 * Matches the login in the forms a site can send it back. WordPress shows an
 * application password, which has only letters and digits, in groups; the
 * separators may differ. The Basic value is matched as base64, as its URL form,
 * and with escaped characters.
 */
function loginPattern({ userName, password }: SiteLogin): RegExp {
  const compact = password.replace(/\s+/g, "");
  const forms = [password, compact, encodeURIComponent(password)].map(escapePattern);
  if (/^[A-Za-z0-9]+$/.test(compact)) forms.push([...compact].join("(?:%20|[^A-Za-z0-9])*"));
  for (const sent of new Set([password, compact])) {
    const basic = Buffer.from(`${userName}:${sent}`, "utf8").toString("base64").replace(/=+$/, "");
    forms.push(basic.replaceAll("+", "(?:\\+|-|%2[Bb])").replaceAll("/", "(?:\\\\?/|_|%2[Ff])"));
  }
  return new RegExp(forms.join("|"), "g");
}

/** The site a redirect leads to, without path and query. */
function redirectTarget(location: string | null, base: string): string | null {
  try {
    return location ? `it names ${new URL(location, base).origin}` : null;
  } catch {
    return null;
  }
}

type Answer = { status: number; headers: Headers; text: string };

class SiteSession {
  private readonly login: SiteLogin;
  private readonly authorization: string;
  private readonly secrets: RegExp;
  private sessionId: string | null = null;
  private nextId = 1;

  constructor(login: SiteLogin) {
    this.login = login;
    this.authorization = Buffer.from(`${login.userName}:${login.password}`, "utf8").toString("base64");
    this.secrets = loginPattern(login);
  }

  /** The same data of the site with the login removed from every text in it. */
  private redact(data: unknown): unknown {
    if (typeof data === "string") return data.replace(this.secrets, "[removed]");
    if (Array.isArray(data)) return data.map((entry) => this.redact(entry));
    if (typeof data !== "object" || data === null) return data;
    return Object.fromEntries(Object.entries(data).map(([key, value]) => [this.redact(key), this.redact(value)]));
  }

  /** The error for `code` with a text of the site, without the credentials. */
  failure(code: FailureCode, detail: string | null): NovamiraError {
    return new NovamiraError(code, String(this.redact(detail ?? "")));
  }

  private async send(method: string, route: string, body?: Json, timeout = REQUEST_TIMEOUT_MS): Promise<Answer> {
    const headers: Record<string, string> = {
      Accept: "application/json, text/event-stream",
      Authorization: `Basic ${this.authorization}`,
    };
    if (body) headers["Content-Type"] = "application/json";
    if (this.sessionId) {
      headers["Mcp-Session-Id"] = this.sessionId;
      headers["Mcp-Protocol-Version"] = PROTOCOL_VERSION;
    }
    const abort = new AbortController();
    const timer = setTimeout(() => abort.abort(), timeout);
    try {
      const response = await fetch(this.login.siteUrl + route, {
        method,
        headers,
        body: body && JSON.stringify(body),
        // The login must not follow the request to another address.
        redirect: "manual",
        cache: "no-store",
        signal: abort.signal,
      });
      return { status: response.status, headers: response.headers, text: await response.text() };
    } catch {
      // The error of `fetch` is left out: it can name the request with its headers.
      throw new NovamiraError(abort.signal.aborted ? "timeout" : "unreachable");
    } finally {
      clearTimeout(timer);
    }
  }

  private async rpc(method: string, params: Json): Promise<Json> {
    const answer = await this.send("POST", MCP_ROUTE, { jsonrpc: "2.0", id: this.nextId++, method, params });
    const { status } = answer;
    if (status >= 300 && status < 400) {
      throw this.failure("redirected", redirectTarget(answer.headers.get("location"), this.login.siteUrl));
    }
    const parsed = parseJson(answer.text);
    const body = asObject(parsed);
    if (body.jsonrpc === "2.0" && body.result !== undefined) {
      this.sessionId = answer.headers.get("mcp-session-id") ?? this.sessionId;
      return asObject(body.result);
    }
    if (body.jsonrpc === "2.0") {
      throw this.failure("site-error", asText(asObject(body.error).message) ?? `HTTP ${status}`);
    }
    // Not from the MCP server: WordPress itself or something in front of it.
    if (status === 401) throw new NovamiraError("wrong-password");
    if (status === 404) throw await this.missingRoute();
    if (parsed === undefined) throw this.failure("not-json", `HTTP ${status}`);
    if (status === 403) throw new NovamiraError("not-allowed");
    throw this.failure("site-error", asText(body.message) ?? `HTTP ${status}`);
  }

  /** Tells a site with switched-off abilities from an address without Novamira. */
  private async missingRoute(): Promise<NovamiraError> {
    const { text } = await this.send("GET", NAMESPACE_ROUTE);
    const installed = asObject(parseJson(text)).namespace === "novamira/v1";
    return new NovamiraError(installed ? "abilities-off" : "not-novamira");
  }

  async open(): Promise<void> {
    await this.rpc("initialize", {
      protocolVersion: PROTOCOL_VERSION,
      capabilities: {},
      clientInfo: { name: "cinatra-novamira-connector", version: "0.1.0" },
    });
    await this.send("POST", MCP_ROUTE, { jsonrpc: "2.0", method: "notifications/initialized" });
  }

  /** The site keeps a limited number of sessions, so each one is ended. */
  async close(): Promise<void> {
    if (!this.sessionId) return;
    await this.send("DELETE", MCP_ROUTE, undefined, END_SESSION_TIMEOUT_MS).catch(() => undefined);
  }

  /**
   * Every tool of the site by its name. A call names a tool, so a name must
   * stand for one tool only. A page that is not in the right form, a name used
   * twice and a list that does not end are refused.
   */
  async tools(): Promise<Map<string, Json>> {
    const all = new Map<string, Json>();
    let params: Json = {};
    for (let page = 0; page < TOOL_PAGES_LIMIT; page++) {
      const { tools, nextCursor } = await this.rpc("tools/list", params);
      if (!Array.isArray(tools)) break;
      for (const tool of tools.map(asObject)) {
        if (typeof tool.name !== "string" || all.has(tool.name)) throw new NovamiraError("unknown-tools");
        all.set(tool.name, tool);
      }
      if (nextCursor === undefined || nextCursor === null) return all;
      if (typeof nextCursor !== "string") break;
      params = { cursor: nextCursor };
    }
    throw new NovamiraError("unknown-tools");
  }

  /** Calls a tool and returns its data without the login. A call the site reports as failed throws `failed`. */
  async call(name: string, args: Json, failed: FailureCode): Promise<unknown> {
    const result = await this.rpc("tools/call", { name, arguments: args });
    const content = Array.isArray(result.content) ? result.content.map(asObject) : [];
    const text = asText(content.find((block) => block.type === "text")?.text);
    const data = result.structuredContent ?? (text === null ? undefined : parseJson(text));
    const reported = asText(asObject(data).error);
    if (result.isError === true || reported !== null) throw this.failure(failed, reported ?? text);
    return this.redact(data ?? { content });
  }
}

async function withSession<T>(login: SiteLogin, work: (session: SiteSession) => Promise<T>): Promise<T> {
  const session = new SiteSession(login);
  try {
    await session.open();
    return await work(session);
  } finally {
    await session.close();
  }
}

type SiteTools = { discover: string; describe: string; run: string };

/**
 * Finds the three tools by the form of their inputs and outputs. Anything but
 * exactly one tool for each part is refused: guessing could run something.
 */
async function findSiteTools(session: SiteSession): Promise<SiteTools> {
  const discover: string[] = [];
  const describe: string[] = [];
  const run: string[] = [];
  for (const [name, tool] of await session.tools()) {
    const inputs = asObject(asObject(tool.inputSchema).properties);
    const outputs = asObject(asObject(tool.outputSchema).properties);
    if ("ability_name" in inputs) ("parameters" in inputs ? run : describe).push(name);
    else if ("abilities" in outputs) discover.push(name);
  }
  if (discover.length !== 1 || describe.length !== 1 || run.length !== 1) {
    throw new NovamiraError("unknown-tools");
  }
  return { discover: discover[0], describe: describe[0], run: run[0] };
}

async function discoverNames(session: SiteSession, tools: SiteTools): Promise<AbilityName[]> {
  const { abilities } = asObject(await session.call(tools.discover, {}, "site-error"));
  if (!Array.isArray(abilities)) throw new NovamiraError("unknown-tools");
  const names = abilities.map(asObject).flatMap(({ name, label, description }) =>
    typeof name === "string" ? [{ name, label: asText(label), description: asText(description) }] : [],
  );
  if (names.length === 0) throw new NovamiraError("no-abilities");
  return names;
}

async function describeAbility(session: SiteSession, tools: SiteTools, name: string): Promise<Ability> {
  const info = asObject(await session.call(tools.describe, { ability_name: name }, "unknown-ability"));
  if (info.name !== name) throw session.failure("unknown-ability", "The answer describes another ability.");
  const marks = asObject(asObject(info.meta).annotations);
  return {
    name,
    label: asText(info.label),
    description: asText(info.description),
    input_schema: info.input_schema ?? null,
    marks: {
      read_only: asMark(marks.readonly),
      destructive: asMark(marks.destructive),
      idempotent: asMark(marks.idempotent),
    },
  };
}

/** The names of the abilities. The setup page uses it to prove that a login works. */
export async function listAbilityNames(login: SiteLogin): Promise<AbilityName[]> {
  return withSession(login, async (session) => discoverNames(session, await findSiteTools(session)));
}

/** Every ability with its inputs and its marks. */
export async function listAbilities(login: SiteLogin): Promise<ListedAbility[]> {
  return withSession(login, async (session) => {
    const tools = await findSiteTools(session);
    const names = await discoverNames(session, tools);

    const describe = async (entry: AbilityName): Promise<ListedAbility> => {
      try {
        return await describeAbility(session, tools, entry.name);
      } catch (error) {
        // An ability the site does not describe stays in the list and says so.
        // Any other failure is one of the whole site.
        if (!(error instanceof NovamiraError) || error.code !== "unknown-ability") throw error;
        const marks = { read_only: null, destructive: null, idempotent: null };
        return { ...entry, input_schema: null, marks, error: error.message };
      }
    };

    const listed: ListedAbility[] = [];
    for (let start = 0; start < names.length; start += PARALLEL_DESCRIPTIONS) {
      listed.push(...(await Promise.all(names.slice(start, start + PARALLEL_DESCRIPTIONS).map(describe))));
    }
    return listed;
  });
}

/**
 * Runs one ability, and only if the site, asked again for this call, marks it
 * read-only and not destructive. A mark that is missing refuses the call.
 */
export async function readAbility(login: SiteLogin, name: string, parameters: Json): Promise<ReadResult> {
  return withSession(login, async (session) => {
    const tools = await findSiteTools(session);
    const { marks } = await describeAbility(session, tools, name);
    if (marks.read_only !== true || marks.destructive !== false) {
      throw session.failure("not-marked-read-only", `Ability: ${name}`);
    }
    const data = await session.call(tools.run, { ability_name: name, parameters }, "ability-failed");
    const answer = asObject(data);
    if (typeof answer.request_id === "string" && typeof answer.state === "string") {
      return {
        status: "waiting_for_approval",
        ability: name,
        message:
          "Novamira on the site holds this call for approval. A person decides it in WordPress. This connector does not ask for the result.",
        state: answer.state,
        request_id: answer.request_id,
        summary: asText(answer.summary),
        dashboard_url: asText(answer.dashboard_url),
      };
    }
    return { status: "done", ability: name, result: answer.success === true && "data" in answer ? answer.data : data };
  });
}
