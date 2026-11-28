import { useGT, useMessages, T } from "gt-react";

import { NOTIFICATION_MODE_LABELS } from "../../threadNotifications";
import { Select, SelectItem, SelectPopup, SelectTrigger, SelectValue } from "../ui/select";
import { Switch } from "../ui/switch";
import { SettingsRow } from "./settingsLayout";
import { useSearchableSetting } from "./settingsSearch";
import { useNotificationMode } from "./useNotificationMode";
import { useScopedSettings, useUpdateScopedSettings } from "./useScopedSettings";

export function MobileCompletionAlertSettings() {
  const setting = useSearchableSetting();
  const gt = useGT();
  const enabled = useScopedSettings((settings) => settings.deferMobileCompletionAlerts);
  const updateSettings = useUpdateScopedSettings();
  return (
    <SettingsRow
      {...setting("defer-mobile-completion-alerts")}
      description={<T>Skip completion alerts that are pending while you use T3 on desktop.</T>}
      control={
        <Switch
          checked={enabled}
          onCheckedChange={(checked) => updateSettings({ deferMobileCompletionAlerts: checked })}
          aria-label={gt`Skip phone alerts while using desktop`}
        />
      }
    />
  );
}

export function NotificationSettings() {
  const searchableSetting = useSearchableSetting();
  const gt = useGT();
  const m = useMessages();
  const { mode, setMode, requesting, permissionMessage } = useNotificationMode();

  return (
    <SettingsRow
      {...searchableSetting("thread-notifications")}
      description={
        permissionMessage ??
        gt`System alerts when a thread finishes, fails, or needs input or approval. Applies to this device while T3 Code is open.`
      }
      control={
        <Select
          value={mode}
          disabled={requesting}
          onValueChange={async (value) => {
            if (
              value !== "off" &&
              value !== "notifications" &&
              value !== "sound" &&
              value !== "notifications-and-sound"
            )
              return;
            await setMode(value);
          }}
        >
          <SelectTrigger size="sm" className="w-full sm:w-56" aria-label={gt`Thread notifications`}>
            <SelectValue>{m(NOTIFICATION_MODE_LABELS[mode])}</SelectValue>
          </SelectTrigger>
          <SelectPopup align="end" alignItemWithTrigger={false}>
            {Object.entries(NOTIFICATION_MODE_LABELS).map(([value, label]) => (
              <SelectItem key={value} hideIndicator value={value}>
                {m(label)}
              </SelectItem>
            ))}
          </SelectPopup>
        </Select>
      }
    />
  );
}
