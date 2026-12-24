// @vitest-environment jsdom
// The connect form in a document, as a person uses it.

import * as React from "react";
import { createRoot, type Root } from "react-dom/client";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { FAILURE_TEXTS } from "../failures";
import { ConnectForm, ConnectionStatusPanel } from "../setup-client";

const connect = vi.fn(async (_form: FormData) => ({ ok: false, code: "unreachable" }) as const);
let root: Root;

const input = (name: string) => document.querySelector<HTMLInputElement>(`input[name="${name}"]`)!;

/** Types into a field the way a browser does it, so that React sees the change. */
const type = (name: string, value: string) =>
  React.act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value")!.set!.call(input(name), value);
    input(name).dispatchEvent(new Event("input", { bubbles: true }));
  });

const submit = () => React.act(async () => document.querySelector("form")!.requestSubmit());

beforeEach(async () => {
  vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);
  connect.mockClear();
  const box = document.body.appendChild(document.createElement("div"));
  root = createRoot(box);
  await React.act(async () => root.render(<ConnectForm siteUrl="" userName="" connected={false} connectAction={connect} />));
  await type("siteAddress", "https://first.example");
  await type("userName", "admin");
  await type("applicationPassword", "secret of the first site");
});
afterEach(async () => {
  await React.act(async () => root.unmount());
  document.body.replaceChildren();
  vi.unstubAllGlobals();
});

it("keeps the entries after a failed connect and shows why", async () => {
  await submit();
  expect(document.querySelector('[role="alert"]')!.textContent).toBe(FAILURE_TEXTS.unreachable);
  expect(input("siteAddress").value).toBe("https://first.example");
  expect(input("userName").value).toBe("admin");
});

it("sends the password only to the address it was entered for", async () => {
  await submit();
  await type("siteAddress", "https://second.example");
  expect(input("applicationPassword").value).toBe("");
  await submit();
  expect(connect).toHaveBeenCalledTimes(1);

  await type("applicationPassword", "secret of the second site");
  await submit();
  expect(connect.mock.calls.map(([form]) => [form.get("siteAddress"), form.get("applicationPassword")])).toEqual([
    ["https://first.example", "secret of the first site"],
    ["https://second.example", "secret of the second site"],
  ]);
});

it("empties the password also when the address changes before the first connect", async () => {
  await type("siteAddress", "https://second.example");
  expect(input("applicationPassword").value).toBe("");
  expect(input("userName").value).toBe("admin");
});

/** Stands for the part of the host that follows a redirect. */
class Boundary extends React.Component<{ children: React.ReactNode }, { digest?: string }> {
  state: { digest?: string } = {};
  static getDerivedStateFromError(error: { digest?: string }) {
    return { digest: error.digest };
  }
  render() {
    return this.state.digest ? <p id="followed">{this.state.digest}</p> : this.props.children;
  }
}

const check = async (checkAction: React.ComponentProps<typeof ConnectionStatusPanel>["checkAction"]) => {
  await React.act(async () =>
    root.render(
      <Boundary>
        <ConnectionStatusPanel connected checkAction={checkAction} />
      </Boundary>,
    ),
  );
  await React.act(async () => document.querySelector("button")!.click());
};
const alert = () => document.querySelector('[role="alert"]')?.textContent;
const status = () => document.querySelector("[data-status]")?.getAttribute("data-status");

it("says after a failed check that the connection stays saved", async () => {
  await check(async () => ({ ok: false, code: "timeout" }));
  expect(status()).toBe("disconnected");
  expect(alert()).toBe(`${FAILURE_TEXTS.timeout} The connection stays saved.`);
});

it("does not say so when no connection is saved any more", async () => {
  await check(async () => ({ ok: false, code: "not-connected" }));
  expect(alert()).toBe(FAILURE_TEXTS["not-connected"]);
});

it("keeps the status when the check itself fails", async () => {
  await check(() => Promise.reject(new Error("network")));
  expect(status()).toBe("connected");
  expect(alert()).toBe(FAILURE_TEXTS["connector-error"]);
});

it("lets the redirect of a refused check through", async () => {
  const silent = vi.spyOn(console, "error").mockImplementation(() => undefined);
  const digest = "NEXT_REDIRECT;replace;/not-authorized;307;";
  await check(() => Promise.reject(Object.assign(new Error("NEXT_REDIRECT"), { digest })));
  expect(document.querySelector("#followed")?.textContent).toBe(digest);
  silent.mockRestore();
});
