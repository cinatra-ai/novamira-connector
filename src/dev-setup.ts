// Connects a development checkout of Cinatra to the local development site of
// cinatra/dev/services/compose.yml. The host runs this at each development
// start. It returns a status and never throws, and no text it returns or logs
// holds a password or a word of the site.

import type {
  ExtensionDevSetupContext,
  ExtensionDevSetupHelpers,
  ExtensionDevSetupStatus,
} from "@cinatra-ai/sdk-extensions";
import { checkSite, connectSite, normalizeSiteUrl, readSavedSite } from "./connection";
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
function newPassword(helpers: ExtensionDevSetupHelpers): string | null {
  const { code, out } = helpers.dockerExecCapture(CONTAINER, [
    "wp", "--path=/var/www/html", "user", "application-password", "create", USER, "cinatra-dev-setup", "--porcelain",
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

    const deps = { settings, secrets };
    const saved = await readSavedSite(deps);
    if (saved && saved.siteUrl !== siteUrl) return { status: "skipped", reason: "another site is connected" };
    // Apache starts last, so a site that answers is prepared.
    if (!(await helpers.probeHttpReachableWithRetry(siteUrl))) {
      return { status: "skipped", reason: `${siteUrl} does not answer yet` };
    }
    if (saved) {
      try {
        await checkSite(deps);
        return { status: "already-wired", siteUrl };
      } catch (error) {
        // The site was made new, or the password is gone. Any other failure is no reason for a new password.
        const renew = error instanceof NovamiraError && ["wrong-password", "connection-changed"].includes(error.code);
        if (!renew) throw error;
      }
    }
    const password = newPassword(helpers);
    if (!password) return { status: "error", reason: "the site gave no application password" };
    await connectSite({ siteUrl, userName: USER, password }, deps, saved?.version ?? null);
    return { status: "created", siteUrl };
  } catch (error) {
    // Only the fixed texts of this connector: another error can carry anything.
    return { status: "error", reason: error instanceof NovamiraError ? error.message : "the connection could not be saved" };
  }
}
