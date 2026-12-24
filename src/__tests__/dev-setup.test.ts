// The development hook, with a site and a host made of fixtures.

import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { LOCAL_SITE, runDevSetup } from "../dev-setup";
import { FAILURE_TEXTS } from "../failures";
import { register } from "../register";
import { createSite, forbidden, wrongPassword } from "./fixtures/site";

const NEW_PASSWORD = "abcdEFGH1234ijklMNOP5678";

let site: ReturnType<typeof createSite>;
let stored: Map<string, unknown>;
let running: boolean;
let address: string;
/** What WordPress answers to the command that makes a password. */
let made: { code: number; out: string };
let commands: string[][];

const store = (port: string) => ({
  get: async (key: string) => stored.get(`${port}:${key}`) ?? null,
  set: async (key: string, value: unknown) => void stored.set(`${port}:${key}`, value),
  delete: async (key: string) => void stored.delete(`${port}:${key}`),
});

const run = () =>
  runDevSetup({
    helpers: {
      probeDockerContainer: (name: string) => running && name === "cinatra-novamira-1",
      dockerExecCapture: (_container: string, argv: string[]) => {
        commands.push(argv);
        return argv[0] === "printenv" ? { code: 0, out: `${address}\n\n` } : made;
      },
    },
  } as never);

const passwordsMade = () => commands.filter((argv) => argv.includes("application-password")).length;
const save = (siteUrl: string, password?: string) => {
  stored.set("settings:connection", { siteUrl, userName: "admin", version: "v1" });
  if (password) stored.set("secrets:application-password:v1", password);
};
const connection = () => stored.get("settings:connection") as { siteUrl: string; userName: string; version: string };

beforeEach(() => {
  site = createSite();
  stored = new Map();
  running = true;
  address = LOCAL_SITE.siteUrl;
  made = { code: 0, out: `${NEW_PASSWORD}\n\nPHP Notice: something` };
  commands = [];
  vi.stubGlobal("fetch", site.fetch);
  register({ settings: store("settings"), secrets: store("secrets") } as never);
});
afterEach(() => {
  vi.unstubAllGlobals();
});

it("connects a new Cinatra to the site, and leaves the connection alone at the next start", async () => {
  expect(await run()).toEqual({ status: "created", siteUrl: "http://localhost:8090" });
  expect(connection()).toMatchObject({ siteUrl: "http://localhost:8090", userName: "admin" });
  expect(stored.get(`secrets:application-password:${connection().version}`)).toBe(NEW_PASSWORD);

  const before = new Map(stored);
  expect(await run()).toEqual({ status: "already-wired", siteUrl: "http://localhost:8090" });
  expect(stored).toEqual(before);
  expect(passwordsMade()).toBe(1);
});

it("replaces a password the site refuses", async () => {
  save(LOCAL_SITE.siteUrl, "old");
  const accept = site.initialize;
  site.initialize = () => {
    site.initialize = accept;
    return wrongPassword();
  };
  expect(await run()).toMatchObject({ status: "created" });
  expect([...stored.values()]).toContain(NEW_PASSWORD);
  expect([...stored.values()]).not.toContain("old");
});

it("replaces a password that is gone", async () => {
  save(LOCAL_SITE.siteUrl);
  expect(await run()).toMatchObject({ status: "created" });
});

const untouched: Array<[string, () => void]> = [
  ["the site does not run", () => void (running = false)],
  ["the site is published on another port", () => void (address = "http://localhost:8091")],
  ["another site is connected", () => save("https://site.example", "theirs")],
  [
    "the host gives no access to the connection",
    () => {
      const refuse = () => Promise.reject(new Error("no organization"));
      register({ settings: { get: refuse }, secrets: store("secrets") } as never);
    },
  ],
  [
    "the site has another trouble than the password",
    () => {
      save(LOCAL_SITE.siteUrl, "kept");
      site.initialize = forbidden;
    },
  ],
];

it.each(untouched)("changes nothing when %s", async (_case, prepare) => {
  prepare();
  const before = new Map(stored);
  expect(await run()).toMatchObject({ status: "skipped" });
  expect(stored).toEqual(before);
  expect(passwordsMade()).toBe(0);
});

it("saves nothing without a password the site accepts, and never repeats it", async () => {
  made = { code: 1, out: `Error ${NEW_PASSWORD}` };
  expect(await run()).toEqual({ status: "error", reason: "WordPress made no application password" });
  made = { code: 0, out: NEW_PASSWORD };
  site.initialize = wrongPassword;
  expect(await run()).toEqual({ status: "error", reason: FAILURE_TEXTS["wrong-password"] });
  expect(stored.size).toBe(0);
});
