// The setup page and its actions, with the host modules replaced by fixtures.

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { checkNovamiraAction, connectNovamiraAction, disconnectNovamiraAction } from "../actions";
import { normalizeSiteUrl } from "../connection";
import { register } from "../register";
import NovamiraSetupPage from "../setup-page";
import { requireExtensionAction } from "./fixtures/host";
import { createSite, json, PASSWORD, sample } from "./fixtures/site";

const SETUP = "redirect:/connectors/cinatra-ai/novamira-connector/setup";

let site: ReturnType<typeof createSite>;
/** Every write of the connector to the host, in order. */
let writes: string[];
let stored: Map<string, unknown>;

const store = (port: string) => ({
  get: async (key: string) => stored.get(`${port}:${key}`) ?? null,
  set: async (key: string, value: unknown) => {
    writes.push(`set ${port}:${key}`);
    stored.set(`${port}:${key}`, value);
  },
  delete: async (key: string) => {
    writes.push(`delete ${port}:${key}`);
    stored.delete(`${port}:${key}`);
  },
});

function form(values: Record<string, string> = {}): FormData {
  const data = new FormData();
  const all = { siteAddress: "site.example/", userName: " admin ", applicationPassword: PASSWORD, ...values };
  for (const [name, value] of Object.entries(all)) data.set(name, value);
  return data;
}

beforeEach(() => {
  site = createSite();
  writes = [];
  stored = new Map();
  vi.stubGlobal("fetch", site.fetch);
  vi.mocked(requireExtensionAction).mockReset().mockResolvedValue(undefined);
  register({ settings: store("settings"), secrets: store("secrets"), mcp: { registerTool: () => undefined } } as never);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("connecting", () => {
  it("saves the address and the user name apart from the password, after a listing", async () => {
    site.fetch.mockImplementation(
      ((answer) => async (url, init) => {
        expect(writes).toEqual([]);
        return answer(url, init);
      })(site.fetch.getMockImplementation()!),
    );
    await expect(connectNovamiraAction(form())).rejects.toThrow(`${SETUP}?notice=connected`);
    expect(site.log).toContain("tools/call mcp-adapter-discover-abilities");
    expect(Object.fromEntries(stored)).toEqual({
      "settings:connection": { siteUrl: "https://site.example", userName: "admin", connectedAt: expect.any(String) },
      "secrets:application-password": PASSWORD,
    });
    expect(writes).toEqual([
      "delete settings:connection",
      "set secrets:application-password",
      "set settings:connection",
    ]);
  });

  it.each([
    ["the password is wrong", "wrong-password", () => json(sample.rest.wrongPassword, 401)],
    ["the answer is a page", "not-json", () => new Response("<html></html>")],
  ] as const)("saves nothing when %s", async (_case, code, respond) => {
    site.fetch.mockImplementation(async () => respond());
    await expect(connectNovamiraAction(form())).resolves.toEqual({ ok: false, code });
    expect(writes).toEqual([]);
  });

  it("saves nothing when the site offers no ability", async () => {
    site.abilities = [];
    await expect(connectNovamiraAction(form())).resolves.toEqual({ ok: false, code: "no-abilities" });
    expect(writes).toEqual([]);
  });

  it.each([
    ["invalid-address", { siteAddress: "http://site.example" }],
    ["invalid-credentials", { applicationPassword: " " }],
    ["invalid-credentials", { userName: "a:b" }],
  ])("answers %s without a request", async (code, values) => {
    await expect(connectNovamiraAction(form(values))).resolves.toEqual({ ok: false, code });
    expect(site.fetch).not.toHaveBeenCalled();
  });
});

describe("the site address", () => {
  it.each([
    ["site.example", "https://site.example"],
    [" https://site.example/blog/ ", "https://site.example/blog"],
    ["https://site.example/wp-json/mcp/novamira", "https://site.example"],
    ["http://localhost:8080", "http://localhost:8080"],
    ["http://192.168.1.4", "http://192.168.1.4"],
    ["http://wordpress", "http://wordpress"],
  ])("reads %s", (input, expected) => {
    expect(normalizeSiteUrl(input)).toBe(expected);
  });

  it.each(["", "http://site.example", "http://8.8.8.8", "ftp://site.example", "https://admin:x@site.example"])(
    "refuses %j",
    (input) => {
      expect(() => normalizeSiteUrl(input)).toThrow("The site address is not usable");
    },
  );
});

describe("the other actions", () => {
  beforeEach(async () => {
    await connectNovamiraAction(form()).catch(() => undefined);
    writes = [];
  });

  it("checks the saved connection", async () => {
    await expect(checkNovamiraAction()).resolves.toEqual({ ok: true });
    site.fetch.mockImplementation(async () => json(sample.rest.forbidden, 403));
    await expect(checkNovamiraAction()).resolves.toEqual({ ok: false, code: "not-allowed" });
    expect(writes).toEqual([]);
  });

  it("removes everything on disconnect", async () => {
    await expect(disconnectNovamiraAction()).rejects.toThrow(`${SETUP}?notice=disconnected`);
    expect(stored.size).toBe(0);
  });

  it("are refused for a person who may not manage the connector", async () => {
    site.fetch.mockClear();
    vi.mocked(requireExtensionAction).mockRejectedValue(new Error("forbidden"));
    for (const action of [() => connectNovamiraAction(form()), checkNovamiraAction, disconnectNovamiraAction]) {
      await expect(action()).rejects.toThrow("forbidden");
    }
    expect(requireExtensionAction).toHaveBeenCalledWith("@cinatra-ai/novamira-connector", "manage");
    expect(site.fetch).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
});

describe("the setup page", () => {
  const render = async () => renderToStaticMarkup(await NovamiraSetupPage());

  it("shows the saved address and user name, and never the password", async () => {
    expect(await render()).toContain('data-status="disconnected"');
    await connectNovamiraAction(form()).catch(() => undefined);
    const page = await render();
    expect(page).toContain('data-status="connected"');
    expect(page).toContain('value="https://site.example"');
    expect(page).toContain('value="admin"');
    expect(page).toContain('type="password"');
    expect(page).not.toContain(PASSWORD);
  });

  it("shows a text when the saved connection cannot be read", async () => {
    register({
      settings: { get: () => Promise.reject(new Error("down")) },
      secrets: store("secrets"),
      mcp: { registerTool: () => undefined },
    } as never);
    expect(await render()).toContain("Could not load the Novamira connection.");
  });
});
