// The automatic connection at a development start, with Docker and the host replaced.

import { readFileSync } from "node:fs";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { runDevSetup } from "../dev-setup";
import { createSite, forbidden, wrongPassword } from "./fixtures/site";

const MINTED = "abcdEFGH1234ijklMNOP5678";
const URL = "http://localhost:8090";

let site: ReturnType<typeof createSite>;
let stored: Map<string, unknown>;
let log: string[];
let commands: string[][];
/** What each part of the machine answers. */
let running: boolean;
let answers: boolean;
let address: { code: number; out: string };
let minted: { code: number; out: string };
/** Runs once before the settings are read the second time. */
let beforeSecondRead: (() => void) | null;

const store = (port: string) => {
  let reads = 0;
  return {
    get: async (key: string) => {
      if (port === "settings" && ++reads === 2) beforeSecondRead?.();
      return stored.get(`${port}:${key}`) ?? null;
    },
    set: async (key: string, value: unknown) => void stored.set(`${port}:${key}`, value),
    delete: async (key: string) => void stored.delete(`${port}:${key}`),
  };
};

const start = (ports: Record<string, unknown> = { settings: store("settings"), secrets: store("secrets") }) =>
  runDevSetup({
    ...ports,
    log: (message: string) => log.push(message),
    helpers: {
      probeDockerContainer: (name: string) => running && name === "cinatra-novamira-1",
      dockerExecCapture: (container: string, argv: string[]) => {
        commands.push([container, ...argv]);
        return argv[0] === "printenv" ? address : minted;
      },
      isLocalhostUrl: (url: string) => /^http:\/\/localhost(:|$)/.test(url),
      probeHttpReachableWithRetry: async () => answers,
    },
  } as never);

const mints = () => commands.filter((argv) => argv.includes("create")).length;
const connection = () => stored.get("settings:connection") as { siteUrl: string; userName: string; version: string } | undefined;
const login = () => site.requests.at(-1)?.headers.get("authorization");

beforeEach(() => {
  site = createSite();
  stored = new Map();
  log = [];
  commands = [];
  running = true;
  answers = true;
  address = { code: 0, out: `${URL}\n\n` };
  // The host joins the two outputs of the command.
  minted = { code: 0, out: `${MINTED}\n\nPHP Warning: something\n` };
  beforeSecondRead = null;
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
      "settings:connection": { siteUrl: URL, userName: "admin", version },
      [`secrets:application-password:${version}`]: MINTED,
    });
    expect(login()).toBe(`Basic ${Buffer.from(`admin:${MINTED}`).toString("base64")}`);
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
    const accept = site.initialize;
    site.initialize = () => {
      site.initialize = accept;
      return wrongPassword();
    };
    expect(await start()).toEqual({ status: "created", siteUrl: URL });
    expect(connection()!.version).not.toBe(old);
    expect([...stored.keys()]).not.toContain(`secrets:application-password:${old}`);
  });

  it("connects again when the password of the saved connection is gone", async () => {
    await start();
    stored.delete(`secrets:application-password:${connection()!.version}`);
    expect(await start()).toEqual({ status: "created", siteUrl: URL });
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
    stored.set("settings:connection", { siteUrl: "https://site.example", userName: "me", version: "1" });
    expect(await start()).toEqual({ status: "skipped", reason: "another site is connected" });
    expect(mints()).toBe(0);
    expect(site.fetch).not.toHaveBeenCalled();
  });

  it("leaves a connection that a person saved while it ran", async () => {
    const theirs = { siteUrl: "https://site.example", userName: "me", version: "1" };
    beforeSecondRead = () => {
      beforeSecondRead = null;
      stored.set("settings:connection", theirs);
      stored.set("secrets:application-password:1", "theirs");
    };
    expect(await start()).toMatchObject({ status: "error" });
    expect(Object.fromEntries(stored)).toEqual({
      "settings:connection": theirs,
      "secrets:application-password:1": "theirs",
    });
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

  it.each([
    ["the command fails", { code: 1, out: `${MINTED}\n` }],
    ["the command prints no password", { code: 0, out: "Error: something else\n" }],
  ])("saves nothing when %s", async (_case, output) => {
    minted = output;
    expect(await start()).toEqual({ status: "error", reason: "the site gave no application password" });
    expect(stored.size).toBe(0);
  });

  it("never names the password, and answers a failure of the host with a fixed text", async () => {
    const secrets = { ...store("secrets"), set: () => Promise.reject(new Error(`cannot store ${MINTED}`)) };
    const statuses = [await start(), await start({ settings: store("settings"), secrets })];
    stored.clear();
    statuses.push(await start({ settings: store("settings"), secrets }));
    expect(statuses.at(-1)).toEqual({ status: "error", reason: "the connection could not be saved" });
    expect(JSON.stringify([statuses, log])).not.toContain(MINTED);
  });
});
