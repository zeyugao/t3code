import Constants from "expo-constants";
import { requireOptionalNativeModule } from "expo";
import { Linking, Platform } from "react-native";

type AndroidAgentAlert = { id: string; items: string };
type AndroidAlertReconciliation = AndroidAgentAlert & { resolved: number[] };

interface AndroidAgentNotifications {
  configure(deviceId: string, userId: string, scheme: string, ongoingEnabled: boolean): void;
  clear(): void;
  setThreadOnScreen?(path: string | null): void;
  isWindowFocused?(): boolean;
  openLiveUpdateSettings?(): boolean;
  showShowcaseActivity?(scheme: string, data: Record<string, string>): void;
  getAlerts?(accountId: string): Promise<AndroidAgentAlert[]>;
  reconcileAlerts?(accountId: string, actions: AndroidAlertReconciliation[]): Promise<void>;
  addListener?(event: "onAlertsChanged", listener: () => void): { remove(): void };
}

const native =
  Platform.OS === "android"
    ? requireOptionalNativeModule<AndroidAgentNotifications>("T3AgentNotifications")
    : null;

export const getAndroidAgentAlerts = (accountId: string) =>
  native?.getAlerts?.(accountId) ?? Promise.resolve([]);

export const reconcileAndroidAgentAlerts = (
  accountId: string,
  actions: AndroidAlertReconciliation[],
) => native?.reconcileAlerts?.(accountId, actions);

export const listenForAndroidAgentAlerts = (listener: () => void) =>
  native?.getAlerts ? native.addListener?.("onAlertsChanged", listener) : undefined;

export function supportsAndroidAgentNotifications(): boolean {
  return typeof native?.configure === "function" && typeof native?.clear === "function";
}

function appScheme(): string {
  const scheme = Constants.expoConfig?.scheme;
  return (Array.isArray(scheme) ? scheme[0] : scheme) ?? "t3code";
}

export function configureAndroidAgentNotifications(
  deviceId: string,
  userId: string,
  ongoingEnabled: boolean,
): void {
  native?.configure?.(deviceId, userId, appScheme(), ongoingEnabled);
}

export function showAndroidShowcaseAgentActivity(data: Record<string, string>): boolean {
  if (!native?.showShowcaseActivity) return false;
  native.showShowcaseActivity(appScheme(), data);
  return true;
}

export function clearAndroidAgentNotifications(): void {
  native?.clear?.();
}

export function isAndroidWindowFocused(): boolean | undefined {
  return native?.isWindowFocused?.();
}

export function setAndroidThreadOnScreen(path: string | null): void {
  native?.setThreadOnScreen?.(path);
}

export function supportsAndroidLiveUpdateSettings(): boolean {
  return Platform.OS === "android" && Number(Platform.Version) >= 36;
}

export async function openAndroidLiveUpdateSettings(): Promise<void> {
  if (!native?.openLiveUpdateSettings?.()) {
    await Linking.openSettings();
  }
}
