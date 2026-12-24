import { requireExtensionAction } from "@cinatra-ai/sdk-extensions";
import { ConnectorSetupColumns } from "@cinatra-ai/sdk-ui/connector-setup-columns";
import { ConnectorSetupPage } from "@cinatra-ai/sdk-ui/connector-setup-page";
import { SearchParamToast } from "@cinatra-ai/sdk-ui/search-param-toast";
import { Tabs, TabsContent, TabsListRow, TabsTrigger } from "@cinatra-ai/sdk-ui/tabs";
import { checkNovamiraAction, connectNovamiraAction, disconnectNovamiraAction } from "./actions";
import { hasPassword, PACKAGE_NAME, readSavedSite, type SavedSite } from "./connection";
import { ConnectForm, ConnectionStatusPanel, DisconnectButton } from "./setup-client";
import { SETUP_TOASTS } from "./setup-flash";

export default async function NovamiraSetupPage() {
  // The host opens this page to a person who may only read. Nothing of the
  // connection is read or shown before the host has allowed more than that.
  await requireExtensionAction(PACKAGE_NAME, "manage");

  let site: SavedSite | null = null;
  let connected = false;
  let loadError = false;
  try {
    site = await readSavedSite();
    connected = site !== null && (await hasPassword(site));
  } catch {
    loadError = true;
  }

  return (
    <ConnectorSetupPage
      title="Novamira"
      description="Connector setup"
      divider={false}
      className="flex flex-col gap-6 pb-8"
    >
      <SearchParamToast toasts={SETUP_TOASTS} />
      <Tabs defaultValue="setup" className="w-full">
        <TabsListRow aria-label="Novamira connector setup">
          <TabsTrigger value="setup">Setup</TabsTrigger>
          <TabsTrigger value="help">Help</TabsTrigger>
        </TabsListRow>

        {/* Kept mounted, so a half-filled form survives a look at Help. */}
        <TabsContent value="setup" forceMount className="mt-6 data-[state=inactive]:hidden">
          {/* The key starts the fields and the status again after each connect
              and disconnect, which also empties the password field. */}
          <ConnectorSetupColumns
            key={`${site?.version} ${connected}`}
            conformanceId="connector-setup"
            state={loadError ? "error" : "ready"}
            errorLabel="Could not load the Novamira connection. Refresh the page to try again."
            fields={
              <ConnectForm
                siteUrl={site?.siteUrl ?? ""}
                userName={site?.userName ?? ""}
                connected={connected}
                connectAction={connectNovamiraAction}
              >
                <DisconnectButton saved={site !== null} disconnectAction={disconnectNovamiraAction} />
              </ConnectForm>
            }
            aside={<ConnectionStatusPanel connected={connected} checkAction={checkNovamiraAction} />}
          />
        </TabsContent>

        <TabsContent
          value="help"
          forceMount
          className="mt-6 flex max-w-xl flex-col gap-8 text-sm leading-6 text-muted-foreground data-[state=inactive]:hidden"
        >
          <section>
            <h3 className="text-base font-semibold text-foreground">About the Novamira connector</h3>
            <p className="mt-2">
              Novamira is a WordPress plugin that offers abilities of the site to AI. This connector saves the
              connection to one site. The Novamira settings in WordPress decide which abilities exist.
            </p>
          </section>
          <section>
            <h3 className="text-base font-semibold text-foreground">Steps</h3>
            <ol className="mt-2 list-decimal space-y-2 pl-5">
              <li>Install and activate the Novamira plugin on the WordPress site and switch its abilities on.</li>
              <li>In WordPress, open the profile of an administrator and create an application password.</li>
              <li>On the Setup tab, enter the site address, the user name and the application password.</li>
              <li>Select Connect. The connection is saved only after the site has accepted the login.</li>
            </ol>
          </section>
        </TabsContent>
      </Tabs>
    </ConnectorSetupPage>
  );
}
