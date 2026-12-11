import { T, useGT, useMessages } from "gt-react";
import { useState } from "react";

import { desktopCloudOAuth, useDesktopCloudOAuth } from "../../cloud/desktopCloudOAuth";
import { Button } from "../ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "../ui/dialog";
import {
  closeDesktopOAuthDialog,
  openDesktopAccount,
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
      {dialog?.type === "signIn" && !account ? (
        <SignIn />
      ) : dialog && account ? (
        <Account page={dialog.type === "account" ? dialog.page : "t3-connect"} />
      ) : null}
    </Dialog>
  );
}

function SignIn() {
  const { prompt, signingIn } = useDesktopCloudOAuth();
  const gt = useGT();
  const [failed, setFailed] = useState(false);
  return (
    <DialogContent>
      <DialogHeader>
        <DialogTitle>
          <T>Sign in to T3 Connect</T>
        </DialogTitle>
      </DialogHeader>
      {prompt && (
        <div className="space-y-2">
          <p className="font-mono text-lg font-semibold">{prompt.code}</p>
          <p className="break-all text-sm text-muted-foreground">{prompt.verificationUrl}</p>
        </div>
      )}
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {gt`Try again in a moment.`}
        </p>
      )}
      <DialogFooter>
        {prompt ? (
          <Button
            onClick={() => {
              void window.desktopBridge!.openExternal(prompt.url).then(
                (opened) => setFailed(!opened),
                () => setFailed(true),
              );
            }}
          >
            <T>Open in browser</T>
          </Button>
        ) : (
          <Button
            disabled={signingIn}
            onClick={() => {
              setFailed(false);
              void desktopCloudOAuth.signIn().catch(() => setFailed(true));
            }}
          >
            <T>Sign in</T>
          </Button>
        )}
      </DialogFooter>
    </DialogContent>
  );
}

function Account({ page }: { readonly page: (typeof T3_CONNECT_ACCOUNT_PAGES)[number]["url"] }) {
  const m = useMessages();
  const gt = useGT();
  const { account } = useDesktopCloudOAuth();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  return (
    <DialogContent className="flex max-h-[85dvh] flex-col sm:max-w-2xl">
      <DialogHeader>
        <DialogTitle>T3 Connect</DialogTitle>
        {account?.email && <DialogDescription>{account.email}</DialogDescription>}
      </DialogHeader>
      <div className="flex flex-wrap gap-1">
        {T3_CONNECT_ACCOUNT_PAGES.map((tab) => (
          <Button
            key={tab.url}
            aria-pressed={page === tab.url}
            variant={page === tab.url ? "secondary" : "ghost"}
            size="sm"
            onClick={() => openDesktopAccount(tab.url)}
          >
            {tab.icon}
            {m(tab.label)}
          </Button>
        ))}
      </div>
      <div className="min-h-0 overflow-y-auto">
        {T3_CONNECT_ACCOUNT_PAGES.find((tab) => tab.url === page)?.content}
      </div>
      {failed && (
        <p role="alert" className="text-sm text-destructive">
          {gt`Try again in a moment.`}
        </p>
      )}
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
    </DialogContent>
  );
}
