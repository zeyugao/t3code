import { expect, it } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import { render } from "../../../test/render";
import { __setClientSettingsForTests, getClientSettings } from "../../hooks/useSettings";
import { MobileCompletionAlertSettings } from "./NotificationSettings";
import { SettingsScopeProvider } from "./SettingsScopeContext";

it("opts in to delayed completions on this desktop and can turn them off again", async () => {
  const previous = getClientSettings();
  using cleanup = new DisposableStack();
  cleanup.defer(() => __setClientSettingsForTests(previous));
  __setClientSettingsForTests({ ...previous, deferMobileCompletionAlerts: false });

  await using screen = await render(
    <SettingsScopeProvider search={{}} onChange={() => {}}>
      <MobileCompletionAlertSettings />
    </SettingsScopeProvider>,
  );
  const toggle = screen.getByRole("switch", { name: "Delay phone alerts while using desktop" });
  await expect.element(toggle).not.toBeChecked();
  (toggle.element() as HTMLElement).focus();
  await userEvent.keyboard(" ");
  await expect.element(toggle).toBeChecked();
  expect(getClientSettings().deferMobileCompletionAlerts).toBe(true);
  await userEvent.keyboard(" ");
  await expect.element(toggle).not.toBeChecked();
  expect(getClientSettings().deferMobileCompletionAlerts).toBe(false);
});
