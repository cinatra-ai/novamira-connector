// Connects a development checkout of Cinatra to the local development site of
// cinatra/dev/services/compose.yml. The host runs this at each development
// start. It returns a status and never throws, and no text it returns or logs
// holds a password or a word of the site.

import type {
  ExtensionDevSetupContext,
  ExtensionDevSetupHelpers,
  ExtensionDevSetupStatus,
} from "@cinatra-ai/sdk-extensions";
import {
  checkSite,
  connectDevelopmentSite,
  normalizeSiteUrl,
  readDevelopmentSite,
  readPersonSite,
  readSavedSite,
  removeDevelopmentSite,
} from "./connection";
import { NovamiraError } from "./failures";

const CONTAINER = "cinatra-novamira-1";
const USER = "admin";

/** The address the site itself uses, also with another port. Null when it is not on this machine. */
function siteAddress(helpers: ExtensionDevSetupHelpers): string | null {
  const { code, out } = helpers.dockerExecCapture(CONTAINER, ["printenv", "NOVAMIRA_DEV_URL"]);
  const url = out.trim();
  return code === 0 && helpers.isLocalhostUrl(url) ? normalizeSiteUrl(url) : null;
}

/** `wp user application-password` in the site. The output also has the messages of wp-cli. */
const wpPassword = (helpers: ExtensionDevSetupHelpers, verb: string, ...args: string[]) =>
  helpers.dockerExecCapture(CONTAINER, ["wp", "--path=/var/www/html", "user", "application-password", verb, USER, ...args]);

/** The name of the password in WordPress, one for each connection, so that only its own is ever removed. */
const passwordName = (version: string) => `cinatra-dev-setup-${version}`;

/** A new application password of the site, or null. */
function newPassword(helpers: ExtensionDevSetupHelpers, version: string): string | null {
  const { code, out } = wpPassword(helpers, "create", passwordName(version), "--porcelain");
  return code === 0 ? (/^[A-Za-z0-9]{24}$/m.exec(out)?.[0] ?? null) : null;
}

/** Removes the password of a connection in WordPress. False when it may still be there. */
function removePassword(helpers: ExtensionDevSetupHelpers, version: string): boolean {
  const { code, out } = wpPassword(helpers, "list", "--fields=uuid,name", "--format=csv");
  if (code !== 0) return false;
  const line = out.split(/\r?\n/).find((text) => text.endsWith(`,${passwordName(version)}`));
  if (!line) return true;
  const uuid = /^[0-9a-f-]{36}(?=,)/.exec(line)?.[0];
  return uuid !== undefined && wpPassword(helpers, "delete", uuid).code === 0;
}

const CHANGED: ExtensionDevSetupStatus = { status: "skipped", reason: "another connection was saved meanwhile" };

export async function runDevSetup(ctx: ExtensionDevSetupContext): Promise<ExtensionDevSetupStatus> {
  const { settings, secrets, helpers } = ctx;
  if (!settings || !secrets) {
    return { status: "skipped", reason: "Cinatra has no owner yet, or this connector may not store values" };
  }
  try {
    if (!helpers.probeDockerContainer(CONTAINER)) return { status: "skipped", reason: `${CONTAINER} is not running` };
    const siteUrl = siteAddress(helpers);
    if (!siteUrl) return { status: "error", reason: `${CONTAINER} names no address on this machine` };

    // Apache starts last, so a site that answers is prepared.
    if (!(await helpers.probeHttpReachableWithRetry(siteUrl))) return { status: "skipped", reason: "the site does not answer yet" };

    const deps = { settings, secrets };
    const person = await readPersonSite(deps);
    if (person && person.siteUrl !== siteUrl) return { status: "skipped", reason: "another site is connected" };
    const development = await readDevelopmentSite(deps);
    const saved = person ?? development;
    if (saved?.siteUrl === siteUrl) {
      try {
        // The connection read above, so no other site is asked when a person switches now.
        await checkSite(saved, deps);
        return (await readSavedSite(deps))?.version === saved.version ? { status: "already-wired", siteUrl } : CHANGED;
      } catch (error) {
        // The site was made new, or the password is gone. Any other failure is no reason for a new password,
        // and the connection of a person is theirs to renew.
        const renew = !person && error instanceof NovamiraError && ["wrong-password", "connection-changed"].includes(error.code);
        if (!renew) throw error;
      }
    }

    const version = crypto.randomUUID();
    let unused: string | undefined = version;
    try {
      const password = newPassword(helpers, version);
      if (!password) return { status: "error", reason: "the site gave no application password" };
      await connectDevelopmentSite({ siteUrl, userName: USER, password }, version, deps);
      // The saved connection uses the new password from here on, also when the next look fails.
      unused = development?.version;
      if (!(await readPersonSite(deps))) return { status: "created", siteUrl };
      // A person has saved one by now: that one stays and this one goes. A person who saves later removes this one.
      unused = version;
      await removeDevelopmentSite(deps);
      return CHANGED;
    } finally {
      if (unused && !removePassword(helpers, unused)) {
        ctx.log(`an application password of the development setup may be left in WordPress (${passwordName(unused)})`);
      }
    }
  } catch (error) {
    // Only the fixed texts of this connector: another error can carry anything.
    return { status: "error", reason: error instanceof NovamiraError ? error.message : "the connection could not be read or changed" };
  }
}
