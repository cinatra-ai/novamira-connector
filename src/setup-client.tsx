"use client";

import * as React from "react";
import { Plug, RefreshCw, Unplug } from "lucide-react";
import { ConnectionStatusCard } from "@cinatra-ai/sdk-ui/connection-status-card";
import type { ConnectionStatus } from "@cinatra-ai/sdk-ui/connection-status-badge";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
  Button,
  Input,
  Label,
} from "@cinatra-ai/design-primitives";
import type { ActionOutcome } from "./actions";
import { FAILURE_TEXTS, type FailureCode } from "./failures";

/** After these the connection is gone or incomplete; after any other failed check it is still saved. */
const NOT_SAVED: FailureCode[] = ["not-connected", "connection-changed"];

const checkFailure = (code: FailureCode) =>
  NOT_SAVED.includes(code) ? FAILURE_TEXTS[code] : `${FAILURE_TEXTS[code]} The connection stays saved.`;

/** The host refuses an action with a redirect, which reaches the browser as an error for the router. */
const isRedirect = (error: unknown) => String((error as { digest?: unknown } | null)?.digest).startsWith("NEXT_REDIRECT");

export function ConnectForm({
  siteUrl,
  userName,
  connected,
  connectAction,
  children,
}: {
  siteUrl: string;
  userName: string;
  connected: boolean;
  connectAction: (form: FormData) => Promise<ActionOutcome>;
  /** Shown beside the Connect button. */
  children?: React.ReactNode;
}) {
  const [address, setAddress] = React.useState(siteUrl);
  const [error, setError] = React.useState<string | null>(null);
  const [isPending, startTransition] = React.useTransition();

  // Not a form action: React clears the fields after one, and a person who
  // mistyped the address would have to enter everything again.
  function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const form = new FormData(event.currentTarget);
    setError(null);
    startTransition(async () => {
      const outcome = await connectAction(form);
      if (outcome && !outcome.ok) setError(FAILURE_TEXTS[outcome.code]);
    });
  }

  return (
    <form method="post" onSubmit={onSubmit} className="flex flex-col gap-4">
      <Label className="grid gap-1.5 text-sm font-medium text-foreground">
        Site address
        <Input
          name="siteAddress"
          required
          defaultValue={siteUrl}
          onChange={(event: React.ChangeEvent<HTMLInputElement>) => setAddress(event.target.value)}
          placeholder="https://example.com"
          autoComplete="off"
        />
        <span className="text-xs font-normal text-muted-foreground">
          The address of the WordPress site that has the Novamira plugin.
        </span>
      </Label>
      <Label className="grid gap-1.5 text-sm font-medium text-foreground">
        User name
        <Input name="userName" required defaultValue={userName} autoComplete="off" />
        <span className="text-xs font-normal text-muted-foreground">
          A WordPress administrator who may manage Novamira.
        </span>
      </Label>
      <Label className="grid gap-1.5 text-sm font-medium text-foreground">
        Application password
        {/* The key gives each address an empty field, so the password of one site is never sent to another. */}
        <Input key={address} name="applicationPassword" type="password" required autoComplete="new-password" />
        <span className="text-xs font-normal text-muted-foreground">
          Create one in WordPress under Users, Profile, Application Passwords. It is stored encrypted and never shown
          again; enter it each time you connect.
        </span>
      </Label>
      <div className="flex flex-wrap items-center gap-3">
        <Button type="submit" disabled={isPending}>
          <Plug aria-hidden="true" />
          {isPending ? "Connecting…" : connected ? "Reconnect" : "Connect"}
        </Button>
        {children}
      </div>
      {error ? (
        <p role="alert" className="text-sm text-destructive">
          {error}
        </p>
      ) : null}
    </form>
  );
}

export function ConnectionStatusPanel({
  connected,
  checkAction,
}: {
  connected: boolean;
  checkAction: () => Promise<ActionOutcome>;
}) {
  const [status, setStatus] = React.useState<ConnectionStatus>(connected ? "connected" : "disconnected");
  const [error, setError] = React.useState<string | null>(null);
  const [isPending, startTransition] = React.useTransition();

  function onCheck() {
    const previous = status;
    setError(null);
    setStatus("checking");
    startTransition(async () => {
      try {
        const outcome = await checkAction();
        setStatus(outcome.ok ? "connected" : "disconnected");
        setError(outcome.ok ? null : checkFailure(outcome.code));
      } catch (error) {
        if (isRedirect(error)) throw error;
        // The check itself did not go through, so it says nothing about the site.
        setStatus(previous);
        setError(FAILURE_TEXTS["connector-error"]);
      }
    });
  }

  return (
    <div className="flex flex-col gap-2">
      <ConnectionStatusCard
        status={status}
        action={
          <Button type="button" variant="outline" onClick={onCheck} disabled={!connected || isPending}>
            <RefreshCw aria-hidden="true" />
            Check
          </Button>
        }
      />
      {error ? (
        <p role="alert" className="text-xs text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

export function DisconnectButton({
  saved,
  disconnectAction,
}: {
  /** Whether anything of a connection is saved, also what a failed disconnect left. */
  saved: boolean;
  disconnectAction: () => Promise<void>;
}) {
  const [isPending, startTransition] = React.useTransition();

  return (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button type="button" variant="destructive" disabled={!saved}>
          <Unplug aria-hidden="true" />
          Disconnect
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Disconnect Novamira?</AlertDialogTitle>
          <AlertDialogDescription>
            This removes the saved address, user name and application password.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel asChild>
            <Button type="button" variant="outline">
              Cancel
            </Button>
          </AlertDialogCancel>
          <AlertDialogAction asChild>
            <Button
              type="button"
              variant="destructive"
              disabled={isPending}
              onClick={(event: React.MouseEvent) => {
                // Keeps the dialog open until the action has redirected.
                event.preventDefault();
                startTransition(() => disconnectAction());
              }}
            >
              <Unplug aria-hidden="true" />
              Disconnect
            </Button>
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );
}
