// The one site this connector is connected to. A saved connection is one unit:
// the settings hold the address, the user name and a version, and the secrets
// hold the password under a key that carries this version. So a password can
// never be used with the address of another connection. The ports of the host are
// a parameter for the development setup, which gets its own for each run.
//
// The host has no write with a condition. So the development setup has settings of
// its own, and the connection a person saved goes first wherever one is read: the
// setup can never write over it, whenever the person saves.

import { getNovamiraDeps, type NovamiraDeps } from "./deps";
import { NovamiraError } from "./failures";
import { verifyLogin, type SiteLogin } from "./site";

export const PACKAGE_NAME = "@cinatra-ai/novamira-connector";

const CONNECTION_KEY = "connection";
const DEVELOPMENT_KEY = "development-connection";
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

/** The connection a person saved. */
export async function readPersonSite(deps: NovamiraDeps): Promise<SavedSite | null> {
  return deps.settings.get<SavedSite>(CONNECTION_KEY);
}

/** The connection the development setup saved. */
export async function readDevelopmentSite(deps: NovamiraDeps): Promise<SavedSite | null> {
  return deps.settings.get<SavedSite>(DEVELOPMENT_KEY);
}

/** The connection in use. */
export async function readSavedSite(deps: NovamiraDeps = getNovamiraDeps()): Promise<SavedSite | null> {
  return (await readPersonSite(deps)) ?? (await readDevelopmentSite(deps));
}

/** Whether the password of a saved site is still there. A disconnect that failed halfway can leave the address alone. */
export async function hasPassword(site: SavedSite): Promise<boolean> {
  return (await getNovamiraDeps().secrets.get(passwordKey(site.version))) !== null;
}

/** The login of a saved site. Throws when none is given or its own password is gone. */
async function loginOf(site: SavedSite | null, deps: NovamiraDeps): Promise<SiteLogin> {
  if (!site) throw new NovamiraError("not-connected");
  const password = await deps.secrets.get(passwordKey(site.version));
  if (!password) throw new NovamiraError("connection-changed");
  return { siteUrl: site.siteUrl, userName: site.userName, password };
}

/** The saved login. Throws when none is saved or its own password is gone. */
export async function requireLogin(): Promise<SiteLogin> {
  const deps = getNovamiraDeps();
  return loginOf(await readSavedSite(deps), deps);
}

/**
 * Stores an accepted login. The new password is stored beside the old one, then
 * one write of the settings switches to the new connection, then the old password
 * is removed. A failure before the switch leaves the old connection as it was.
 */
async function saveSite(key: string, login: SiteLogin, version: string, deps: NovamiraDeps): Promise<void> {
  const { settings, secrets } = deps;
  const { siteUrl, userName, password } = login;
  let old: SavedSite | null = null;
  try {
    await secrets.set(passwordKey(version), password);
    old = await settings.get<SavedSite>(key);
    await settings.set<SavedSite>(key, { siteUrl, userName, version });
  } catch (error) {
    // The host can fail after it has stored the value, so the settings decide.
    if ((await settings.get<SavedSite>(key))?.version !== version) {
      await secrets.delete(passwordKey(version)).catch(() => undefined);
      throw error;
    }
  }
  // The new connection is saved, whatever becomes of the unused old password.
  if (old) await secrets.delete(passwordKey(old.version)).catch(() => undefined);
}

/** Saves the connection of a person, only when the site has accepted the login. It takes the place of one of the development setup. */
export async function connectSite(input: SiteLogin): Promise<void> {
  const siteUrl = normalizeSiteUrl(input.siteUrl);
  const userName = input.userName.trim();
  const password = input.password.trim();
  if (!userName || userName.includes(":") || !password) throw new NovamiraError("invalid-credentials");
  const login = { siteUrl, userName, password };

  await verifyLogin(login);

  const deps = getNovamiraDeps();
  await saveSite(CONNECTION_KEY, login, crypto.randomUUID(), deps);
  // One that stays is not used any more, and the next disconnect removes it.
  await removeSite(DEVELOPMENT_KEY, deps).catch(() => undefined);
}

/**
 * Saves the connection of the development setup, only when the site has accepted
 * the login. False when a person has saved one by then: that one stays and this
 * one is removed. A person who saves later removes this one.
 */
export async function connectDevelopmentSite(login: SiteLogin, version: string, deps: NovamiraDeps): Promise<boolean> {
  await verifyLogin(login);
  await saveSite(DEVELOPMENT_KEY, login, version, deps);
  if (!(await readPersonSite(deps))) return true;
  await removeSite(DEVELOPMENT_KEY, deps);
  return false;
}

/** Asks the site again with the saved login, or that of the given site. Throws when the site does not accept it. */
export async function checkSite(site?: SavedSite, deps: NovamiraDeps = getNovamiraDeps()): Promise<void> {
  await verifyLogin(await loginOf(site ?? (await readSavedSite(deps)), deps));
}

/**
 * Removes the connection it finds. The password goes first: after a failure
 * the address is left, and a second try removes the rest. When another
 * connection stands there by then, it stays and the call fails. The host has no
 * delete with a condition, so one saved between that last look and the delete
 * is still lost.
 */
async function removeSite(key: string, { settings, secrets }: NovamiraDeps): Promise<void> {
  const site = await settings.get<SavedSite>(key);
  if (!site) return;
  await secrets.delete(passwordKey(site.version));
  const current = await settings.get<SavedSite>(key);
  // Another disconnect was faster. A delete now could hit a newer connection.
  if (!current) return;
  if (current.version !== site.version) throw new NovamiraError("connection-changed");
  await settings.delete(key);
}

/** Removes the connection, also one of the development setup behind it. */
export async function disconnectSite(): Promise<void> {
  const deps = getNovamiraDeps();
  await removeSite(DEVELOPMENT_KEY, deps);
  await removeSite(CONNECTION_KEY, deps);
}
