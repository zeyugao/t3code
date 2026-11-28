# Mobile notifications

Get push alerts, Live Activities, and home-screen widgets on iOS and Android when agents finish, fail, or need your approval or input.

## Prerequisites

- Sign in to **T3 Connect** on both your phone and host machine (direct/Tailscale connections alone do not deliver background push notifications).
- Enable **Publish agent activity** in **Settings → Sharing & access** on the host.
- Enable **Device Notifications** in **Settings → Notifications** on mobile (Android requires Android 7.0+ and Google Play services).

## Live updates and widgets

- **Live progress**: Enable **Live Activity Updates** (iOS), **Agent Live Updates** (Android 16+, check **Live Update Settings** if missing), or **Ongoing Agent Activity** (older Android). Finished results stay visible for up to 15 minutes.
- **Silent live updates (Android 8+)**: Keep **Ongoing agent activity** on and disable **Agent alerts** in Android system notification settings.
- **iOS widget**: Add the **Agent Activity** widget to your Home Screen or Lock Screen (refreshes when you open T3; marks unfinished work stale after 10 minutes).

## Avoid repeat completion alerts

In the desktop app, turn on **Settings → General → Delay phone alerts while using desktop**. It is off by default. While you are actively using a thread on desktop, ordinary completion alerts for that environment wait 30 seconds. Reading the result on a device connected through the same T3 Connect account cancels the alert; otherwise it arrives after the wait. Other environments, approval and input requests, failures, and live updates are unchanged. If a device was paired through T3 Connect before this setting was available, re-pair that environment to let the device cancel alerts. On iOS, if only a Live Activity is registered for the device, its completion alert is not delayed.

## Notes

- Ordinary alerts are muted while the mobile app is in the foreground.
- Force-stopping T3 Code in Android system Settings pauses push delivery until you reopen the app.
