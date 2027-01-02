// The setup page and its actions, with the host modules replaced by fixtures.

import { isDeepStrictEqual } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { renderToStaticMarkup } from "react-dom/server";
import { checkNovamiraAction, connectNovamiraAction, disconnectNovamiraAction } from "../actions";
import { normalizeSiteUrl } from "../connection";
import { register } from "../register";
import NovamiraSetupPage from "../setup-page";
import { requireExtensionAction } from "./fixtures/host";
import { createSite, forbidden, PASSWORD, wrongPassword } from "./fixtures/site";

const SETUP = "redirect:/connectors/cinatra-ai/novamira-connector/setup";

const capabilities = { registerProvider: () => undefined };
let site: ReturnType<typeof createSite>;
/** Every write of the connector to the host, in order. */
let writes: string[];
let stored: Map<string, unknown>;
/** Which writes the host refuses, before or after it has done them. */
let fails: (write: string) => boolean;
let failsAfter: (write: string) => boolean;
/** Every read of the connector from the host. */
let reads: string[];
/** Runs once before the settings are written. */
let beforeSettingsSet: (() => Promise<void>) | null;
/** Runs once before the settings are deleted. */
let beforeSettingsDelete: (() => Promise<void>) | null;
/** Writes and deletes of a setting that have no condition. */
let unconditional: string[];
/** Runs once between the reading of the address and of the password. */
let beforeSecret: (() => Promise<void>) | null;
/** Runs once before the removal of a password. */
let beforeSecretDelete: (() => Promise<void>) | null;

const saved = () => stored.get("settings:connection") as { siteUrl: string; version: string } | undefined;

function write(entry: string, change: () => void) {
  if (fails(entry)) throw new Error("the host refused the write");
  writes.push(entry);
  change();
  if (failsAfter(entry)) throw new Error("the host failed after the write");
}

const store = (port: string) => ({
  get: async (key: string) => {
    reads.push(`${port}:${key}`);
    if (port === "secrets") await beforeSecret?.();
    return stored.get(`${port}:${key}`) ?? null;
  },
  set: async (key: string, value: unknown) => {
    if (port === "settings") {
      unconditional.push(`set ${key}`);
      await beforeSettingsSet?.();
    }
    write(`set ${port}:${key}`, () => stored.set(`${port}:${key}`, value));
  },
  delete: async (key: string) => {
    if (port === "secrets") await beforeSecretDelete?.();
    else {
      unconditional.push(`delete ${key}`);
      await beforeSettingsDelete?.();
    }
    write(`delete ${port}:${key}`, () => stored.delete(`${port}:${key}`));
  },
  // The conditional write of the host: JSON content is compared, and null stands for an absent value.
  compareAndSet: async (key: string, expected: unknown, next: unknown) => {
    await (next === null ? beforeSettingsDelete : beforeSettingsSet)?.();
    // A refused write changes nothing, so it is not listed.
    if (!isDeepStrictEqual(stored.get(`${port}:${key}`) ?? null, expected)) return false;
    write(`${next === null ? "delete" : "set"} ${port}:${key}`, () => {
      if (next === null) stored.delete(`${port}:${key}`);
      else stored.set(`${port}:${key}`, next);
    });
    return true;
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
  reads = [];
  beforeSettingsSet = null;
  beforeSettingsDelete = null;
  unconditional = [];
  stored = new Map();
  fails = () => false;
  failsAfter = () => false;
  beforeSecret = null;
  beforeSecretDelete = null;
  vi.stubGlobal("fetch", site.fetch);
  vi.mocked(requireExtensionAction).mockReset().mockResolvedValue(undefined);
  register({ settings: store("settings"), secrets: store("secrets"), capabilities } as never);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("connecting", () => {
  it("saves the address and the user name apart from the password, after the site accepted them", async () => {
    const writesAtRequest: number[] = [];
    const answer = site.initialize;
    site.initialize = () => {
      writesAtRequest.push(writes.length);
      return answer();
    };
    await expect(connectNovamiraAction(form())).rejects.toThrow(`${SETUP}?notice=connected`);
    expect(writesAtRequest).toEqual([0]);
    const { version } = saved()!;
    expect(Object.fromEntries(stored)).toEqual({
      "settings:connection": { siteUrl: "https://site.example", userName: "admin", version },
      [`secrets:application-password:${version}`]: PASSWORD,
    });
    expect(writes).toEqual([`set secrets:application-password:${version}`, "set settings:connection"]);
  });

  it("replaces a connection and leaves nothing of the old one", async () => {
    await connectNovamiraAction(form()).catch(() => undefined);
    const old = saved()!.version;
    await connectNovamiraAction(form({ siteAddress: "other.example", applicationPassword: "second" })).catch(() => undefined);
    expect(saved()).toMatchObject({ siteUrl: "https://other.example" });
    expect(saved()!.version).not.toBe(old);
    expect([...stored.values()]).toEqual([expect.anything(), "second"]);
  });

  it.each(["set secrets:", "set settings:"])("keeps the old connection when a write fails: %s", async (write) => {
    await connectNovamiraAction(form()).catch(() => undefined);
    const before = Object.fromEntries(stored);
    fails = (entry) => entry.startsWith(write);
    const second = form({ siteAddress: "other.example", applicationPassword: "second" });
    await expect(connectNovamiraAction(second)).resolves.toEqual({ ok: false, code: "connector-error" });
    fails = () => false;
    expect(Object.fromEntries(stored)).toEqual(before);
    await expect(checkNovamiraAction()).resolves.toEqual({ ok: true });
  });

  it("leaves no password when the host stores it and then reports an error", async () => {
    await connectNovamiraAction(form()).catch(() => undefined);
    const before = Object.fromEntries(stored);
    failsAfter = (entry) => entry.startsWith("set secrets:");
    const second = form({ siteAddress: "other.example", applicationPassword: "second" });
    await expect(connectNovamiraAction(second)).resolves.toEqual({ ok: false, code: "connector-error" });
    expect(Object.fromEntries(stored)).toEqual(before);
  });

  it("keeps the new connection when only the removal of the old password fails", async () => {
    await connectNovamiraAction(form()).catch(() => undefined);
    fails = (entry) => entry.startsWith("delete secrets:");
    const second = form({ siteAddress: "other.example", applicationPassword: "second" });
    await expect(connectNovamiraAction(second)).rejects.toThrow("?notice=connected");
    await expect(checkNovamiraAction()).resolves.toEqual({ ok: true });
    expect(site.requests.at(-1)!.url).toContain("https://other.example/");
  });

  it("keeps the new connection when the host reports an error after it was switched", async () => {
    await connectNovamiraAction(form()).catch(() => undefined);
    failsAfter = (entry) => entry === "set settings:connection";
    const second = form({ siteAddress: "other.example", applicationPassword: "second" });
    await expect(connectNovamiraAction(second)).rejects.toThrow("?notice=connected");
    failsAfter = () => false;
    await expect(checkNovamiraAction()).resolves.toEqual({ ok: true });
  });

  it("never sends the new password to the old site when a reconnect comes between", async () => {
    await connectNovamiraAction(form()).catch(() => undefined);
    // The check has read the old address; then the whole reconnect happens.
    beforeSecret = async () => {
      beforeSecret = null;
      await connectNovamiraAction(form({ siteAddress: "other.example", applicationPassword: "second" })).catch(() => undefined);
      site.requests.length = 0;
    };
    await expect(checkNovamiraAction()).resolves.toEqual({ ok: false, code: "connection-changed" });
    expect(site.requests).toEqual([]);
    await expect(checkNovamiraAction()).resolves.toEqual({ ok: true });
  });

  it("keeps the address and the password of one login when two people connect at once", async () => {
    // The first one has stored its password; then the second one runs to its end.
    beforeSettingsSet = async () => {
      beforeSettingsSet = null;
      const second = form({ siteAddress: "other.example", applicationPassword: "second" });
      await expect(connectNovamiraAction(second)).rejects.toThrow(`${SETUP}?notice=connected`);
      expect(saved()!.siteUrl).toBe("https://other.example");
    };
    await expect(connectNovamiraAction(form())).rejects.toThrow(`${SETUP}?notice=connected`);
    expect(beforeSettingsSet).toBeNull();
    const { siteUrl, version } = saved()!;
    expect([
      ["https://site.example", PASSWORD],
      ["https://other.example", "second"],
    ]).toContainEqual([siteUrl, stored.get(`secrets:application-password:${version}`)]);
  });

  it.each([
    ["the password is wrong", "wrong-password", wrongPassword],
    ["the answer is a page", "not-json", () => new Response("<html></html>")],
  ] as const)("saves nothing when %s", async (_case, code, respond) => {
    site.initialize = respond;
    await expect(connectNovamiraAction(form())).resolves.toEqual({ ok: false, code });
    expect(writes).toEqual([]);
  });

  it.each([
    ["invalid-address", { siteAddress: "http://site.example" }],
    ["invalid-credentials", { applicationPassword: " " }],
    ["invalid-credentials", { userName: "a:b" }],
    ["invalid-credentials", { userName: "admin\u0000" }],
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
    ["https://site.example/wp-admin/", "https://site.example"],
    ["https://site.example/blog/wp-admin/options-general.php?page=novamira", "https://site.example/blog"],
    ["https://site.example/wp-login.php?redirect_to=x", "https://site.example"],
    ["https://site.example/wp-administration", "https://site.example/wp-administration"],
    ["http://localhost:8080", "http://localhost:8080"],
    ["http://novamira.localhost", "http://novamira.localhost"],
    ["http://127.0.0.2:8080", "http://127.0.0.2:8080"],
    ["http://[::1]:8080", "http://[::1]:8080"],
  ])("reads %s", (input, expected) => {
    expect(normalizeSiteUrl(input)).toBe(expected);
  });

  it.each([
    "",
    "http://site.example",
    "http://8.8.8.8",
    "ftp://site.example",
    "https://admin:x@site.example",
    // Only this machine is reached without https: any other name can resolve to a public address.
    "http://wordpress",
    "http://site.local",
    "http://site.internal",
    "http://192.168.1.4",
    "http://10.0.0.1",
    "http://localhost.example",
    "http://127.0.0.1.example",
    "http://[::ffff:8.8.8.8]",
  ])("refuses %j", (input) => {
    expect(() => normalizeSiteUrl(input)).toThrow("The site address is not usable");
  });
});

describe("the other actions", () => {
  beforeEach(async () => {
    await connectNovamiraAction(form()).catch(() => undefined);
    writes = [];
  });

  it("checks the saved connection", async () => {
    await expect(checkNovamiraAction()).resolves.toEqual({ ok: true });
    site.initialize = forbidden;
    await expect(checkNovamiraAction()).resolves.toEqual({ ok: false, code: "not-allowed" });
    expect(writes).toEqual([]);
  });

  it("removes everything on disconnect", async () => {
    await expect(disconnectNovamiraAction()).rejects.toThrow(`${SETUP}?notice=disconnected`);
    expect(stored.size).toBe(0);
  });

  it("leaves a connection that was saved while the disconnect ran", async () => {
    // The disconnect has read the old connection; then the whole reconnect happens.
    beforeSecretDelete = async () => {
      beforeSecretDelete = null;
      await connectNovamiraAction(form({ siteAddress: "other.example", applicationPassword: "second" })).catch(() => undefined);
    };
    await expect(disconnectNovamiraAction()).rejects.toThrow(`${SETUP}?error=disconnect-failed`);
    const { siteUrl, version } = saved()!;
    expect(siteUrl).toBe("https://other.example");
    expect([...stored.keys()].sort()).toEqual([`secrets:application-password:${version}`, "settings:connection"]);
    await expect(checkNovamiraAction()).resolves.toEqual({ ok: true });
  });

  it.each(["delete secrets:", "delete settings:"])("can disconnect again after a failure: %s", async (entry) => {
    fails = (write) => write.startsWith(entry);
    await expect(disconnectNovamiraAction()).rejects.toThrow(`${SETUP}?error=disconnect-failed`);
    fails = () => false;
    await expect(disconnectNovamiraAction()).rejects.toThrow(`${SETUP}?notice=disconnected`);
    expect(stored.size).toBe(0);
  });

  it("removes nothing more when another disconnect was faster", async () => {
    beforeSecretDelete = async () => {
      beforeSecretDelete = null;
      await disconnectNovamiraAction().catch(() => undefined);
    };
    await expect(disconnectNovamiraAction()).rejects.toThrow(`${SETUP}?notice=disconnected`);
    // A second removal could hit a connection that was saved after the first one.
    expect(writes.filter((entry) => entry === "delete settings:connection")).toHaveLength(1);
    expect(stored.size).toBe(0);
  });

  it.each([
    ["connect", () => connectNovamiraAction(form())],
    ["check", checkNovamiraAction],
    ["disconnect", disconnectNovamiraAction],
  ])("%s is refused for a person who may not manage the connector", async (_name, action) => {
    site.fetch.mockClear();
    // This person may do everything else, so a question for less would let the action pass.
    vi.mocked(requireExtensionAction)
      .mockReset()
      .mockImplementation(async (_packageId, mode) => {
        if (mode === "manage") throw new Error("forbidden");
      });
    await expect(action()).rejects.toThrow("forbidden");
    expect(vi.mocked(requireExtensionAction).mock.calls).toEqual([["@cinatra-ai/novamira-connector", "manage"]]);
    expect(site.fetch).not.toHaveBeenCalled();
    expect(writes).toEqual([]);
  });
});

describe("a save and a disconnect against one store", () => {
  const other = () => form({ siteAddress: "other.example", applicationPassword: "second" });
  /** Only the new connection and its password are stored. */
  function expectTheNewOne() {
    const { siteUrl, version } = saved()!;
    expect(siteUrl).toBe("https://other.example");
    expect(Object.fromEntries(stored)).toEqual({
      "settings:connection": { siteUrl, userName: "admin", version },
      [`secrets:application-password:${version}`]: "second",
    });
  }
  beforeEach(async () => {
    await connectNovamiraAction(form()).catch(() => undefined);
  });

  it("keeps a save that lands right before the disconnect removes the address", async () => {
    beforeSettingsDelete = async () => {
      beforeSettingsDelete = null;
      await connectNovamiraAction(other()).catch(() => undefined);
    };
    await expect(disconnectNovamiraAction()).rejects.toThrow(`${SETUP}?error=disconnect-failed`);
    expectTheNewOne();
  });

  it("keeps a save that a whole disconnect overtakes", async () => {
    beforeSettingsSet = async () => {
      beforeSettingsSet = null;
      await expect(disconnectNovamiraAction()).rejects.toThrow(`${SETUP}?notice=disconnected`);
      expect(saved()).toBeUndefined();
    };
    await expect(connectNovamiraAction(other())).rejects.toThrow(`${SETUP}?notice=connected`);
    expect(beforeSettingsSet).toBeNull();
    expectTheNewOne();
  });

  it("gives up after a few refused writes and keeps no password of its own", async () => {
    const keys = [...stored.keys()].sort();
    let refused = 0;
    beforeSettingsSet = async () => {
      // Somebody else saves again before each write.
      refused += 1;
      stored.set("settings:connection", { ...saved(), userName: `someone-${refused}` });
    };
    await expect(connectNovamiraAction(other())).resolves.toEqual({ ok: false, code: "connector-error" });
    expect(refused).toBe(3);
    expect([...stored.keys()].sort()).toEqual(keys);
  });

  it("writes and deletes the connection only with a condition", async () => {
    await connectNovamiraAction(other()).catch(() => undefined);
    await expect(disconnectNovamiraAction()).rejects.toThrow(`${SETUP}?notice=disconnected`);
    expect(unconditional).toEqual([]);
    expect(stored.size).toBe(0);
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

  it("reads and shows nothing for a person who may only read", async () => {
    await connectNovamiraAction(form()).catch(() => undefined);
    reads = [];
    vi.mocked(requireExtensionAction)
      .mockReset()
      .mockImplementation(async (_packageId, mode) => {
        // The host refuses with a redirect to its own page.
        if (mode === "manage") throw new Error("redirect:/not-authorized");
      });
    await expect(render()).rejects.toThrow("redirect:/not-authorized");
    expect(vi.mocked(requireExtensionAction).mock.calls).toEqual([["@cinatra-ai/novamira-connector", "manage"]]);
    expect(reads).toEqual([]);
  });

  it.each([
    ["delete secrets:", "connected"],
    ["delete settings:", "disconnected"],
  ])("shows what is still stored after a disconnect that failed at %s", async (entry, status) => {
    await connectNovamiraAction(form()).catch(() => undefined);
    fails = (write) => write.startsWith(entry);
    await disconnectNovamiraAction().catch(() => undefined);
    const page = await render();
    expect(page).toContain(`data-status="${status}"`);
    // The rest can be removed with another disconnect: the button on the page and the one in its dialog.
    expect(page.match(/<button type="button">(<svg.*?<\/svg>)?Disconnect<\/button>/g)).toHaveLength(2);
  });

  it("shows a text when the saved connection cannot be read", async () => {
    register({
      settings: { get: () => Promise.reject(new Error("down")) },
      secrets: store("secrets"),
      capabilities,
    } as never);
    expect(await render()).toContain("Could not load the Novamira connection.");
  });
});
