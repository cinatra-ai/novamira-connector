import type { HostSecretsPort, HostSettingsPort } from "@cinatra-ai/sdk-extensions";

/** The host ports the server actions and the tools use. */
export type NovamiraDeps = { settings: HostSettingsPort; secrets: HostSecretsPort };

// A server action cannot close over the `ctx` of `register(ctx)`, and the host
// can compile the action and the server entry into separate bundles. The slot is
// kept on `globalThis` so that both see the same one.
const DEPS_KEY = Symbol.for("@cinatra-ai/novamira-connector:host-deps/v1");
const holder = globalThis as unknown as Record<symbol, NovamiraDeps | undefined>;

export function setNovamiraDeps(deps: NovamiraDeps): void {
  holder[DEPS_KEY] = deps;
}

export function getNovamiraDeps(): NovamiraDeps {
  const deps = holder[DEPS_KEY];
  if (!deps) throw new Error("@cinatra-ai/novamira-connector: register(ctx) has not run.");
  return deps;
}
