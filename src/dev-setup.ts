// Connects a development copy of Cinatra to the site of cinatra/dev/services/.
// The host calls `runDevSetup` at a development start (`cinatra.devSetup`). It
// never throws, and its answer never holds a password.

import type { ExtensionDevSetupContext, ExtensionDevSetupStatus } from "@cinatra-ai/sdk-extensions";
import { checkSite, connectSite, readSavedSite, type SavedSite } from "./connection";
import { FAILURE_TEXTS, failureCode } from "./failures";

/** What compose.yml brings up when none of its variables is set. */
export const LOCAL_SITE = {
  containerName: "cinatra-novamira-1",
  siteUrl: "http://localhost:8090",
  userName: "admin",
} as const;

const skipped = (reason: string): ExtensionDevSetupStatus => ({ status: "skipped", reason });

export async function runDevSetup({ helpers }: ExtensionDevSetupContext): Promise<ExtensionDevSetupStatus> {
  const { containerName, siteUrl, userName } = LOCAL_SITE;
  if (!helpers.probeDockerContainer(containerName)) {
    return skipped(`${containerName} is not running (start cinatra/dev/services/compose.yml of this connector)`);
  }
  // Published on another port, our site is not the one that answers at `siteUrl`.
  const address = helpers.dockerExecCapture(containerName, ["printenv", "NOVAMIRA_DEV_URL"]);
  if (address.code !== 0 || address.out.trim() !== siteUrl) {
    return skipped(`${containerName} is not published at ${siteUrl}; connect it on the setup page`);
  }

  // Before a password is made, so that a start that cannot save leaves none behind.
  let saved: SavedSite | null;
  try {
    saved = await readSavedSite();
  } catch {
    return skipped("the host gives no access to the saved connection at this start; connect the site on the setup page");
  }
  if (saved && saved.siteUrl !== siteUrl) return skipped("another site is connected; it stays connected");
  if (saved) {
    try {
      await checkSite();
      return { status: "already-wired", siteUrl };
    } catch (error) {
      const code = failureCode(error);
      // Only a password that is refused or gone is replaced.
      if (code !== "wrong-password" && code !== "connection-changed") return skipped(FAILURE_TEXTS[code]);
    }
  }

  const created = helpers.dockerExecCapture(containerName, [
    ...["runuser", "-u", "www-data", "--", "wp", "--path=/var/www/html"],
    ...["user", "application-password", "create", userName, "Cinatra development", "--porcelain"],
  ]);
  // The output can also hold notices of PHP.
  const password = /^[A-Za-z0-9]{24}$/m.exec(created.out)?.[0];
  if (created.code !== 0 || !password) return { status: "error", reason: "WordPress made no application password" };
  try {
    await connectSite({ siteUrl, userName, password });
    return { status: "created", siteUrl };
  } catch (error) {
    return { status: "error", reason: FAILURE_TEXTS[failureCode(error)] };
  }
}
