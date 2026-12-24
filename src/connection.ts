// The one site this connector is connected to. A saved connection is one unit:
// the settings hold the address, the user name and a version, and the secrets
// hold the password under a key that carries this version. So a password can
// never be used with the address of another connection.

import { getNovamiraDeps } from "./deps";
import { NovamiraError } from "./failures";
import { listAbilityNames, type SiteLogin } from "./novamira-client";

const CONNECTION_KEY = "connection";
const passwordKey = (version: string) => `application-password:${version}`;

export type SavedSite = { siteUrl: string; userName: string; version: string };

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

/** The saved login. Throws when none is saved or its own password is gone. */
export async function requireLogin(): Promise<SiteLogin> {
  const site = await readSavedSite();
  if (!site) throw new NovamiraError("not-connected");
  const password = await getNovamiraDeps().secrets.get(passwordKey(site.version));
  if (!password) throw new NovamiraError("connection-changed");
  return { siteUrl: site.siteUrl, userName: site.userName, password };
}

/**
 * Lists the abilities of the site and saves the connection only when that
 * worked. The new password is stored beside the old one, then one write of the
 * settings switches to the new connection, then the old password is removed. A
 * failure before the switch leaves the old connection as it was.
 */
export async function connectSite(input: SiteLogin): Promise<void> {
  const siteUrl = normalizeSiteUrl(input.siteUrl);
  const userName = input.userName.trim();
  const password = input.password.trim();
  if (!userName || userName.includes(":") || !password) throw new NovamiraError("invalid-credentials");

  await listAbilityNames({ siteUrl, userName, password });

  const { settings, secrets } = getNovamiraDeps();
  const version = crypto.randomUUID();
  await secrets.set(passwordKey(version), password);
  let old: SavedSite | null = null;
  try {
    old = await readSavedSite();
    await settings.set<SavedSite>(CONNECTION_KEY, { siteUrl, userName, version });
  } catch (error) {
    // The host can fail after it has stored the value, so the settings decide.
    if ((await readSavedSite())?.version !== version) {
      await secrets.delete(passwordKey(version));
      throw error;
    }
  }
  // The new connection is saved, whatever becomes of the unused old password.
  if (old) await secrets.delete(passwordKey(old.version)).catch(() => undefined);
}

/** Lists the abilities with the saved login. Throws when the site does not answer as expected. */
export async function checkSite(): Promise<void> {
  await listAbilityNames(await requireLogin());
}

/** The password goes first: after a failure the address is left, and a second try removes the rest. */
export async function disconnectSite(): Promise<void> {
  const { settings, secrets } = getNovamiraDeps();
  const site = await readSavedSite();
  if (site) await secrets.delete(passwordKey(site.version));
  await settings.delete(CONNECTION_KEY);
}
