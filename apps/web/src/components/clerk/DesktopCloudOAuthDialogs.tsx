import { CheckIcon, CopyIcon } from "lucide-react";
import { msg, T, useGT, useMessages } from "gt-react";
import { useState } from "react";
import { isNativeCloudSignInActive } from "@t3tools/client-runtime/relay";

import { desktopCloudOAuth, useDesktopCloudOAuth } from "../../cloud/desktopCloudOAuth";
import { useCopyToClipboard } from "../../hooks/useCopyToClipboard";
import { Button } from "../ui/button";
import { Spinner } from "../ui/spinner";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPanel,
  DialogPopup,
  DialogTitle,
} from "../ui/dialog";
import { Toggle, ToggleGroup } from "../ui/toggle-group";
import {
  closeDesktopOAuthDialog,
  openDesktopAccount,
  startDesktopSignIn,
  useDesktopOAuthDialog,
} from "./desktopCloudOAuthDialogsState";
import { T3_CONNECT_ACCOUNT_PAGES } from "./T3ConnectAccountPages";

export function DesktopCloudOAuthDialogs() {
  const dialog = useDesktopOAuthDialog();
  const { account } = useDesktopCloudOAuth();

  return (
    <Dialog
      open={dialog !== null}
      onOpenChange={(open) => {
        if (open) return;
        closeDesktopOAuthDialog();
        void desktopCloudOAuth.cancelSignIn().catch(() => undefined);
      }}
    >
      {dialog?.type === "signIn" ? (
        <SignIn />
      ) : dialog && account ? (
        <Account page={dialog.type === "account" ? dialog.page : "t3-connect"} />
      ) : null}
    </Dialog>
  );
}

function SignIn() {
  const { phase, prompt, browserUrl } = useDesktopCloudOAuth();
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    timeout: 1500,
    target: {
      target: "sign-in code",
      unavailableMessage: msg("Clipboard API is unavailable while copying the sign-in code."),
      failureMessage: msg("Failed to copy the sign-in code to the clipboard."),
    },
  });
  const busy = isNativeCloudSignInActive(phase);
  const waiting = phase === "waiting";
  const signIn = (deviceOnly = false) => {
    setFailed(false);
    void startDesktopSignIn(deviceOnly).catch(() => setFailed(true));
  };
  const reopenBrowser = () => {
    if (browserUrl)
      void window.desktopBridge!.openExternal(browserUrl).then(
        (opened) => setFailed(!opened),
        () => setFailed(true),
      );
  };
  const cancel = () => {
    closeDesktopOAuthDialog();
    void desktopCloudOAuth.cancelSignIn().catch(() => undefined);
  };
  return (
    <DialogPopup className="sm:max-w-md">
      <DialogHeader>
        <DialogTitle>
          <T>Sign in to T3 Connect</T>
        </DialogTitle>
      </DialogHeader>
      {(busy || failed || phase === "error") && (
        <DialogPanel>
          {busy && (
            <div role="status" className="flex items-center gap-2 text-sm text-muted-foreground">
              <Spinner size="sm" aria-hidden="true" />
              {phase === "starting"
                ? gt`Opening sign-in…`
                : phase === "verifying"
                  ? gt`Checking sign-in…`
                  : gt`Waiting for sign-in in your browser…`}
            </div>
          )}
          {prompt && waiting && (
            <div className="space-y-1 rounded-lg border bg-muted/32 px-4 py-3">
              <div className="flex items-center justify-between gap-3">
                <p className="font-mono text-lg font-semibold tracking-widest">{prompt.code}</p>
                <Button
                  size="icon-xs"
                  variant="ghost"
                  aria-label={gt`Copy code`}
                  onClick={() => copyToClipboard(prompt.code, undefined)}
                >
                  {isCopied ? <CheckIcon /> : <CopyIcon />}
                </Button>
              </div>
              <p className="break-all text-xs text-muted-foreground">{prompt.verificationUrl}</p>
            </div>
          )}
          {!prompt && waiting && (
            <Button size="xs" variant="link" className="-ms-2" onClick={() => signIn(true)}>
              <T>Use a sign-in code</T>
            </Button>
          )}
          {(failed || phase === "error") && (
            <p role="alert" className="text-sm text-destructive">
              {gt`Try again in a moment.`}
            </p>
          )}
        </DialogPanel>
      )}
      <DialogFooter>
        <Button variant="outline" onClick={cancel}>
          <T>Cancel</T>
        </Button>
        {waiting && browserUrl ? (
          <Button onClick={reopenBrowser}>
            <T>Open in browser</T>
          </Button>
        ) : (
          !busy && (
            <Button onClick={() => signIn()}>
              <T>Sign in</T>
            </Button>
          )
        )}
      </DialogFooter>
    </DialogPopup>
  );
}

function Account({ page }: { readonly page: (typeof T3_CONNECT_ACCOUNT_PAGES)[number]["url"] }) {
  const m = useMessages();
  const gt = useGT();
  const { account } = useDesktopCloudOAuth();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <DialogPopup className="sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>{gt`Account`}</DialogTitle>
        {account?.email && <DialogDescription>{account.email}</DialogDescription>}
        <ToggleGroup
          aria-label={gt`Account`}
          className="mt-2"
          value={[page]}
          onValueChange={(next) => {
            const tab = T3_CONNECT_ACCOUNT_PAGES.find(({ url }) => url === next[0]);
            if (tab) openDesktopAccount(tab.url);
          }}
        >
          {T3_CONNECT_ACCOUNT_PAGES.map((tab) => (
            <Toggle key={tab.url} value={tab.url}>
              {tab.icon}
              {m(tab.label)}
            </Toggle>
          ))}
        </ToggleGroup>
      </DialogHeader>
      <DialogPanel>
        {T3_CONNECT_ACCOUNT_PAGES.find((tab) => tab.url === page)?.content}
        {failed && (
          <p role="alert" className="text-sm text-destructive">
            {gt`Try again in a moment.`}
          </p>
        )}
      </DialogPanel>
      <DialogFooter>
        <Button
          variant="outline"
          disabled={busy}
          onClick={async () => {
            setFailed(false);
            setBusy(true);
            await desktopCloudOAuth.signOut().then(closeDesktopOAuthDialog, () => setFailed(true));
            setBusy(false);
          }}
        >
          <T>Sign out</T>
        </Button>
      </DialogFooter>
    </DialogPopup>
  );
}
