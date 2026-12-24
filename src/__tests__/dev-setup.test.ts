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
/** The application passwords WordPress has, by their id. */
let inWordPress: Map<string, string>;
let removalWorks: boolean;
/** Runs while the hook waits for WordPress to make the password. */
let meanwhile: () => void;
let commands: string[][];

const store = (port: string) => ({
  get: async (key: string) => stored.get(`${port}:${key}`) ?? null,
  set: async (key: string, value: unknown) => void stored.set(`${port}:${key}`, value),
  delete: async (key: string) => void stored.delete(`${port}:${key}`),
});

function wp([command, user, ...rest]: string[]): { code: number; out: string } {
  expect(user).toBe("admin");
  if (command === "create") {
    inWordPress.set(`00000000-0000-4000-8000-${String(inWordPress.size).padStart(12, "0")}`, rest[0]);
    meanwhile();
    return made;
  }
  if (command === "list") {
    const ids = [...inWordPress].filter(([, name]) => rest.includes(`--name=${name}`)).map(([id]) => id);
    return { code: 0, out: `${ids.join("\n")}\n\nPHP Notice: something` };
  }
  return { code: command === "delete" && removalWorks && inWordPress.delete(rest[0]) ? 0 : 1, out: "" };
}

const run = () =>
  runDevSetup({
    helpers: {
      probeDockerContainer: (name: string) => running && name === "cinatra-novamira-1",
      dockerExecCapture: (_container: string, argv: string[]) => {
        commands.push(argv);
        return argv[0] === "printenv" ? { code: 0, out: `${address}\n\n` } : wp(argv.slice(argv.indexOf("application-password") + 1));
      },
    },
  } as never);

const passwordsMade = () => commands.filter((argv) => argv.includes("create")).length;
const save = (siteUrl: string, password?: string, userName = "admin") => {
  stored.set("settings:connection", { siteUrl, userName, version: "v1" });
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
  inWordPress = new Map([["11111111-1111-4111-8111-111111111111", "of a person"]]);
  removalWorks = true;
  meanwhile = () => undefined;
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
  [
    "the password of another WordPress user is refused",
    () => {
      save(LOCAL_SITE.siteUrl, "of the editor", "editor");
      site.initialize = wrongPassword;
    },
  ],
  ["the password of another WordPress user is gone", () => save(LOCAL_SITE.siteUrl, undefined, "editor")],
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
  expect(await run()).toEqual({ status: "error", reason: "WordPress gave no application password." });
  made = { code: 0, out: NEW_PASSWORD };
  site.initialize = wrongPassword;
  expect(await run()).toEqual({ status: "error", reason: FAILURE_TEXTS["wrong-password"] });
  expect(stored.size).toBe(0);
  expect([...inWordPress.values()]).toEqual(["of a person"]);
});

it("leaves no password in WordPress when the host cannot save the connection", async () => {
  const refuse = () => Promise.reject(new Error("no storage"));
  register({ settings: { ...store("settings"), set: refuse }, secrets: store("secrets") } as never);
  expect(await run()).toEqual({ status: "error", reason: FAILURE_TEXTS["connector-error"] });
  expect(passwordsMade()).toBe(1);
  expect([...inWordPress.values()]).toEqual(["of a person"]);
  expect(stored.size).toBe(0);
});

it("names the password when it cannot be removed", async () => {
  site.initialize = wrongPassword;
  removalWorks = false;
  const status = await run();
  const left = [...inWordPress.values()].at(-1);
  expect(status).toMatchObject({ status: "error", reason: expect.stringContaining(`"${left}"`) });
  expect(JSON.stringify(status)).not.toContain(NEW_PASSWORD);
});

const changes: Array<[string, () => void, () => void]> = [
  ["a first connection", () => undefined, () => save("https://site.example", "theirs")],
  [
    "another connection in place of the one that failed",
    () => save(LOCAL_SITE.siteUrl),
    () => {
      stored.set("settings:connection", { siteUrl: "https://site.example", userName: "admin", version: "v2" });
      stored.set("secrets:application-password:v2", "theirs");
    },
  ],
  ["a disconnect", () => save(LOCAL_SITE.siteUrl), () => stored.clear()],
];

it.each(changes)("keeps what a person does meanwhile: %s", async (_case, before, change) => {
  before();
  let after = new Map();
  meanwhile = () => {
    change();
    after = new Map(stored);
  };
  expect(await run()).toMatchObject({ status: "skipped" });
  expect(passwordsMade()).toBe(1);
  expect(stored).toEqual(after);
  expect([...inWordPress.values()]).toEqual(["of a person"]);
});
