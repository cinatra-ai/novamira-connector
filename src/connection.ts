// The one site this connector is connected to. A saved connection is one unit:
// the settings hold the address, the user name and a version, and the secrets
// hold the password under a key that carries this version. So a password can
// never be used with the address of another connection. The ports of the host are
// a parameter for the development setup, which gets its own for each run.

import { getNovamiraDeps, type NovamiraDeps } from "./deps";
import { NovamiraError } from "./failures";
import { verifyLogin, type SiteLogin } from "./site";

export const PACKAGE_NAME = "@cinatra-ai/novamira-connector";

const CONNECTION_KEY = "connection";
const passwordKey = (version: string) => `application-password:${version}`;

export type SavedSite = { siteUrl: string; userName: string; version: string };

// What a person may copy along with the address: the login, the admin area or the endpoint.
const WORDPRESS_ROUTE = /\/(wp-login\.php|(wp-admin|wp-json)(\/.*)?)$/;

/** This machine. Any other name can resolve to a public address, so it needs https. */
function isLoopback(hostname: string): boolean {
  return /^(localhost|.+\.localhost|127(\.\d+){3}|\[::1\])$/.test(hostname);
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
  const secure = url.protocol === "https:" || (url.protocol === "http:" && isLoopback(url.hostname));
  if (!secure || url.username || url.password) throw new NovamiraError("invalid-address");
  return url.origin + url.pathname.replace(WORDPRESS_ROUTE, "").replace(/\/+$/, "");
}

export async function readSavedSite(deps: NovamiraDeps = getNovamiraDeps()): Promise<SavedSite | null> {
  return deps.settings.get<SavedSite>(CONNECTION_KEY);
}

/** Whether the password of a saved site is still there. A disconnect that failed halfway can leave the address alone. */
export async function hasPassword(site: SavedSite): Promise<boolean> {
  return (await getNovamiraDeps().secrets.get(passwordKey(site.version))) !== null;
}

/** The saved login. Throws when none is saved or its own password is gone. */
export async function requireLogin(deps: NovamiraDeps = getNovamiraDeps()): Promise<SiteLogin> {
  const site = await readSavedSite(deps);
  if (!site) throw new NovamiraError("not-connected");
  const password = await deps.secrets.get(passwordKey(site.version));
  if (!password) throw new NovamiraError("connection-changed");
  return { siteUrl: site.siteUrl, userName: site.userName, password };
}

/**
 * Saves the connection only when the site has accepted the login. The new password is stored beside the old one, then one write of the
 * settings switches to the new connection, then the old password is removed. A
 * failure before the switch leaves the old connection as it was. With
 * `replaces`, the version read before (null for none), another connection that
 * was saved since then stays and the call fails.
 */
export async function connectSite(
  input: SiteLogin,
  deps: NovamiraDeps = getNovamiraDeps(),
  replaces?: string | null,
): Promise<void> {
  const siteUrl = normalizeSiteUrl(input.siteUrl);
  const userName = input.userName.trim();
  const password = input.password.trim();
  if (!userName || userName.includes(":") || !password) throw new NovamiraError("invalid-credentials");

  await verifyLogin({ siteUrl, userName, password });

  const { settings, secrets } = deps;
  const version = crypto.randomUUID();
  let old: SavedSite | null = null;
  try {
    await secrets.set(passwordKey(version), password);
    old = await readSavedSite(deps);
    if (replaces !== undefined && (old?.version ?? null) !== replaces) throw new NovamiraError("connection-changed");
    await settings.set<SavedSite>(CONNECTION_KEY, { siteUrl, userName, version });
  } catch (error) {
    // The host can fail after it has stored the value, so the settings decide.
    if ((await readSavedSite(deps))?.version !== version) {
      await secrets.delete(passwordKey(version)).catch(() => undefined);
      throw error;
    }
  }
  // The new connection is saved, whatever becomes of the unused old password.
  if (old) await secrets.delete(passwordKey(old.version)).catch(() => undefined);
}

/** Asks the site again with the saved login. Throws when the site does not accept it. */
export async function checkSite(deps?: NovamiraDeps): Promise<void> {
  await verifyLogin(await requireLogin(deps));
}

/**
 * Removes the connection it finds. The password goes first: after a failure
 * the address is left, and a second try removes the rest. When another
 * connection stands there by then, it stays and the call fails. The host has no
 * delete with a condition, so one saved between that last look and the delete
 * is still lost.
 */
export async function disconnectSite(): Promise<void> {
  const { settings, secrets } = getNovamiraDeps();
  const site = await readSavedSite();
  if (!site) return;
  await secrets.delete(passwordKey(site.version));
  const current = await readSavedSite();
  // Another disconnect was faster. A delete now could hit a newer connection.
  if (!current) return;
  if (current.version !== site.version) throw new NovamiraError("connection-changed");
  await settings.delete(CONNECTION_KEY);
}
