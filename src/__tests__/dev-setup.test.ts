// The automatic connection at a development start, with Docker and the host replaced.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runDevSetup } from "../dev-setup";
import { createSite, forbidden, wrongPassword } from "./fixtures/site";

const URL = "http://localhost:8090";
/** The passwords the site makes, one after the other. */
const PASSWORDS = ["abcdEFGH1234ijklMNOP5678", "QRSTuvwx9012yzABCDef3456", "ghijKLMN7890opqrSTUV1234"];

let site: ReturnType<typeof createSite>;
let stored: Map<string, unknown>;
let log: string[];
let commands: string[][];
/** The application passwords in WordPress. */
let onSite: Array<{ uuid: string; name: string; password: string }>;
/** What each part of the machine answers. */
let running: boolean;
let answers: boolean;
let address: { code: number; out: string };
let create: (password: string) => { code: number; out: string };
let removal: { code: number; out: string };
/** Runs before and after each access to the host, and at the look whether the site answers. */
let before: (access: string) => void;
let after: (access: string) => void;

async function access<T>(name: string, run: () => T): Promise<T> {
  before(name);
  const result = run();
  after(name);
  return result;
}

const store = (port: string) => ({
  get: (key: string) => access(`get ${port}:${key}`, () => stored.get(`${port}:${key}`) ?? null),
  set: (key: string, value: unknown) => access(`set ${port}:${key}`, () => void stored.set(`${port}:${key}`, value)),
  delete: (key: string) => access(`delete ${port}:${key}`, () => void stored.delete(`${port}:${key}`)),
});

/** WordPress: `wp user application-password <create|list|delete> admin ...`. The host joins the two outputs. */
function wordpress(argv: string[]): { code: number; out: string } {
  const [verb, , subject] = argv.slice(argv.indexOf("application-password") + 1);
  if (verb === "create") {
    const password = PASSWORDS[mints() - 1]!;
    onSite.push({ uuid: crypto.randomUUID(), name: subject!, password });
    return create(password);
  }
  if (verb === "list") return { code: 0, out: ["PHP Warning: something", "uuid,name", ...onSite.map(({ uuid, name }) => `${uuid},${name}`), ""].join("\n") };
  if (removal.code === 0) onSite = onSite.filter(({ uuid }) => uuid !== subject);
  return removal;
}

const start = (ports: Record<string, unknown> = { settings: store("settings"), secrets: store("secrets") }) =>
  runDevSetup({
    ...ports,
    log: (message: string) => log.push(message),
    helpers: {
      probeDockerContainer: (name: string) => running && name === "cinatra-novamira-1",
      dockerExecCapture: (container: string, argv: string[]) => {
        commands.push([container, ...argv]);
        return argv[0] === "printenv" ? address : wordpress(argv);
      },
      isLocalhostUrl: (url: string) => /^http:\/\/localhost(:|$)/.test(url),
      probeHttpReachableWithRetry: () => access("probe", () => answers),
    },
  } as never);

const mints = () => commands.filter((argv) => argv.includes("create")).length;
const connection = () =>
  stored.get("settings:development-connection") as { siteUrl: string; userName: string; version: string } | undefined;
const basic = (password: string) => `Basic ${Buffer.from(`admin:${password}`).toString("base64")}`;
const login = () => site.requests.at(-1)?.headers.get("authorization");
const passwords = () => onSite.map(({ password }) => password);

const THEIRS = { siteUrl: "https://site.example", userName: "me", version: "1" };
const theirEntries = { "settings:connection": THEIRS, "secrets:application-password:1": "theirs" };
const refuse = (name: string) => (entry: string) => {
  if (entry.startsWith(name)) throw new Error("the host refused");
};
/** A person saves another connection. */
const personSaves = () => Object.entries(theirEntries).forEach(([key, value]) => stored.set(key, value));

beforeEach(() => {
  site = createSite();
  const accept = site.initialize;
  site.initialize = () => (passwords().some((password) => login() === basic(password)) ? accept() : wrongPassword());
  stored = new Map();
  log = [];
  commands = [];
  onSite = [];
  running = true;
  answers = true;
  address = { code: 0, out: `${URL}\n\n` };
  create = (password) => ({ code: 0, out: `${password}\n\nPHP Warning: something\n` });
  removal = { code: 0, out: "Success: Deleted 1 of 1 application password.\n" };
  before = after = () => undefined;
  vi.stubGlobal("fetch", site.fetch);
});
afterEach(() => vi.unstubAllGlobals());

describe("the development setup", () => {
  it("is declared with a path the host can load, and asks for the host that gives it its ports", () => {
    const { cinatra, exports } = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8"));
    expect(exports[cinatra.devSetup]).toBe("./src/dev-setup.ts");
    expect(cinatra.requestedHostPorts).toEqual(expect.arrayContaining(["settings", "secrets"]));
    expect(cinatra.sdkAbiRange).toBe("^2.25.0");
  });

  it("connects the site with a new application password", async () => {
    expect(await start()).toEqual({ status: "created", siteUrl: URL });
    const { version } = connection()!;
    expect(Object.fromEntries(stored)).toEqual({
      "settings:development-connection": { siteUrl: URL, userName: "admin", version },
      [`secrets:application-password:${version}`]: PASSWORDS[0],
    });
    expect(login()).toBe(basic(PASSWORDS[0]!));
    expect(onSite).toMatchObject([{ name: `cinatra-dev-setup-${version}`, password: PASSWORDS[0] }]);
  });

  it("changes nothing at the next start", async () => {
    await start();
    const before = Object.fromEntries(stored);
    expect(await start()).toEqual({ status: "already-wired", siteUrl: URL });
    expect(Object.fromEntries(stored)).toEqual(before);
    expect(mints()).toBe(1);
  });

  it("follows the port of the site", async () => {
    address = { code: 0, out: "http://localhost:8123\n" };
    expect(await start()).toEqual({ status: "created", siteUrl: "http://localhost:8123" });
  });

  it("connects again when the site was made new and refuses the old password", async () => {
    await start();
    const old = connection()!.version;
    onSite = [];
    expect(await start()).toEqual({ status: "created", siteUrl: URL });
    const { version } = connection()!;
    expect(version).not.toBe(old);
    expect(mints()).toBe(2);
    expect(login()).toBe(basic(PASSWORDS[1]!));
    expect(Object.fromEntries(stored)).toEqual({
      "settings:development-connection": { siteUrl: URL, userName: "admin", version },
      [`secrets:application-password:${version}`]: PASSWORDS[1],
    });
    expect(await start()).toEqual({ status: "already-wired", siteUrl: URL });
  });

  it("connects again when the password of the saved connection is gone, and removes the old one in WordPress", async () => {
    await start();
    stored.delete(`secrets:application-password:${connection()!.version}`);
    expect(await start()).toEqual({ status: "created", siteUrl: URL });
    expect(passwords()).toEqual([PASSWORDS[1]]);
  });

  it("connects its own site again at another port", async () => {
    await start();
    address = { code: 0, out: "http://localhost:8123\n" };
    expect(await start()).toEqual({ status: "created", siteUrl: "http://localhost:8123" });
    expect(connection()!.siteUrl).toBe("http://localhost:8123");
    expect(passwords()).toEqual([PASSWORDS[1]]);
  });

  it("makes no new password when the site fails in another way", async () => {
    await start();
    const before = Object.fromEntries(stored);
    site.initialize = forbidden;
    expect(await start()).toMatchObject({ status: "error", reason: expect.stringContaining("may not use Novamira") });
    expect(mints()).toBe(1);
    expect(Object.fromEntries(stored)).toEqual(before);
  });

  it("leaves another connected site alone", async () => {
    stored.set("settings:connection", THEIRS);
    expect(await start()).toEqual({ status: "skipped", reason: "another site is connected" });
    expect(mints()).toBe(0);
    expect(site.fetch).not.toHaveBeenCalled();
  });

  it.each([
    ["while it looks whether the site answers", "before", "probe"],
    ["before its password is stored", "before", "set secrets:"],
    ["right before its own connection is stored", "before", "set settings:"],
    ["right after its own connection is stored", "after", "set settings:"],
  ])("leaves a connection that a person saves %s, and no password in WordPress", async (_case, when, name) => {
    const save = (entry: string) => void (entry.startsWith(name) && personSaves());
    if (when === "before") before = save;
    else after = save;
    expect(await start()).toMatchObject({ status: "skipped" });
    expect(Object.fromEntries(stored)).toEqual(theirEntries);
    expect(onSite).toEqual([]);
    expect(site.requests.filter(({ url }) => !url.startsWith(URL))).toEqual([]);
  });

  it("never asks another site, and does not report this one, when a person switches during the check", async () => {
    await start();
    const asked = site.requests.length;
    const accept = site.initialize;
    site.initialize = () => (personSaves(), accept());
    expect(await start()).toEqual({ status: "skipped", reason: "another connection was saved meanwhile" });
    expect(site.requests.length).toBeGreaterThan(asked);
    expect(site.requests.filter(({ url }) => !url.startsWith(URL))).toEqual([]);
    expect(stored.get("settings:connection")).toEqual(THEIRS);
  });

  it("asks its own site with its own login when a person switches right before the check", async () => {
    await start();
    const asked = site.requests.length;
    after = (entry) => void (entry === "get settings:development-connection" && personSaves());
    expect(await start()).toEqual({ status: "skipped", reason: "another connection was saved meanwhile" });
    expect(site.requests.length).toBeGreaterThan(asked);
    expect(site.requests.filter(({ url }) => !url.startsWith(URL))).toEqual([]);
    expect(login()).toBe(basic(PASSWORDS[0]!));
  });

  it("leaves the connection of a person to this site alone, also when the site refuses it", async () => {
    personSaves();
    stored.set("settings:connection", { ...THEIRS, siteUrl: URL });
    const entries = Object.fromEntries(stored);
    expect(await start()).toMatchObject({ status: "error", reason: expect.stringContaining("refused the user name") });
    expect(mints()).toBe(0);
    expect(Object.fromEntries(stored)).toEqual(entries);
  });

  it.each([
    ["the site does not accept the new login", () => (site.initialize = forbidden)],
    ["the password cannot be stored", () => (before = refuse("set secrets:"))],
    ["the connection cannot be stored", () => (before = refuse("set settings:"))],
    ["the command prints no password it can read", () => (create = () => ({ code: 0, out: "Error: something else\n" }))],
    ["the command fails after it made the password", () => (create = (password) => ({ code: 1, out: password }))],
  ])("removes the new password in WordPress when %s, and no other one", async (_case, fail) => {
    const others = [
      { uuid: crypto.randomUUID(), name: "cinatra-dev-setup-other", password: "other" },
      { uuid: crypto.randomUUID(), name: "cinatra", password: "mine" },
    ];
    onSite = [...others];
    fail();
    for (let n = 1; n <= 2; n += 1) {
      expect(await start()).toMatchObject({ status: "error" });
      expect(mints()).toBe(n);
      expect(onSite).toEqual(others);
    }
    expect(stored.size).toBe(0);
  });

  it("says in the log when a password it does not use is left in WordPress", async () => {
    removal = { code: 1, out: "Error: a word of the site" };
    site.initialize = forbidden;
    expect(await start()).toMatchObject({ status: "error", reason: expect.stringContaining("may not use Novamira") });
    expect(log).toEqual([expect.stringMatching(/application password .* is left in WordPress/)]);
    expect(log[0]).not.toContain("a word of the site");
  });

  it.each([
    ["no owner of the installation", "skipped", () => start({})],
    ["only one of the two ports", "skipped", () => start({ settings: store("settings") })],
    ["no running site", "skipped", () => ((running = false), start())],
    ["a site that does not answer", "skipped", () => ((answers = false), start())],
    ["a site address on another machine", "error", () => ((address.out = "https://site.example"), start())],
    ["a site without an address", "error", () => ((address.code = 1), start())],
  ])("asks the site for nothing with %s", async (_case, status, run) => {
    expect(await run()).toMatchObject({ status });
    expect(mints()).toBe(0);
    expect(site.fetch).not.toHaveBeenCalled();
    expect(stored.size).toBe(0);
  });

  it("never names the password, and answers a failure of the host with a fixed text", async () => {
    const statuses = [await start()];
    before = (name) => {
      if (name.startsWith("set secrets:")) throw new Error(`cannot store ${PASSWORDS.join()}`);
    };
    onSite = [];
    statuses.push(await start());
    expect(statuses.at(-1)).toEqual({ status: "error", reason: "the connection could not be saved" });
    for (const password of PASSWORDS) expect(JSON.stringify([statuses, log])).not.toContain(password);
  });

  it("names no word of the site when the site does not answer", async () => {
    answers = false;
    expect(await start()).toEqual({ status: "skipped", reason: "the site does not answer yet" });
  });
});
