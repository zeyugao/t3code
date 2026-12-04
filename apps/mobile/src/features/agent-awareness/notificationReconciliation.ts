import { managedRelaySessionAtom } from "@t3tools/client-runtime/relay";
import { RelayAgentNotificationItem, RelayAgentNotificationEvent } from "@t3tools/contracts/relay";
import { hashTelemetryId } from "@t3tools/shared/telemetryId";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";
import * as Notifications from "expo-notifications";
import { AppState, Platform } from "react-native";

import { appAtomRegistry } from "../../state/atom-registry";
import { environmentShell } from "../../state/shell";
import { environmentThreads } from "../../state/threads";
import {
  getAndroidAgentAlerts,
  listenForAndroidAgentAlerts,
  reconcileAndroidAgentAlerts,
} from "./androidNotifications";
import { detailNotificationResolved, shellNotificationResolution } from "./notificationResolution";

type NotificationMember = Pick<RelayAgentNotificationItem, "environmentId" | "threadId"> & {
  event: RelayAgentNotificationEvent;
};

const decodeIosMember = Schema.decodeUnknownOption(
  Schema.Struct({
    environmentId: RelayAgentNotificationItem.fields.environmentId,
    threadId: RelayAgentNotificationItem.fields.threadId,
    notificationEvent: RelayAgentNotificationEvent,
  }),
);
const decodeItems = Schema.decodeUnknownOption(
  Schema.fromJsonString(Schema.Array(RelayAgentNotificationItem)),
);
const accountAtom = Atom.make((get) => get(managedRelaySessionAtom)?.accountId ?? null);
const recipientHashAtom = Atom.make((get) => {
  const account = get(accountAtom);
  return account === null ? null : hashTelemetryId(account);
});

function iosMember(notification: Notifications.Notification): NotificationMember | null {
  const data = notification.request.content.data;
  const recipientHash = appAtomRegistry.get(recipientHashAtom);
  if (recipientHash === null || data?.recipientHash !== recipientHash) return null;
  const item = Option.getOrNull(decodeIosMember(data));
  return item ? { ...item, event: item.notificationEvent } : null;
}

function resolutionAtom(member: NotificationMember, readDetail: boolean) {
  const { environmentId, threadId, event } = member;
  const targetId = event.kind === "request" ? event.threadId : threadId;
  return Atom.make((get) => {
    const shell = get(environmentShell.stateValueAtom(environmentId));
    if (shell.status !== "live" || Option.isNone(shell.snapshot)) return false;
    const snapshot = shell.snapshot.value;
    const row =
      snapshot.threads.find((thread) => thread.id === targetId) ??
      snapshot.archivedThreads.find((thread) => thread.id === targetId);
    const resolution = shellNotificationResolution(event, row);
    if (resolution !== undefined || !readDetail) return resolution === true;

    const detail = get(environmentThreads.stateAtom(environmentId, targetId));
    if (!AsyncResult.isSuccess(detail)) return false;
    const projection = Option.getOrNull(detail.value.data);
    return (
      detail.value.status === "live" &&
      projection !== null &&
      (row === undefined ||
        projection.updatedAt.epochMilliseconds >= row.updatedAt.epochMilliseconds) &&
      detailNotificationResolved(event, projection)
    );
  });
}

export function isReadIosAgentNotification(notification: Notifications.Notification): boolean {
  if (Platform.OS !== "ios") return false;
  const member = iosMember(notification);
  return member !== null && appAtomRegistry.get(resolutionAtom(member, false));
}

export function installAgentNotificationReconciliation(): () => void {
  if (Platform.OS !== "ios" && Platform.OS !== "android") return () => {};

  const watched = new Map<string, { atom: Atom.Atom<boolean>; unsubscribe: () => void }>();
  // Expo emits receipt from willPresent, before iOS records the alert in the tray.
  const recentIosArrivals = new Map<
    string,
    {
      member: NotificationMember;
      expiresAt: number;
    }
  >();
  let retryPresentation: ReturnType<typeof setTimeout> | undefined;
  let stopped = false;
  let running = false;
  let queued = false;

  const reconcile = async (account: string) => {
    const current = () =>
      !stopped &&
      AppState.currentState === "active" &&
      appAtomRegistry.get(accountAtom) === account;
    const used = new Set<string>();
    const resolved = (member: NotificationMember) => {
      const key = JSON.stringify([member.environmentId, member.threadId, member.event]);
      used.add(key);
      let entry = watched.get(key);
      if (!entry) {
        const atom = resolutionAtom(member, true);
        entry = {
          atom,
          unsubscribe: appAtomRegistry.subscribe(atom, (value) => {
            if (value) schedule();
          }),
        };
        watched.set(key, entry);
      }
      return appAtomRegistry.get(entry.atom);
    };
    if (Platform.OS === "ios") {
      const presented = await Notifications.getPresentedNotificationsAsync();
      for (const notification of presented) {
        if (!current()) return;
        recentIosArrivals.delete(notification.request.identifier);
        const member = iosMember(notification);
        if (member && resolved(member)) {
          await Notifications.dismissNotificationAsync(notification.request.identifier);
        }
      }
      if (!current()) return;
      for (const [id, arrival] of recentIosArrivals) {
        if (arrival.expiresAt <= Date.now()) {
          recentIosArrivals.delete(id);
        } else if (resolved(arrival.member) && retryPresentation === undefined) {
          retryPresentation = setTimeout(() => {
            retryPresentation = undefined;
            schedule();
          }, 150);
        }
      }
    } else {
      const alerts = await getAndroidAgentAlerts(account);
      if (!current()) return;
      const actions = [];
      for (const alert of alerts) {
        const items = Option.getOrNull(decodeItems(alert.items));
        if (!items) continue;
        const indexes = items.flatMap((item, index) =>
          item.event && resolved({ ...item, event: item.event }) ? [index] : [],
        );
        if (indexes.length > 0) actions.push({ ...alert, resolved: indexes });
      }
      if (actions.length > 0) await reconcileAndroidAgentAlerts(account, actions);
    }
    if (current()) {
      for (const [key, entry] of watched) {
        if (used.has(key)) continue;
        entry.unsubscribe();
        watched.delete(key);
      }
    }
  };

  function stopWatching() {
    for (const entry of watched.values()) entry.unsubscribe();
    watched.clear();
    recentIosArrivals.clear();
    clearTimeout(retryPresentation);
    retryPresentation = undefined;
  }

  function schedule() {
    if (stopped || AppState.currentState !== "active") return;
    queued = true;
    if (running) return;
    running = true;
    void Promise.resolve()
      .then(async () => {
        while (queued && !stopped && AppState.currentState === "active") {
          queued = false;
          const account = appAtomRegistry.get(accountAtom);
          if (account !== null) await reconcile(account);
        }
      })
      .catch(() => {
        // Presentation may be unavailable while the app is transitioning. Sync or foreground retries.
      })
      .finally(() => {
        running = false;
        if (queued) schedule();
      });
  }

  const stopAccount = appAtomRegistry.subscribe(accountAtom, () => {
    stopWatching();
    schedule();
  });
  const appState = AppState.addEventListener("change", (state) => {
    if (state === "active") schedule();
    else stopWatching();
  });
  const incoming =
    Platform.OS === "ios"
      ? Notifications.addNotificationReceivedListener((notification) => {
          const member = iosMember(notification);
          if (
            member !== null &&
            AppState.currentState === "active" &&
            !isReadIosAgentNotification(notification)
          ) {
            recentIosArrivals.set(notification.request.identifier, {
              member,
              expiresAt: Date.now() + 1_000,
            });
          }
          schedule();
        })
      : listenForAndroidAgentAlerts(schedule);
  schedule();
  return () => {
    stopped = true;
    stopWatching();
    stopAccount();
    appState.remove();
    incoming?.remove();
  };
}
