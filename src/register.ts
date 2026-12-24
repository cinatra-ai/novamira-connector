import type { ExtensionHostContext } from "@cinatra-ai/sdk-extensions";
import { setNovamiraDeps } from "./deps";

/** Hands the host ports to the server actions of the setup page. */
export function register(ctx: ExtensionHostContext): void {
  setNovamiraDeps({ settings: ctx.settings, secrets: ctx.secrets });
}
