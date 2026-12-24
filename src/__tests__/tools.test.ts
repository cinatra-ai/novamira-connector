// The tools are read the way the host reads them: from what register(ctx)
// registers. `fetch` is replaced in every test, so nothing reaches the network.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { FAILURE_TEXTS } from "../failures";
import { register } from "../register";
import { createSite, json, LOGIN, PASSWORD, sample, secretForms } from "./fixtures/site";

type Tool = { name: string; handler: (input: unknown) => Promise<any>; annotations: any; outward: unknown };

let site: ReturnType<typeof createSite>;
let tools: Map<string, Tool>;
let settings: Map<string, unknown>;

const list = async () => tools.get("novamira_abilities_list")!.handler({});
const read = async (ability: string, parameters?: unknown) =>
  tools.get("novamira_ability_read")!.handler({ ability, parameters });

function startHost(password = PASSWORD) {
  settings = new Map<string, unknown>([["connection", { siteUrl: LOGIN.siteUrl, userName: LOGIN.userName, version: "v1" }]]);
  const secrets = new Map([["application-password:v1", password]]);
  tools = new Map();
  register({
    settings: { get: async (key: string) => settings.get(key) ?? null },
    secrets: { get: async (key: string) => secrets.get(key) ?? null },
    mcp: { registerTool: (tool: Tool) => tools.set(tool.name, tool) },
  } as never);
}

beforeEach(() => {
  site = createSite();
  vi.stubGlobal("fetch", site.fetch);
  startHost();
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("the registered tools", () => {
  it("are the two reading tools, marked as reading", () => {
    expect([...tools.keys()]).toEqual(["novamira_abilities_list", "novamira_ability_read"]);
    for (const tool of tools.values()) {
      expect(tool.annotations).toMatchObject({
        readOnlyHint: true,
        destructiveHint: false,
        idempotentHint: true,
        openWorldHint: true,
      });
      expect(tool.outward).toBe("none");
    }
  });
});

describe("novamira_abilities_list", () => {
  it("returns every ability with its input and the marks of the site", async () => {
    const { abilities } = await list();
    expect(abilities.map((ability: any) => [ability.name, ability.marks])).toEqual([
      ["novamira/read-file", { read_only: true, destructive: false, idempotent: true }],
      ["novamira/delete-file", { read_only: false, destructive: true, idempotent: true }],
      ["novamira/write-file", { read_only: false, destructive: false, idempotent: true }],
      ["shop/list-orders", { read_only: null, destructive: null, idempotent: null }],
    ]);
    expect(abilities[0]).toMatchObject({
      label: "Read File",
      description: "Reads a file of the site.",
      input_schema: { required: ["path"] },
    });
  });

  it("keeps the order of the site when there are more abilities than parallel requests", async () => {
    site.abilities = Array.from({ length: 12 }, (_, index) => ({ ...site.abilities[0], name: `novamira/a-${index}` }));
    const { abilities } = await list();
    expect(abilities.map((ability: any) => ability.name)).toEqual(site.abilities.map((ability) => ability.name));
  });

  it("keeps an ability the site does not describe and says so", async () => {
    const describe = site.fetch.getMockImplementation()!;
    site.fetch.mockImplementation(async (url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      return body.params?.arguments?.ability_name === "shop/list-orders"
        ? json({
            jsonrpc: "2.0",
            id: body.id,
            result: { content: [{ type: "text", text: "Permission denied" }], isError: true },
          })
        : describe(url, init);
    });
    const { abilities } = await list();
    expect(abilities).toHaveLength(4);
    expect(abilities[3]).toMatchObject({
      name: "shop/list-orders",
      marks: { read_only: null },
      error: expect.stringContaining("Permission denied"),
    });
  });

  it("opens one session, sends the login only in its header and ends the session", async () => {
    await list();
    expect(site.log[0]).toBe("initialize");
    expect(site.log.at(-1)).toBe("DELETE");
    expect(site.log.filter((entry) => entry === "initialize")).toHaveLength(1);
    const basic = `Basic ${Buffer.from(`admin:${PASSWORD}`).toString("base64")}`;
    for (const { url, init } of site.requests) {
      expect(url).toBe("https://site.example/wp-json/mcp/novamira");
      expect(new Headers(init.headers).get("authorization")).toBe(basic);
      expect(String(init.body)).not.toContain(PASSWORD);
      expect(init.redirect).toBe("manual");
    }
  });
});

describe("novamira_ability_read", () => {
  it("runs an ability marked read-only and not destructive", async () => {
    await expect(read("novamira/read-file", { path: "robots.txt" })).resolves.toEqual({
      status: "done",
      ability: "novamira/read-file",
      result: sample.readFile.data,
    });
    expect(site.runs).toEqual([{ ability_name: "novamira/read-file", parameters: { path: "robots.txt" } }]);
  });

  it.each([
    ["destructive", "novamira/delete-file"],
    ["neither read-only nor destructive", "novamira/write-file"],
    ["with empty marks", "shop/list-orders"],
  ])("refuses an ability marked %s", async (_marks, ability) => {
    await expect(read(ability)).rejects.toThrow("novamira_ability_write");
    expect(site.runs).toEqual([]);
  });

  it.each([
    ["no annotations", {}],
    ["read-only alone", { annotations: { readonly: true } }],
    ["read-only and destructive", { annotations: { readonly: true, destructive: true } }],
    ["marks that are text", { annotations: { readonly: "true", destructive: "false" } }],
  ])("refuses an ability that reports %s", async (_marks, meta) => {
    site.abilities[0].meta = meta;
    await expect(read("novamira/read-file")).rejects.toThrow(FAILURE_TEXTS["not-marked-read-only"]);
    expect(site.runs).toEqual([]);
  });

  it("asks the site for the marks again at each call", async () => {
    await read("novamira/read-file");
    site.abilities[0].meta.annotations.readonly = false;
    await expect(read("novamira/read-file")).rejects.toThrow("novamira_ability_write");
    expect(site.runs).toHaveLength(1);
  });

  it("works when the site has other names for its three tools", async () => {
    site.tools[0].name = "one";
    site.tools[1].name = "two";
    site.tools[2].name = "three";
    await expect(list()).resolves.toMatchObject({ abilities: { length: 4 } });
    await expect(read("novamira/read-file")).resolves.toMatchObject({ status: "done" });
  });

  it("runs nothing when two tools look like the one that runs abilities", async () => {
    site.tools.push({ ...site.tools[2], name: "another-runner" });
    await expect(read("novamira/read-file")).rejects.toThrow(FAILURE_TEXTS["unknown-tools"]);
    expect(site.runs).toEqual([]);
  });

  it("reads every page of the tool list before it calls a tool", async () => {
    site.toolsPerPage = 1;
    await expect(read("novamira/read-file")).resolves.toMatchObject({ status: "done" });
    site.log.length = 0;
    site.tools.push({ ...site.tools[2], name: "another-runner" });
    site.toolsPerPage = 4;
    await expect(read("novamira/read-file")).rejects.toThrow(FAILURE_TEXTS["unknown-tools"]);
    expect(site.log.filter((entry) => entry.startsWith("tools/call"))).toEqual([]);
  });

  it.each([
    ["describes and the tool that runs", 1, 2],
    ["describes and a tool of another kind", 1, 3],
  ])("calls nothing when the tool that %s have one name", async (_case, first, second) => {
    site.tools[second].name = site.tools[first].name;
    await expect(read("novamira/read-file")).rejects.toThrow(FAILURE_TEXTS["unknown-tools"]);
    expect(site.log.filter((entry) => entry.startsWith("tools/call"))).toEqual([]);
  });

  it("calls nothing when a tool of another kind comes first under the name of one of the three", async () => {
    site.tools.unshift({ name: site.tools[1].name, inputSchema: { type: "object" } });
    await expect(read("novamira/read-file")).rejects.toThrow(FAILURE_TEXTS["unknown-tools"]);
    expect(site.log.filter((entry) => entry.startsWith("tools/call"))).toEqual([]);
  });

  it.each([
    ["without a list", {}],
    ["with a list that is none", { tools: {} }],
    ["with an entry that is no tool", { tools: [null] }],
    ["with a cursor that is none", { tools: [], nextCursor: 7 }],
  ])("calls nothing when the last page of the tool list comes %s", async (_case, result) => {
    const answer = site.fetch.getMockImplementation()!;
    site.fetch.mockImplementation(async (url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      if (body.method !== "tools/list") return answer(url, init);
      const first = { tools: site.tools, nextCursor: "2" };
      const page = body.params.cursor === undefined ? first : body.params.cursor === "2" ? result : { tools: [] };
      return json({ jsonrpc: "2.0", id: body.id, result: page });
    });
    await expect(read("novamira/read-file")).rejects.toThrow(FAILURE_TEXTS["unknown-tools"]);
    expect(site.log.filter((entry) => entry.startsWith("tools/call"))).toEqual([]);
  });

  it("refuses a tool list that does not end", async () => {
    const answer = site.fetch.getMockImplementation()!;
    site.fetch.mockImplementation(async (url, init) => {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      return body.method === "tools/list"
        ? json({ jsonrpc: "2.0", id: body.id, result: { tools: body.params.cursor ? [] : site.tools, nextCursor: "again" } })
        : answer(url, init);
    });
    await expect(read("novamira/read-file")).rejects.toThrow(FAILURE_TEXTS["unknown-tools"]);
    expect(site.runs).toEqual([]);
  });

  it("returns a call that waits for approval as that state and asks no further", async () => {
    site.runResult = { structuredContent: sample.waiting, content: [] };
    const answer = await read("novamira/read-file");
    expect(answer).toMatchObject({
      status: "waiting_for_approval",
      state: "pending_confirmation",
      request_id: sample.waiting.request_id,
      dashboard_url: sample.waiting.dashboard_url,
    });
    expect(answer).not.toHaveProperty("wait_url");
    // Every request of the call, whatever its address: none asks for the result.
    expect(site.log).toEqual([
      "initialize",
      "notifications/initialized",
      "tools/list",
      "tools/call mcp-adapter-get-ability-info",
      "tools/call mcp-adapter-execute-ability",
      "DELETE",
    ]);
    expect(site.requests).toHaveLength(site.log.length);
  });

  it("says that the site does not know the ability", async () => {
    await expect(read("novamira/nothing")).rejects.toThrow("Ability 'novamira/nothing' not found");
  });

  it("passes on what the site says about a failed ability", async () => {
    site.runResult = { content: [{ type: "text", text: "File not found." }], isError: true };
    await expect(read("novamira/read-file")).rejects.toThrow(`${FAILURE_TEXTS["ability-failed"]} (File not found.)`);
  });
});

describe("failures", () => {
  const route = "https://site.example/wp-json/novamira/v1";
  const html = (status: number) => new Response("<html></html>", { status });

  it("says that no site is connected", async () => {
    settings.clear();
    await expect(list()).rejects.toThrow(FAILURE_TEXTS["not-connected"]);
    expect(site.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["a wrong password", "wrong-password", () => json(sample.rest.wrongPassword, 401)],
    ["a user without the right", "not-allowed", () => json(sample.rest.forbidden, 403)],
    ["an address without WordPress", "not-novamira", () => html(404)],
    ["a WordPress site without Novamira", "not-novamira", () => json(sample.rest.noRoute, 404)],
    ["a page instead of JSON", "not-json", () => html(200)],
    ["an error page", "not-json", () => html(503)],
    ["an error of the site", "site-error", () => json({ code: "x", message: "Adapter unavailable." }, 500)],
    ["a redirect", "redirected", () => new Response(null, { status: 301, headers: { Location: "https://www.site.example/x?y" } })],
  ] as const)("has a text for %s", async (_case, code, respond) => {
    site.fetch.mockImplementation(async () => respond());
    await expect(list()).rejects.toThrow(FAILURE_TEXTS[code]);
  });

  it("tells switched-off abilities from a missing plugin", async () => {
    site.fetch.mockImplementation(async (url) =>
      url === route ? json(sample.rest.namespace) : json(sample.rest.noRoute, 404),
    );
    await expect(list()).rejects.toThrow(FAILURE_TEXTS["abilities-off"]);
  });

  it("reports a site without abilities instead of an empty list", async () => {
    site.abilities = [];
    await expect(list()).rejects.toThrow(FAILURE_TEXTS["no-abilities"]);
  });

  it("reports a site that does not answer in time", async () => {
    vi.useFakeTimers();
    site.fetch.mockImplementation(
      (_url, init) =>
        new Promise((_, reject) => init!.signal!.addEventListener("abort", () => reject(new Error("aborted")))),
    );
    const answer = expect(list()).rejects.toThrow(FAILURE_TEXTS.timeout);
    await vi.advanceTimersByTimeAsync(30_000);
    await answer;
  });

  it.each([
    ["of WordPress", PASSWORD],
    // Its Basic value holds a slash and a plus sign, which have other forms.
    ["with signs", "a~~~???>>> b~~~???>>>"],
  ])("removes a login %s that the site sends back in an answer", async (_case, password) => {
    startHost(password);
    const forms = secretForms(password);
    const leak = `Echo ${forms.join(" , ")} end`;
    site.abilities[0].description = leak;
    site.abilities[0].input_schema = { properties: { [leak]: { default: [leak] } } };
    site.runResult = { structuredContent: { success: true, data: { lines: [leak], [leak]: 1, size: 13 } }, content: [] };
    const answers: unknown[] = [await list(), await read("novamira/read-file")];
    expect(answers[1]).toMatchObject({ result: { size: 13 } });

    // The same as JSON inside a text block, where a slash can be escaped.
    const text = JSON.stringify({ success: true, data: leak }).replaceAll("/", "\\/");
    site.runResult = { content: [{ type: "text", text }] };
    answers.push(await read("novamira/read-file"));
    site.runResult = { content: [{ type: "text", text: leak }, { type: "resource", resource: { text: leak } }] };
    answers.push(await read("novamira/read-file"));
    site.runResult = { structuredContent: { ...sample.waiting, summary: leak, dashboard_url: leak }, content: [] };
    answers.push(await read("novamira/read-file"));

    for (const answer of answers) {
      const everything = JSON.stringify(answer);
      expect(everything).toContain("[removed]");
      for (const secret of forms) {
        expect(everything).not.toContain(secret);
        expect(everything).not.toContain(JSON.stringify(secret.replaceAll("/", "\\/")).slice(1, -1));
      }
    }
  });

  it("keeps the password out of every error and every log line", async () => {
    const lines = (["log", "info", "warn", "error", "debug"] as const).map((level) => vi.spyOn(console, level));
    const compact = PASSWORD.replaceAll(" ", "");
    const basic = Buffer.from(`admin:${PASSWORD}`).toString("base64");
    const leak = `Echo ${PASSWORD} ${compact} Basic ${basic}`;

    site.fetch.mockRejectedValueOnce(new TypeError(leak));
    const failed: unknown[] = [await list().catch((error: unknown) => error)];
    site.fetch.mockResolvedValueOnce(json({ jsonrpc: "2.0", id: 1, error: { code: -1, message: leak } }, 500));
    failed.push(await list().catch((error: unknown) => error));
    site.runResult = { content: [{ type: "text", text: leak }], isError: true };
    failed.push(await read("novamira/read-file").catch((error: unknown) => error));

    for (const error of failed) {
      expect(error).toBeInstanceOf(Error);
      const { message, stack, cause } = error as Error;
      const everything = `${message} ${stack} ${String(cause)}`;
      for (const secret of [PASSWORD, compact, basic]) expect(everything).not.toContain(secret);
    }
    expect((failed[2] as Error).message).toContain("Echo [removed]");
    for (const line of lines) expect(line).not.toHaveBeenCalled();
  });
});
