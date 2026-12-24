// The one site this connector is connected to: the address and the user name in
// the settings, the application password in the secrets.

import { getNovamiraDeps } from "./deps";
import { NovamiraError } from "./failures";
import { listAbilityNames, type SiteLogin } from "./novamira-client";

const CONNECTION_KEY = "connection";
const PASSWORD_KEY = "application-password";

export type SavedSite = { siteUrl: string; userName: string; connectedAt: string };

const REST_ROUTE = /\/wp-json(\/.*)?$/;

/** True for a name or an address that is only reachable on a private network. */
function isPrivateHost(hostname: string): boolean {
  if (hostname === "[::1]") return true;
  const octets = hostname.split(".").map(Number);
  if (octets.length === 4 && octets.every((octet) => Number.isInteger(octet))) {
    const [first, second] = octets;
    return (
      first === 127 ||
      first === 10 ||
      (first === 172 && second >= 16 && second <= 31) ||
      (first === 192 && second === 168)
    );
  }
  if (hostname.startsWith("[")) return false;
  return !hostname.includes(".") || /\.(localhost|local|internal|test)$/.test(hostname);
}

/** The address of the site without a trailing slash. Throws on an unusable one. */
export function normalizeSiteUrl(input: string): string {
  const text = input.trim();
  let url: URL;
  try {
    url = new URL(/^[a-z][a-z0-9+.-]*:\/\//i.test(text) ? text : `https://${text}`);
  } catch {
    throw new NovamiraError("invalid-address");
  }
  const secure = url.protocol === "https:" || (url.protocol === "http:" && isPrivateHost(url.hostname));
  if (!secure || url.username || url.password) throw new NovamiraError("invalid-address");
  return url.origin + url.pathname.replace(REST_ROUTE, "").replace(/\/+$/, "");
}

export async function readSavedSite(): Promise<SavedSite | null> {
  return getNovamiraDeps().settings.get<SavedSite>(CONNECTION_KEY);
}

/** The saved login, or an error that says that no site is connected. */
export async function requireLogin(): Promise<SiteLogin> {
  const site = await readSavedSite();
  const password = site ? await getNovamiraDeps().secrets.get(PASSWORD_KEY) : null;
  if (!site || !password) throw new NovamiraError("not-connected");
  return { siteUrl: site.siteUrl, userName: site.userName, password };
}

/**
 * Lists the abilities of the site and saves the connection only when that
 * worked. The address is removed first and written last, so an interrupted save
 * never leaves a new password beside an old address.
 */
export async function connectSite(input: SiteLogin): Promise<void> {
  const siteUrl = normalizeSiteUrl(input.siteUrl);
  const userName = input.userName.trim();
  const password = input.password.trim();
  if (!userName || userName.includes(":") || !password) throw new NovamiraError("invalid-credentials");

  await listAbilityNames({ siteUrl, userName, password });

  const { settings, secrets } = getNovamiraDeps();
  await settings.delete(CONNECTION_KEY);
  await secrets.set(PASSWORD_KEY, password);
  await settings.set<SavedSite>(CONNECTION_KEY, { siteUrl, userName, connectedAt: new Date().toISOString() });
}

/** Lists the abilities with the saved login. Throws when the site does not answer as expected. */
export async function checkSite(): Promise<void> {
  await listAbilityNames(await requireLogin());
}

export async function disconnectSite(): Promise<void> {
  const { settings, secrets } = getNovamiraDeps();
  await settings.delete(CONNECTION_KEY);
  await secrets.delete(PASSWORD_KEY);
}
