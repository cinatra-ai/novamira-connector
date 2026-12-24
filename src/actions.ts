"use server";

// The server actions of the setup page. Each one first asks the host whether the
// person may manage this connector. An action answers with a code, never with a
// text of the site, and the page shows the fixed text for that code.

import { redirect } from "next/navigation";
import { requireExtensionAction } from "@cinatra-ai/sdk-extensions";
import { checkSite, connectSite, disconnectSite } from "./connection";
import { failureCode, type FailureCode } from "./failures";

const PACKAGE_NAME = "@cinatra-ai/novamira-connector";
const SETUP_PATH = "/connectors/cinatra-ai/novamira-connector/setup";

export type ActionOutcome = { ok: true } | { ok: false; code: FailureCode };

const field = (form: FormData, name: string): string => {
  const value = form.get(name);
  return typeof value === "string" ? value : "";
};

/** Saves the connection when the site accepts the login; otherwise returns why not. */
export async function connectNovamiraAction(form: FormData): Promise<ActionOutcome> {
  await requireExtensionAction(PACKAGE_NAME, "manage");
  try {
    await connectSite({
      siteUrl: field(form, "siteAddress"),
      userName: field(form, "userName"),
      password: field(form, "applicationPassword"),
    });
  } catch (error) {
    return { ok: false, code: failureCode(error) };
  }
  redirect(`${SETUP_PATH}?notice=connected`);
}

export async function checkNovamiraAction(): Promise<ActionOutcome> {
  await requireExtensionAction(PACKAGE_NAME, "manage");
  try {
    await checkSite();
    return { ok: true };
  } catch (error) {
    return { ok: false, code: failureCode(error) };
  }
}

export async function disconnectNovamiraAction(): Promise<void> {
  await requireExtensionAction(PACKAGE_NAME, "manage");
  let query = "notice=disconnected";
  try {
    await disconnectSite();
  } catch {
    query = "error=disconnect-failed";
  }
  redirect(`${SETUP_PATH}?${query}`);
}
