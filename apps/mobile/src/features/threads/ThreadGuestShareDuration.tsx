import { formatGuestShareDuration } from "@t3tools/client-runtime/state/guest-share";
import { GUEST_SHARE_DURATIONS, type GuestShareDuration } from "@t3tools/contracts/guestShare";
import { useMessages } from "gt-react-native";
import { View } from "react-native";

import { SymbolView } from "../../components/ui/AppSymbol";
import { AppText as Text } from "../../components/ui/AppText";
import { Menu } from "../../components/ui/Menu";

export function ThreadGuestShareDuration(props: {
  readonly label: string;
  readonly value: GuestShareDuration;
  readonly onChange: (duration: GuestShareDuration) => void;
  readonly disabled: boolean;
}) {
  const m = useMessages();
  const selected = formatGuestShareDuration(props.value, m);
  return (
    <View className="gap-1.5">
      <Text className="text-sm text-foreground">{props.label}</Text>
      <Menu
        accessible
        accessibilityRole="button"
        accessibilityLabel={`${props.label}, ${selected}`}
        actions={
          props.disabled
            ? []
            : GUEST_SHARE_DURATIONS.map((value) => ({
                id: String(value),
                title: formatGuestShareDuration(value, m),
                state: value === props.value ? "on" : "off",
              }))
        }
        onPressAction={({ nativeEvent }) => {
          const value = GUEST_SHARE_DURATIONS.find(
            (duration) => String(duration) === nativeEvent.event,
          );
          if (!props.disabled && value !== undefined) props.onChange(value);
        }}
      >
        <View className="min-h-[48px] flex-row items-center justify-between gap-2 rounded-2xl border border-input-border bg-input px-3.5 py-2">
          <Text className="min-w-0 flex-1 text-base text-foreground">{selected}</Text>
          <SymbolView name="chevron.down" size={14} tintColorClassName="accent-foreground-muted" />
        </View>
      </Menu>
    </View>
  );
}
