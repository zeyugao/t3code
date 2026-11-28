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

In the desktop app, turn on **Settings → General → Delay phone alerts while using desktop**. Ordinary completion alerts wait while a T3 desktop window is in the foreground and you're using it, across environments linked to the same T3 Connect account. Reading a result cancels its pending alert. Unread alerts can arrive after desktop activity expires, as long as the completion is still current. Approval and input requests, failures, and live updates continue during the wait. An older T3 Connect pairing may need to be renewed to report that you've read a result.

## Notes

- Ordinary alerts are muted while the mobile app is in the foreground.
- Force-stopping T3 Code in Android system Settings pauses push delivery until you reopen the app.
