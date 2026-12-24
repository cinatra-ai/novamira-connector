import type { ExtensionHostContext } from "@cinatra-ai/sdk-extensions";
import { setNovamiraDeps } from "./deps";
import { novamiraTools } from "./tools";

export function register(ctx: ExtensionHostContext): void {
  setNovamiraDeps({ settings: ctx.settings, secrets: ctx.secrets });
  for (const tool of novamiraTools) ctx.mcp.registerTool(tool);
}
