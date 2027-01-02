// The one site this connector is connected to. A saved connection is one unit:
// the settings hold the address, the user name and a version, and the secrets
// hold the password under a key that carries this version. So a password can
// never be used with the address of another connection. The settings are only
// written and deleted while they still hold what was read before, so that a
// connection saved meanwhile is never replaced or removed by accident.

import { getNovamiraDeps, type NovamiraDeps } from "./deps";
import { NovamiraError } from "./failures";
import { verifyLogin, type SiteLogin } from "./site";

export const PACKAGE_NAME = "@cinatra-ai/novamira-connector";

const CONNECTION_KEY = "connection";
const passwordKey = (version: string) => `application-password:${version}`;

/** `development` marks the connection that the development setup made. One that a person saves has no such mark. */
export type SavedSite = { siteUrl: string; userName: string; version: string; development?: true };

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
 * Stores an accepted login in the place of `expected`. The new password is stored
 * beside the old one, then one write of the settings switches to the new
 * connection, then the old password is removed. False when something else stands
 * there by then: that stays, and the new password goes.
 */
async function saveSite(site: SavedSite, password: string, expected: SavedSite | null, deps: NovamiraDeps): Promise<boolean> {
  const { settings, secrets } = deps;
  let saved: boolean;
  try {
    await secrets.set(passwordKey(site.version), password);
    saved = await settings.compareAndSet!(CONNECTION_KEY, expected, site);
  } catch (error) {
    // The host can fail after it has stored the value, so the settings decide.
    if ((await readSavedSite(deps))?.version !== site.version) {
      await secrets.delete(passwordKey(site.version)).catch(() => undefined);
      throw error;
    }
    saved = true;
  }
  // Whether the new connection is saved or not, a failure here only leaves an unused password.
  const unused = saved ? expected?.version : site.version;
  if (unused) await secrets.delete(passwordKey(unused)).catch(() => undefined);
  return saved;
}

/** Saves the connection of a person, only when the site has accepted the login. It takes the place of whatever is saved. */
export async function connectSite(input: SiteLogin): Promise<void> {
  const siteUrl = normalizeSiteUrl(input.siteUrl);
  const userName = input.userName.trim();
  const password = input.password.trim();
  // The host cannot compare a setting that holds a zero character, so such a connection could not be removed again.
  if (!userName || /[:\0]/.test(userName) || !password) throw new NovamiraError("invalid-credentials");

  await verifyLogin({ siteUrl, userName, password });

  const deps = getNovamiraDeps();
  const site = { siteUrl, userName, version: crypto.randomUUID() };
  // Another writer can come between the read and the write, so read again. A few times only: a host that
  // refuses the same value again is not waited for.
  for (let attempt = 0; attempt < 3; attempt += 1) {
    if (await saveSite(site, password, await readSavedSite(deps), deps)) return;
  }
  throw new NovamiraError("connector-error");
}

/**
 * Saves the connection of the development setup in the place of `expected`, which
 * is nothing or an earlier one of the setup. False when something else was saved
 * meanwhile.
 */
export async function connectDevelopmentSite(
  login: SiteLogin,
  version: string,
  expected: SavedSite | null,
  deps: NovamiraDeps,
): Promise<boolean> {
  await verifyLogin(login);
  const site: SavedSite = { siteUrl: login.siteUrl, userName: login.userName, version, development: true };
  return saveSite(site, login.password, expected, deps);
}

/** Asks the site again with the saved login, or that of the given one. Throws when the site does not accept it. */
export async function checkSite(site?: SavedSite, deps: NovamiraDeps = getNovamiraDeps()): Promise<void> {
  await verifyLogin(await loginOf(site ?? (await readSavedSite(deps)), deps));
}

/**
 * Removes the connection it finds. The password goes first: after a failure
 * the address is left, and a second try removes the rest. The address is removed
 * only while it is still the one found. A connection saved meanwhile stays and
 * the call fails.
 */
export async function disconnectSite(): Promise<void> {
  const deps = getNovamiraDeps();
  const site = await readSavedSite(deps);
  if (!site) return;
  await deps.secrets.delete(passwordKey(site.version));
  if (await deps.settings.compareAndSet!(CONNECTION_KEY, site, null)) return;
  // Nothing there means that another disconnect was faster.
  if (await readSavedSite(deps)) throw new NovamiraError("connection-changed");
}
