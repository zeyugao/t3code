import { Platform, type ColorValue } from "react-native";
import { perfProbe } from "../../features/development/perf-probe-hooks";
import { Toolbar } from "./Toolbar";

import type { AppBarMenu, AppBarMenuItem } from "./AppBar.types";

function renderMenuItems(items: ReadonlyArray<AppBarMenuItem>) {
  const probe = perfProbe;
  return items.map((item) =>
    "items" in item ? (
      <Toolbar.Menu key={item.id} title={item.title} icon={item.icon} inline={item.inline}>
        {renderMenuItems(item.items)}
      </Toolbar.Menu>
    ) : (
      <Toolbar.MenuAction
        key={item.id}
        icon={item.icon}
        subtitle={item.subtitle}
        disabled={item.disabled}
        destructive={item.destructive}
        isOn={item.selected}
        onPress={
          probe
            ? () => {
                probe.menuAction();
                item.onPress();
              }
            : item.onPress
        }
      >
        {item.title}
      </Toolbar.MenuAction>
    ),
  );
}

export function createNativeHeaderMenu(
  menu: AppBarMenu & { readonly moreActionsBadge?: string; readonly tintColor?: ColorValue },
) {
  return (
    <Toolbar.Menu
      key={menu.title}
      axisBehavior={menu.axisBehavior}
      title={menu.title}
      accessibilityLabel={
        menu.moreActionsBadge ? `${menu.title}, ${menu.moreActionsBadge}` : menu.title
      }
      tintColor={menu.tintColor}
      icon={
        menu.moreActionsBadge
          ? Number.parseInt(String(Platform.Version), 10) >= 26
            ? "ellipsis.circle.badge"
            : "ellipsis.circle.fill"
          : typeof menu.icon === "string"
            ? menu.icon
            : menu.icon.ios
      }
      separateBackground={menu.separateBackground ?? true}
    >
      {menu.status ? <Toolbar.Label>{menu.status}</Toolbar.Label> : null}
      {renderMenuItems(menu.items)}
    </Toolbar.Menu>
  );
}
