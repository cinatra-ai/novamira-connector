import type { ConnectorReadinessProvider, ExtensionHostContext } from "@cinatra-ai/sdk-extensions";
import { hasPassword, PACKAGE_NAME, readSavedSite } from "./connection";
import { setNovamiraDeps } from "./deps";

// What the card on the Connectors page says. Connected while an address and its password are saved, as the setup
// page says it; the site is not asked. When they cannot be read, the error goes to the host.
const readiness: ConnectorReadinessProvider = {
  async read() {
    const site = await readSavedSite();
    return { connected: site !== null && (await hasPassword(site)) };
  },
};

/** Hands the host ports to the server actions of the setup page, and registers the state of the connection. */
export function register(ctx: ExtensionHostContext): void {
  setNovamiraDeps({ settings: ctx.settings, secrets: ctx.secrets });
  ctx.capabilities.registerProvider("connector-readiness", { packageName: PACKAGE_NAME, impl: readiness });
}
