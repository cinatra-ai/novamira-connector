// Stands in for the modules that only the Cinatra host has.

import * as React from "react";
import { vi } from "vitest";

export const requireExtensionAction = vi.fn(async (_packageId: string, _mode: string): Promise<void> => undefined);

export function redirect(url: string): never {
  throw new Error(`redirect:${url}`);
}

const box = (tag: string) =>
  function Box({ children, ...props }: Record<string, unknown> & { children?: React.ReactNode }) {
    const { type, name, required, defaultValue, onChange, disabled, onClick } = props as React.ComponentProps<"input">;
    return tag === "input"
      ? <input {...{ type, name, required, defaultValue, onChange }} />
      : React.createElement(tag, tag === "button" ? { type, disabled, onClick } : {}, children);
  };

export const Button = box("button");
export const Input = box("input");
export const Label = box("label");
export const AlertDialog = box("div");
export const AlertDialogTrigger = AlertDialog;
export const AlertDialogContent = AlertDialog;
export const AlertDialogHeader = AlertDialog;
export const AlertDialogTitle = AlertDialog;
export const AlertDialogDescription = AlertDialog;
export const AlertDialogFooter = AlertDialog;
export const AlertDialogCancel = AlertDialog;
export const AlertDialogAction = AlertDialog;
export const ConnectorSetupPage = AlertDialog;
export const Tabs = AlertDialog;
export const TabsListRow = AlertDialog;
export const TabsTrigger = AlertDialog;
export const TabsContent = AlertDialog;
export const SearchParamToast = () => null;

export function ConnectorSetupColumns(props: { state: string; errorLabel: string; fields: React.ReactNode; aside: React.ReactNode }) {
  return props.state === "error" ? <p>{props.errorLabel}</p> : <div>{props.fields}{props.aside}</div>;
}

export function ConnectionStatusCard({ status, action }: { status: string; action: React.ReactNode }) {
  return <div data-status={status}>{action}</div>;
}
