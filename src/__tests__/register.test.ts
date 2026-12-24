import type { ExtensionHostContext } from "@cinatra-ai/sdk-extensions";
import { expect, it } from "vitest";
import manifest from "../../package.json";
import { register } from "../index";

it("asks the host for nothing and uses nothing of it", () => {
  const used: PropertyKey[] = [];
  const ctx = new Proxy({}, { get: (_target, key) => void used.push(key) }) as ExtensionHostContext;
  register(ctx);
  expect(used).toEqual([]);
  expect(manifest.cinatra.requestedHostPorts).toEqual([]);
  expect(manifest.cinatra.mcpPrimitivePrefixes).toEqual([]);
});
