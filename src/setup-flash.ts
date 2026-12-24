import type { SearchParamToastConfig } from "@cinatra-ai/sdk-ui/search-param-toast";

// The outcome of an action arrives as a code in the address. Only the codes
// below show a message, and the message is always the fixed text here.
export const SETUP_TOASTS: SearchParamToastConfig[] = [
  { param: "notice", value: "connected", message: "Novamira connected.", variant: "success" },
  { param: "notice", value: "disconnected", message: "Novamira disconnected.", variant: "success" },
  { param: "error", value: "disconnect-failed", message: "Could not disconnect Novamira. Try again.", variant: "error" },
];
