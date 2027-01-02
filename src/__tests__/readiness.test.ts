// What the connector tells the host about its connection, for the card on the Connectors page.

import { beforeEach, describe, expect, it } from "vitest";
import { register } from "../register";

const SITE = { siteUrl: "https://site.example", userName: "admin", version: "v1" };

let stored: Map<string, unknown>;
let registered: [string, { packageName: string; impl: { read(ctx: { userId: string | null }): Promise<unknown> } }][];
let down: boolean;

const port = (name: string) => ({
  get: async (key: string) => {
    if (down) throw new Error("the host could not read");
    return stored.get(`${name}:${key}`) ?? null;
  },
});
const read = () => registered[0]![1].impl.read({ userId: "person" });

beforeEach(() => {
  stored = new Map();
  registered = [];
  down = false;
  register({
    settings: port("settings"),
    secrets: port("secrets"),
    capabilities: { registerProvider: (...entry: (typeof registered)[number]) => registered.push(entry) },
  } as never);
});

describe("the readiness of the connector", () => {
  it("is registered under the package, with the host port that allows it", async () => {
    const { cinatra } = (await import("../../package.json", { with: { type: "json" } })).default;
    expect(cinatra.requestedHostPorts).toContain("capabilities");
    expect(registered.map(([id, { packageName }]) => [id, packageName])).toEqual([
      ["connector-readiness", "@cinatra-ai/novamira-connector"],
    ]);
  });

  it("says connected while an address and its password are saved", async () => {
    stored.set("settings:connection", SITE).set("secrets:application-password:v1", "made-up");
    expect(await read()).toEqual({ connected: true });
  });

  it("says not connected without a saved connection, and without its password", async () => {
    expect(await read()).toEqual({ connected: false });
    stored.set("settings:connection", SITE).set("secrets:application-password:v0", "made-up");
    expect(await read()).toEqual({ connected: false });
  });

  it("fails when the saved connection cannot be read, which the host shows as not connected", async () => {
    down = true;
    await expect(read()).rejects.toThrow("the host could not read");
  });
});
