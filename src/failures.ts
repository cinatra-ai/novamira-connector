// Every way a call to the site can fail, with the one text a person or a caller
// reads for it. The setup page and the tools use the same texts, so this module
// imports nothing and is safe to load in the browser.

export const FAILURE_TEXTS = {
  "not-connected":
    "No Novamira site is connected. Open the setup page of the Novamira connector and connect a site.",
  "connection-changed":
    "The saved connection was changed while this call started, or its password is missing. Nothing was sent. Try again; if this stays, connect the site again.",
  "invalid-address":
    "The site address is not usable. Enter the address of the WordPress site, for example https://example.com. An address without https is accepted only for a site on the machine that Cinatra runs on, such as http://localhost.",
  "invalid-credentials":
    "Enter the WordPress user name and an application password. A user name cannot contain a colon.",
  "wrong-password":
    "The site refused the user name or the application password. Check both, and check that the web server of the site passes the Authorization header on to WordPress.",
  "not-allowed":
    "The site accepted the login, but this user may not use Novamira. Use an administrator who may manage Novamira.",
  "not-novamira":
    "No Novamira was found at this address. Check the address, and check that the Novamira plugin is installed and active and that the permalinks of the site are not set to Plain.",
  "abilities-off":
    "Novamira is installed on this site, but its abilities are switched off. Switch them on in the Novamira settings in WordPress.",
  timeout: "The site did not answer in time. Try again, or check that the site is up.",
  unreachable: "The site could not be reached. Check the address and that the site is up.",
  redirected:
    "The site sent the request on to another address. Enter the address the site itself uses, with or without www and with the right http or https.",
  "not-json":
    "The site answered with something other than JSON. A maintenance page, a security plugin or a proxy in front of the site can cause this.",
  "unknown-tools":
    "The site did not offer the three Novamira tools for listing, describing and running abilities in a form this connector knows. No ability was run.",
  "no-abilities":
    "The site answered, but it offers no ability to this user. Check in the Novamira settings which abilities are switched on.",
  "site-error": "The site reported an error.",
  "unknown-ability": "The site did not describe this ability. It may not exist, or this user may not see it.",
  "ability-failed": "The site ran into an error with this ability.",
  "not-marked-read-only":
    "The site does not mark this ability as read-only and not destructive, so novamira_ability_read did not run it. An ability that can change the site needs the tool novamira_ability_write, which this version of the connector does not have yet.",
  "connector-error": "The connector could not complete the request. Try again.",
} as const;

export type FailureCode = keyof typeof FAILURE_TEXTS;

const DETAIL_LIMIT = 600;

export class NovamiraError extends Error {
  readonly code: FailureCode;

  /** `detail` is text from the site; the caller has removed the credentials. */
  constructor(code: FailureCode, detail?: string) {
    const extra = detail?.replace(/\s+/g, " ").trim().slice(0, DETAIL_LIMIT);
    super(extra ? `${FAILURE_TEXTS[code]} (${extra})` : FAILURE_TEXTS[code]);
    this.name = "NovamiraError";
    this.code = code;
  }
}

export function failureCode(error: unknown): FailureCode {
  return error instanceof NovamiraError ? error.code : "connector-error";
}
