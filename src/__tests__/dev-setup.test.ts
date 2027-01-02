// The automatic connection at a development start, with Docker and the host replaced.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { isDeepStrictEqual } from "node:util";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { connectSite, disconnectSite } from "../connection";
import { runDevSetup } from "../dev-setup";
import { register } from "../register";
import { createSite, forbidden, wrongPassword } from "./fixtures/site";

const URL = "http://localhost:8090";
/** The passwords the site makes, one after the other. */
const PASSWORDS = ["abcdEFGH1234ijklMNOP5678", "QRSTuvwx9012yzABCDef3456"];
/** What a person saves for another site. */
const THEIRS = { siteUrl: "https://site.example", userName: "me", password: "theirs" };
const AGAIN = "another connection was saved meanwhile";

let site: ReturnType<typeof createSite>;
let stored: Map<string, unknown>;
/** Runs before and after each access to the host, named like `get settings:connection`. */
let before: (access: string) => unknown;
let after: (access: string) => unknown;
let commands: string[][];
/** The addresses asked whether they answer. */
let probed: string[];
/** The application passwords in WordPress. */
let onSite: string[];
/** What each part of the machine answers. */
let running: boolean;
let answers: boolean;
let address: { code: number; out: string };
let create: (password: string) => { code: number; out: string };

async function access<T>(name: string, run: () => T): Promise<T> {
  await before(name);
  const result = run();
  await after(name);
  return result;
}
const port = (name: string) => ({
  get: (key: string) => access(`get ${name}:${key}`, () => stored.get(`${name}:${key}`) ?? null),
  set: (key: string, value: unknown) => access(`set ${name}:${key}`, () => void stored.set(`${name}:${key}`, value)),
  delete: (key: string) => access(`delete ${name}:${key}`, () => void stored.delete(`${name}:${key}`)),
});
// The settings have no `set` and no `delete`: every change of the connection has a condition.
const settings = {
  get: port("settings").get,
  compareAndSet: (key: string, expected: unknown, next: unknown) =>
    access(`write settings:${key}`, () => {
      if (!isDeepStrictEqual(stored.get(`settings:${key}`) ?? null, expected)) return false;
      if (next === null) stored.delete(`settings:${key}`);
      else stored.set(`settings:${key}`, next);
      return true;
    }),
};

const start = (ports: Record<string, unknown> = { settings, secrets: port("secrets") }) =>
  runDevSetup({
    ...ports,
    helpers: {
      probeDockerContainer: (name: string) => running && name === "cinatra-novamira-1",
      dockerExecCapture: (container: string, argv: string[]) => {
        commands.push([container, ...argv]);
        if (argv[0] === "printenv") return address;
        const password = PASSWORDS[mints() - 1]!;
        onSite.push(password);
        return create(password);
      },
      isLocalhostUrl: (url: string) => /^http:\/\/localhost(:|$)/.test(url),
      probeHttpReachableWithRetry: async (url: string) => (probed.push(url), answers),
    },
  } as never);

const mints = () => commands.filter((argv) => argv.includes("create")).length;
const entries = () => Object.fromEntries(stored);
const connection = () => stored.get("settings:connection") as { version: string } | undefined;
const basic = (userName: string, password: string) => `Basic ${Buffer.from(`${userName}:${password}`).toString("base64")}`;
const login = () => site.requests.at(-1)?.headers.get("authorization");
/** The requests since `from` that went to another site than the development one. */
const elsewhere = (from: number) => site.requests.slice(from).filter(({ url }) => !url.startsWith(`${URL}/`));
/** What is stored for one connection. */
const one = (siteUrl: string, userName: string, password: string, mark: { development?: true } = { development: true }) => {
  const version = connection()?.version;
  return {
    "settings:connection": { siteUrl, userName, version, ...mark },
    [`secrets:application-password:${version}`]: password,
  };
};
const theirs = () => one(THEIRS.siteUrl, THEIRS.userName, THEIRS.password, {});
const removePassword = () => stored.delete(`secrets:application-password:${connection()?.version}`);
/** Runs `action` at the first access whose name starts with `name`, also when the action reaches one again. */
function once(name: string, action: () => unknown) {
  let done = false;
  return async (access: string) => {
    if (done || !access.startsWith(name)) return;
    done = true;
    await action();
  };
}
const refuse = (name: string) => once(name, () => Promise.reject(new Error(`the host refused ${PASSWORDS.join()}`)));

beforeEach(() => {
  site = createSite();
  const accept = site.initialize;
  // The site accepts the passwords it has made, and the one of the person.
  site.initialize = () =>
    [...onSite.map((password) => basic("admin", password)), basic(THEIRS.userName, THEIRS.password)].includes(login()!)
      ? accept()
      : wrongPassword();
  stored = new Map();
  before = after = () => undefined;
  register({ settings, secrets: port("secrets"), capabilities: { registerProvider: () => undefined } } as never);
  commands = [];
  probed = [];
  onSite = [];
  running = true;
  answers = true;
  address = { code: 0, out: `${URL}\n\n` };
  create = (password) => ({ code: 0, out: `${password}\n\nPHP Warning: something\n` });
  vi.stubGlobal("fetch", site.fetch);
});
afterEach(() => vi.unstubAllGlobals());

describe("the development setup", () => {
  it("is declared with a path the host can load, and asks for the host that has the conditional write", () => {
    const { cinatra, exports } = JSON.parse(readFileSync(join(__dirname, "../../package.json"), "utf8"));
    expect(cinatra.devSetup).toBe("./src/dev-setup");
    expect(exports[cinatra.devSetup]).toBe("./src/dev-setup.ts");
    expect(cinatra.sdkAbiRange).toBe("^2.35.0");
  });

  it("connects the site with a new application password, and the next start checks it and changes nothing", async () => {
    expect(await start()).toEqual({ status: "created", siteUrl: URL });
    expect(entries()).toEqual(one(URL, "admin", PASSWORDS[0]!));
    expect(commands).toEqual([
      ["cinatra-novamira-1", "printenv", "NOVAMIRA_DEV_URL"],
      [
        ...["cinatra-novamira-1", "wp", "--path=/var/www/html", "user", "application-password", "create", "admin"],
        `cinatra-dev-setup-${connection()?.version}`,
        "--porcelain",
      ],
    ]);
    const first = entries();
    const asked = site.requests.length;
    expect(await start()).toEqual({ status: "already-wired", siteUrl: URL });
    expect(site.requests.length).toBeGreaterThan(asked);
    expect(login()).toBe(basic("admin", PASSWORDS[0]!));
    expect(entries()).toEqual(first);
    expect(mints()).toBe(1);
    expect(probed).toEqual([URL, URL]);
  });

  it.each([
    ["the site refuses the saved password", () => (onSite = []), URL],
    ["the saved password is gone", removePassword, URL],
    ["the port of the site changed", () => (address = { code: 0, out: "http://localhost:8123\n" }), "http://localhost:8123"],
  ])("connects again when %s, and keeps nothing of the old connection", async (_case, change, siteUrl) => {
    await start();
    change();
    expect(await start()).toEqual({ status: "created", siteUrl });
    expect(entries()).toEqual(one(siteUrl, "admin", PASSWORDS[1]!));
  });

  it("makes no new password when the site fails in another way", async () => {
    await start();
    const first = entries();
    site.initialize = forbidden;
    expect(await start()).toMatchObject({ status: "error", reason: expect.stringContaining("may not use Novamira") });
    expect(mints()).toBe(1);
    expect(entries()).toEqual(first);
  });

  it.each([
    ["to another site", THEIRS.siteUrl, () => undefined, "skipped", false],
    ["to this site", URL, () => undefined, "already-wired", true],
    ["to this site, which refuses it", URL, () => (site.initialize = wrongPassword), "error", true],
    ["to this site, whose password is gone", URL, removePassword, "error", false],
  ])("never changes a connection that a person saved %s", async (_case, siteUrl, change, status, asks) => {
    await connectSite({ ...THEIRS, siteUrl });
    change();
    const first = entries();
    const asked = site.requests.length;
    expect(await start()).toMatchObject({ status });
    expect(site.requests.length > asked).toBe(asks);
    expect(probed).toEqual([URL]);
    expect(entries()).toEqual(first);
    expect(mints()).toBe(0);
  });

  it.each([
    ["the first time, before its password is stored", false, "before", "set secrets:"],
    ["the first time, right before its connection is written", false, "before", "write settings:"],
    ["the first time, right after its connection is written", false, "after", "write settings:"],
    ["while it renews its own, right before its new connection is written", true, "before", "write settings:"],
  ] as const)("keeps a connection that a person saves %s", async (_case, renewal, when, name) => {
    if (renewal) {
      await start();
      onSite = [];
    }
    const hook = once(name, () => connectSite(THEIRS));
    if (when === "before") before = hook;
    else after = hook;
    await start();
    expect(entries()).toEqual(theirs());
  });

  it("asks no other site when a person switches right after it has read the connection", async () => {
    await start();
    let asked = 0;
    after = once("get settings:connection", async () => {
      await connectSite(THEIRS);
      asked = site.requests.length;
    });
    // The password of what it read went with the switch, so it makes one and may not write.
    expect(await start()).toEqual({ status: "skipped", reason: AGAIN });
    expect(site.requests.length).toBeGreaterThan(asked);
    expect(elsewhere(asked)).toEqual([]);
    expect(probed).toEqual([URL, URL]);
    expect(entries()).toEqual(theirs());
  });

  it("does not bring back a connection that a person disconnects while it renews it", async () => {
    await start();
    onSite = [];
    before = once("write settings:", () => disconnectSite());
    expect(await start()).toEqual({ status: "skipped", reason: AGAIN });
    expect(entries()).toEqual({});
  });

  it("is connected when the host reports an error after it wrote the connection", async () => {
    after = refuse("write settings:");
    expect(await start()).toEqual({ status: "created", siteUrl: URL });
    expect(entries()).toEqual(one(URL, "admin", PASSWORDS[0]!));
  });

  it.each([
    ["the site does not accept the new login", () => (site.initialize = forbidden), "may not use Novamira"],
    ["the password cannot be stored", () => (before = refuse("set secrets:")), "could not be read or changed"],
    ["the connection cannot be stored", () => (before = refuse("write settings:")), "could not be read or changed"],
    ["the command prints no password", () => (create = () => ({ code: 0, out: "Error: something else\n" })), "no application password"],
    ["the command fails", () => (create = (password) => ({ code: 1, out: password })), "no application password"],
  ])("saves nothing and names no password when %s", async (_case, fail, reason) => {
    fail();
    const status = await start();
    expect(status).toMatchObject({ status: "error", reason: expect.stringContaining(reason) });
    expect(JSON.stringify(status)).not.toContain(PASSWORDS[0]);
    expect(entries()).toEqual({});
  });

  it.each([
    ["no owner of the installation", "skipped", [], () => start({})],
    ["no port for secrets", "skipped", [], () => start({ settings })],
    ["no port for settings", "skipped", [], () => start({ secrets: port("secrets") })],
    ["no running site", "skipped", [], () => ((running = false), start())],
    ["a site that does not answer", "skipped", [URL], () => ((answers = false), start())],
    ["a site address on another machine", "error", [], () => ((address.out = "https://a-word-of-the-site.example"), start())],
    ["a site without an address", "error", [], () => ((address = { code: 1, out: "a-word-of-the-site" }), start())],
  ])("asks the site for nothing with %s", async (_case, status, looks, run) => {
    const result = await run();
    expect(result).toMatchObject({ status });
    expect(JSON.stringify(result)).not.toContain("a-word-of-the-site");
    // Only an address on this machine is asked, and only whether it answers.
    expect(probed).toEqual(looks);
    expect(mints()).toBe(0);
    expect(site.fetch).not.toHaveBeenCalled();
    expect(entries()).toEqual({});
  });
});
