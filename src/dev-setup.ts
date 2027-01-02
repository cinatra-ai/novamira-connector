// Connects a development checkout of Cinatra to the local development site of
// cinatra/dev/services/compose.yml. The host runs this at each development
// start. It returns a status and never throws, and no text it returns holds a
// password or a word of the site.

import type {
  ExtensionDevSetupContext,
  ExtensionDevSetupHelpers,
  ExtensionDevSetupStatus,
} from "@cinatra-ai/sdk-extensions";
import { checkSite, connectDevelopmentSite, normalizeSiteUrl, readSavedSite } from "./connection";
import { NovamiraError } from "./failures";

const CONTAINER = "cinatra-novamira-1";
const USER = "admin";

/** The address the site itself uses, also with another port. Null when it is not on this machine. */
function siteAddress(helpers: ExtensionDevSetupHelpers): string | null {
  const { code, out } = helpers.dockerExecCapture(CONTAINER, ["printenv", "NOVAMIRA_DEV_URL"]);
  const url = out.trim();
  return code === 0 && helpers.isLocalhostUrl(url) ? normalizeSiteUrl(url) : null;
}

/** A new application password of the site, or null. The output also has the messages of wp-cli. */
function newPassword(helpers: ExtensionDevSetupHelpers, version: string): string | null {
  const { code, out } = helpers.dockerExecCapture(CONTAINER, [
    "wp",
    "--path=/var/www/html",
    "user",
    "application-password",
    "create",
    USER,
    // A name of its own each time, so that a person can tell the passwords apart.
    `cinatra-dev-setup-${version}`,
    "--porcelain",
  ]);
  return code === 0 ? (/^[A-Za-z0-9]{24}$/m.exec(out)?.[0] ?? null) : null;
}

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
    const saved = await readSavedSite(deps);
    if (saved && !saved.development && saved.siteUrl !== siteUrl) return { status: "skipped", reason: "another site is connected" };
    if (saved?.siteUrl === siteUrl) {
      try {
        // The connection read above, so that no other site is asked when a person switches now.
        await checkSite(saved, deps);
        return { status: "already-wired", siteUrl };
      } catch (error) {
        // The site was made new, or the password is gone. Any other failure is no reason for a new password,
        // and the connection of a person is theirs to renew.
        const renew =
          saved.development && error instanceof NovamiraError && ["wrong-password", "connection-changed"].includes(error.code);
        if (!renew) throw error;
      }
    }

    const version = crypto.randomUUID();
    const password = newPassword(helpers, version);
    if (!password) return { status: "error", reason: "the site gave no application password" };
    // Written only while `saved` still stands, so a connection saved meanwhile stays.
    return (await connectDevelopmentSite({ siteUrl, userName: USER, password }, version, saved, deps))
      ? { status: "created", siteUrl }
      : { status: "skipped", reason: "another connection was saved meanwhile" };
  } catch (error) {
    // Only the fixed texts of this connector: another error can carry anything.
    return { status: "error", reason: error instanceof NovamiraError ? error.message : "the connection could not be read or changed" };
  }
}
