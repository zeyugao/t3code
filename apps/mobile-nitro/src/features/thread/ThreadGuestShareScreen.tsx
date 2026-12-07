import { useAtomValue } from "@effect/atom-react";
import {
  canShareWithGuest,
  formatGuestShareDuration,
  guestLinkExpiresAt,
  guestShareExtendErrorMessage,
  isCurrentGuestLink,
} from "@t3tools/client-runtime/state/guest-share";
import {
  isAtomCommandInterrupted,
  runAtomCommand,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  GUEST_SHARE_DURATIONS,
  guestShareExpirationTime,
  type EnvironmentId,
  type GuestShareDuration,
  type GuestShareId,
  type ScopedThreadRef,
  type ThreadGuestShare,
} from "@t3tools/contracts";
import { msg } from "gt-i18n";
import { useState } from "react";
import { type StackNavigationProp, useNavigation, useRoute } from "nitro-ui-navigation";
import { Text, View } from "nitro-ui-renderer";

import { m as mNow, useMessages } from "../../i18n/messages.ts";
import type { DetailRoutes } from "../../routes.ts";
import { appAtomRegistry } from "../../state/registry.ts";
import { serverEnvironment } from "../../state/server.ts";
import { environmentServerConfigsAtom, useDeadlinePassed } from "../../state/threadList.ts";
import { environmentThreadDetails } from "../../state/threads.ts";
import { Button } from "../../ui/Button.tsx";
import { Icon } from "../../ui/Icon.tsx";
import { MenuOverlay } from "../../ui/MenuButton.tsx";
import { ScrollPage } from "../../ui/ScrollPage.tsx";
import { useTheme } from "../../ui/theme.ts";
import { copyText, shareUrl, showAlert } from "../../ui/uikit.ts";

const PENDING_MESSAGES_NOTICE = msg(
  "Send or dismiss pending guest messages in the thread before creating a new link.",
);
const COPY_FEEDBACK_MS = 1200;

type CreateState =
  | { readonly status: "idle" }
  | { readonly status: "creating" }
  | { readonly status: "created"; readonly url: string; readonly share: ThreadGuestShare }
  | { readonly status: "failed"; readonly message: string };

/** apps/mobile's useCanShareWithGuest: may create links here, with the Guest links beta on. */
export function useCanShareWithGuest(environmentId: EnvironmentId): boolean {
  const permitted = useAtomValue(serverEnvironment.createGuestShare.permissionAtom(environmentId));
  return useAtomValue(environmentServerConfigsAtom, (configs) =>
    canShareWithGuest(permitted, configs.get(environmentId)),
  );
}

export function ThreadGuestShareScreen() {
  const { environmentId, threadId, extendShareId } = useRoute()
    .params as DetailRoutes["ThreadGuestShare"];
  const [threadRef] = useState<ScopedThreadRef>(() => ({ environmentId, threadId }));
  return extendShareId === undefined ? (
    <CreateGuestLink threadRef={threadRef} />
  ) : (
    <ExtendGuestLink threadRef={threadRef} shareId={extendShareId} />
  );
}

function CreateGuestLink({ threadRef }: { readonly threadRef: ScopedThreadRef }) {
  const theme = useTheme();
  const m = useMessages();
  const { environmentId, threadId } = threadRef;
  // Read the share as the detail has it; from the thread list the detail loads only now.
  const thread = useAtomValue(environmentThreadDetails.threadAtom(threadRef));
  const threadDeleted = useAtomValue(
    environmentThreadDetails.statusAtom(threadRef),
    (status) => status === "deleted",
  );
  const threadLoadError = useAtomValue(environmentThreadDetails.errorAtom(threadRef));
  const guestShare = thread?.projection.thread.guestShare ?? null;
  const shareExpired = useDeadlinePassed(
    guestShare === null ? null : Date.parse(guestShare.expiresAt),
  );
  const activeShare = shareExpired ? null : guestShare;
  const reusable = activeShare?.reusable === true;
  const hasPendingMessages =
    !reusable && (guestShare?.messages.some((message) => message.status === "pending") ?? false);
  const canCreate = useAtomValue(serverEnvironment.createGuestShare.permissionAtom(environmentId));
  const [state, setState] = useState<CreateState>({ status: "idle" });
  const [duration, setDuration] = useState<GuestShareDuration>(1);
  const [copiedAt, setCopiedAt] = useState<number | null>(null);
  const copyEnded = useDeadlinePassed(copiedAt === null ? null : copiedAt + COPY_FEEDBACK_MS);
  const copied = copiedAt !== null && !copyEnded;
  const creating = state.status === "creating";
  const threadLoaded = thread !== null;
  const status = !threadLoaded
    ? threadDeleted
      ? m(msg("This thread was deleted."))
      : (threadLoadError ?? m(msg("Checking for an active link…")))
    : activeShare === null
      ? null
      : reusable
        ? m(msg("Guest link active"))
        : activeShare.guestName !== null
          ? m(msg`${{ name: activeShare.guestName }} is a guest. A new link ends their access.`)
          : m(msg("A guest link is active. A new link ends the current one."));

  const create = async () => {
    if (creating) return;
    if (hasPendingMessages) {
      void showAlert(m(msg("Guest messages are waiting")), m(PENDING_MESSAGES_NOTICE));
      return;
    }
    setState({ status: "creating" });
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.createGuestShare,
      {
        environmentId,
        input: reusable
          ? { threadId, existingShareId: activeShare.id }
          : { threadId, reusable: true, duration },
      },
      { reportFailure: false },
    );
    if (result._tag === "Success") {
      setState({ status: "created", url: result.value.url, share: result.value.share });
      return;
    }
    if (isAtomCommandInterrupted(result)) {
      setState({ status: "idle" });
      return;
    }
    const error = squashAtomCommandFailure(result);
    setState({
      status: "failed",
      message: error instanceof Error ? error.message : mNow(msg("Could not create a guest link.")),
    });
  };

  const createdExpired = useDeadlinePassed(
    state.status === "created" ? guestLinkExpiresAt(state.share, guestShare) : null,
  );
  const createdLink =
    state.status === "created" &&
    !createdExpired &&
    !threadDeleted &&
    isCurrentGuestLink(state.share, thread?.projection.thread ?? null)
      ? state
      : null;

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <ScrollPage gap={20} paddingTop={16} paddingBottom={24} paddingHorizontal={20}>
        {createdLink !== null ? (
          <>
            <View key="link" layout={{ gap: 8 }}>
              <View
                layout={{ padding: 14, borderWidth: 1 }}
                style={{
                  background: theme.inputBackground,
                  borderColor: theme.inputBorder,
                  cornerRadius: 16,
                }}
              >
                <Text fontSize={14} color={theme.foreground} numberOfLines={3}>
                  {createdLink.url}
                </Text>
              </View>
              <Text fontSize={12} color={theme.muted} layout={{ paddingLeft: 4 }}>
                {createdLink.share.reusable === true
                  ? m(msg("Anyone with the link can join."))
                  : m(msg("Send it to one person. It works once and expires in 24 hours."))}
              </Text>
            </View>
            <View key="actions" layout={{ flexDirection: "row", gap: 12 }}>
              <View layout={{ flex: 1 }}>
                <Button
                  label={copied ? m(msg("Copied")) : m(msg("Copy"))}
                  icon={copied ? "checkmark" : "doc.on.doc"}
                  fullWidth
                  onPress={() => {
                    copyText(createdLink.url);
                    setCopiedAt(Date.now());
                  }}
                />
              </View>
              <View layout={{ flex: 1 }}>
                <Button
                  label={m(msg("Share"))}
                  icon="square.and.arrow.up"
                  tone="primary"
                  fullWidth
                  onPress={() => shareUrl(createdLink.url)}
                />
              </View>
            </View>
          </>
        ) : (
          <>
            <View key="about" layout={{ flexDirection: "row", gap: 12 }}>
              <View
                layout={{
                  width: 40,
                  height: 40,
                  alignItems: "center",
                  justifyContent: "center",
                  borderWidth: 1,
                }}
                style={{ background: theme.card, borderColor: theme.border, cornerRadius: 20 }}
              >
                <Icon name="person.badge.plus" size={18} color={theme.foreground} />
              </View>
              <Text fontSize={14} color={theme.secondary} numberOfLines={0} layout={{ flex: 1 }}>
                {m(
                  msg(
                    "Guests can see the thread, including command output and agent reasoning. Each guest message needs your approval.",
                  ),
                )}
              </Text>
            </View>
            <View key="status" layout={{ gap: 6 }}>
              {status !== null ? (
                <Text
                  fontSize={14}
                  color={threadLoaded ? theme.foreground : theme.muted}
                  numberOfLines={0}
                >
                  {status}
                </Text>
              ) : null}
              {threadLoaded && !reusable ? (
                <GuestShareDurationSelect
                  label={m(msg("Expires after"))}
                  value={duration}
                  onChange={setDuration}
                  disabled={creating}
                />
              ) : null}
              {hasPendingMessages ? (
                <Text fontSize={14} color={theme.muted} numberOfLines={0}>
                  {m(PENDING_MESSAGES_NOTICE)}
                </Text>
              ) : null}
              {state.status === "failed" ? (
                <Text fontSize={14} color={theme.danger} numberOfLines={0}>
                  {state.message}
                </Text>
              ) : null}
            </View>
            <Button
              key="create"
              label={
                creating
                  ? m(msg("Creating link…"))
                  : state.status === "failed"
                    ? m(msg("Try again"))
                    : reusable
                      ? m(msg("Show link"))
                      : activeShare !== null
                        ? m(msg("Create new link"))
                        : m(msg("Create link"))
              }
              tone="primary"
              fullWidth
              disabled={creating || !canCreate || !threadLoaded || hasPendingMessages}
              onPress={() => void create()}
            />
          </>
        )}
      </ScrollPage>
    </View>
  );
}

function ExtendGuestLink(props: {
  readonly threadRef: ScopedThreadRef;
  readonly shareId: GuestShareId;
}) {
  const { environmentId, threadId } = props.threadRef;
  const navigation = useNavigation<StackNavigationProp<DetailRoutes>>();
  const m = useMessages();
  const theme = useTheme();
  const share = useAtomValue(
    environmentThreadDetails.threadAtom(props.threadRef),
    (detail) => detail?.projection.thread.guestShare ?? null,
  );
  const canExtend = useAtomValue(serverEnvironment.extendGuestShare.permissionAtom(environmentId));
  const deadline = share === null ? null : guestShareExpirationTime(share.expiresAt);
  const expired = useDeadlinePassed(deadline);
  const active =
    share?.id === props.shareId && share.reusable === true && deadline !== null && !expired;
  const [duration, setDuration] = useState<GuestShareDuration>(1);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const extend = async () => {
    if (saving || !canExtend || !active) return;
    setSaving(true);
    setError(null);
    const result = await runAtomCommand(
      appAtomRegistry,
      serverEnvironment.extendGuestShare,
      { environmentId, input: { threadId, shareId: props.shareId, duration } },
      { reportFailure: false },
    );
    setSaving(false);
    if (result._tag === "Success") {
      if (navigation.isFocused()) navigation.goBack();
    } else if (!isAtomCommandInterrupted(result)) {
      setError(guestShareExtendErrorMessage(squashAtomCommandFailure(result), m));
    }
  };

  return (
    <View layout={{ flex: 1 }} style={{ background: theme.screen }}>
      <ScrollPage gap={16} paddingTop={16} paddingBottom={24} paddingHorizontal={20}>
        <GuestShareDurationSelect
          key="duration"
          label={m(msg("Extend by"))}
          value={duration}
          onChange={(value) => {
            setDuration(value);
            setError(null);
          }}
          disabled={saving || !active || !canExtend}
        />
        {error !== null || !active ? (
          <Text key="error" fontSize={14} color={theme.danger}>
            {error ??
              (share?.id === props.shareId && deadline === null
                ? m(msg("Never expires"))
                : m(msg("This guest link is no longer active.")))}
          </Text>
        ) : null}
        <Button
          key="extend"
          label={m(msg("Extend"))}
          tone="primary"
          fullWidth
          disabled={saving || !active || !canExtend}
          onPress={() => void extend()}
        />
      </ScrollPage>
    </View>
  );
}

function GuestShareDurationSelect(props: {
  readonly label: string;
  readonly value: GuestShareDuration;
  readonly onChange: (duration: GuestShareDuration) => void;
  readonly disabled: boolean;
}) {
  const theme = useTheme();
  const m = useMessages();
  const selected = formatGuestShareDuration(props.value, m);
  return (
    <View layout={{ gap: 6 }}>
      <Text fontSize={14} color={theme.foreground}>
        {props.label}
      </Text>
      <View
        layout={{
          flexDirection: "row",
          alignItems: "center",
          gap: 8,
          minHeight: 48,
          paddingLeft: 14,
          paddingRight: 14,
          borderWidth: 1,
        }}
        style={{
          background: theme.inputBackground,
          borderColor: theme.inputBorder,
          cornerRadius: 16,
        }}
      >
        <Text fontSize={16} color={theme.foreground} layout={{ flex: 1 }}>
          {selected}
        </Text>
        <Icon name="chevron.down" size={14} color={theme.chevron} />
        {!props.disabled ? (
          <MenuOverlay
            accessibilityTitle={`${props.label}, ${selected}`}
            items={GUEST_SHARE_DURATIONS.map((value) => ({
              id: String(value),
              title: formatGuestShareDuration(value, m),
              group: "",
              on: value === props.value,
            }))}
            onSelect={(id) => {
              const value = GUEST_SHARE_DURATIONS.find((duration) => String(duration) === id);
              if (value !== undefined) props.onChange(value);
            }}
          />
        ) : null}
      </View>
    </View>
  );
}
