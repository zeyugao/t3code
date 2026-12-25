# Overkite Code releases

Overkite Code is the `zeyugao/t3code` fork of `pingdotgg/t3code`. The fork publishes its own macOS desktop and CLI binaries on [GitHub Releases](https://github.com/zeyugao/t3code/releases) and its iOS beta through TestFlight. It does not publish to npm, the public App Store, or Google Play. The upstream release runbook does not apply to the fork.

## Choose a version and release

Keep the upstream `X.Y.Z` version that the fork build is based on. Append `-build.N`, starting at `1` for each upstream version and incrementing `N` for fork-only changes. For example, an upstream `0.1.12` base ships as `v0.1.12-build.1`, then `v0.1.12-build.2`. When you adopt a new upstream base, start its build count at `1`. Do not increment the upstream patch version to ship a fork fix, and do not move a published tag.

Use `-build.N`, not `+build.N`: SemVer ignores `+` metadata when comparing versions, so successive builds would not be offered as desktop updates. The fork publishes these tags as normal GitHub Releases despite the SemVer suffix.

Push the release commit to the fork's `main` first. Then push one new tag for that commit, before `main` moves on:

```sh
git fetch origin main
git tag -a v0.1.12-build.1 -m "Overkite Code 0.1.12-build.1" origin/main
git push origin refs/tags/v0.1.12-build.1
```

Pushing the tag deploys everything from that commit. It starts two independent workflows, each of which dispatches its real run on `main`:

- [Release Overkite Code desktop and CLI](../../.github/workflows/overkite-release.yml) signs and notarizes the Apple Silicon desktop app, smoke-tests the macOS arm64 and Linux x64/arm64 CLI archives, deploys both [Cloudflare Workers](#cloudflare-workers), and publishes the installers, Electron update metadata, and CLI archives with checksums in one GitHub Release.
- [Overkite Code TestFlight](../../.github/workflows/overkite-testflight.yml) builds iOS on the self-hosted Mac, uploads the IPA directly to App Store Connect, and assigns the processed build to **Internal Testers**. iOS keeps the upstream marketing version, and EAS increments its build number independently. If the upload fails, dispatch **Overkite Code TestFlight** on `main` with the same `tag` input. Processing and assignment share a 60-minute limit. If Apple cannot yet find a processed build during assignment, retries back off from 15 seconds to five minutes, then continue every five minutes. If assignment still fails, rerun the failed job to reuse the uploaded build.

A push to `main` alone or a plain upstream `vX.Y.Z` tag starts neither workflow. For a dry run, manually dispatch **Release Overkite Code desktop and CLI** on `main` with `version=0.1.12-build.1` (no `v`) and `publish=false`. Download its Actions artifacts to verify the build without changing the update feed or submitting to TestFlight. A manual run with `publish=true` uses the tagged source if the tag already exists. For a new version it creates the tag when it publishes the GitHub Release and then dispatches TestFlight explicitly.

### Cloudflare Workers

A tag push deploys both production Workers. After notarization, the workflow deploys Relay, checks the database, then deploys the hosted web app. A failed deployment stops the GitHub Release; rerun the failed jobs to continue. The Workers deploy from `main`, so the workflow rejects a tag that does not point to the current `main` commit.

Manual runs leave the Workers unchanged unless **publish** and **deploy_workers** are both checked. To release an older commit, dispatch **Release Overkite Code desktop and CLI** on `main` with its existing tag, **publish** checked, and **deploy_workers** unchecked. To deploy either Worker independently, use the manual workflows below.

## Install and update

Install the desktop DMG from the fork's GitHub Release. For the first CLI install on Apple Silicon macOS or Linux, point the installer at the fork:

```sh
curl -fsSL https://raw.githubusercontent.com/zeyugao/t3code/main/scripts/install.sh |
  T3CODE_RELEASE_REPOSITORY=zeyugao/t3code sh
```

Set `T3CODE_VERSION=0.1.12-build.1` on `sh` to select an exact published build. After installing the fork CLI, use `t3 update` for subsequent releases. The fork's desktop and packaged CLI both update from `zeyugao/t3code`. Do not use `npx t3`, `npm install t3`, or the upstream installer defaults: those install upstream binaries, not Overkite.

A legacy install without a suffix sorts above `-build.N` on the same base (`0.1.12` is newer than `0.1.12-build.1` in SemVer). Use a higher upstream base for a normal automatic upgrade from those installs, or install the new build explicitly if staying on the same base.

## Deployment configuration

- **Desktop and CLI:** The GitHub `desktop-release` environment allows `main` for manual builds and version tags for releases. Set `CLERK_PUBLISHABLE_KEY` and `CLERK_CLI_OAUTH_CLIENT_ID`. The macOS bundle ID is `me.elsanna.t3code.desktop`. Sign with a Developer ID Application certificate and its matching Associated Domains profile via `CSC_LINK` (base64 PKCS#12), `CSC_KEY_PASSWORD`, and `MACOS_PROVISIONING_PROFILE` (base64).
- **App Store Connect:** macOS notarization and iOS submission use the same Team API key through `ASC_API_KEY_ID`, `ASC_API_ISSUER_ID`, and `ASC_API_PRIVATE_KEY` in the GitHub `testflight` environment. Allow `main` for manual releases and iOS builds, and `v*` tags for macOS notarization. See [Overkite Code TestFlight](../../apps/mobile/README.md#overkite-code-testflight) for iOS project and submission settings.
- **Relay:** [Deploy Overkite Relay](../../.github/workflows/overkite-relay.yml) can also run manually on `main`. It applies [the fork's Postgres migrations](../../infra/relay/README.md#existing-postgres), deploys the production Worker to `t3-relay.elsanna.me`, and checks `/health`.
- **Hosted web:** [Deploy Overkite Web](../../.github/workflows/overkite-web.yml) can also run manually on `main`. It builds the web app with the `production` environment's Clerk variables and deploys the `overkite-code-web` Worker to `t3.elsanna.me`. Desktop and mobile sign-in open its `/connect` page, so deploy it before shipping clients that change that flow.

### Mac runner

Signing and notarization use separate GitHub environments. The signing Mac uploads `signed-mac-arm64` to Actions and keeps the latest run's signed app and CLI archives under `~/Library/Caches/Overkite/signed-mac-arm64` for retries. Notarization reuses the local copies only when both match the signing job's SHA-256 checksums. Switching runners or clearing this cache falls back to the Actions artifact.

The repository Actions policy allows `push` and `workflow_dispatch` across all workflows. Keep it active while a persistent runner is attached to this public fork. Desktop signing, notarization, native analysis on `main`, and TestFlight default to `overkite-lingyi-air`. To move these jobs to another Mac, set `OVERKITE_MAC_CI_RUNNER` for desktop and analysis and `OVERKITE_IOS_RUNNER` for TestFlight. Restrict release tags to trusted code. Pull requests must never run on the signing Mac. When dispatching TestFlight for an older tag, select **hosted_runner** if the tag predates self-hosted support.

The runner needs Xcode 27 and the iOS SDK via `DEVELOPER_DIR`, the Apple WWDR G3 intermediate certificate, CocoaPods, fastlane, ccache, SwiftLint, ktlint, and detekt. Use a dedicated standard account. The desktop build installs Rust in that account and uses a temporary signing keychain. iOS dependency downloads and the bounded compiler cache stay in that account's home directory. The EAS build directory, IPA, and upload credentials use per-job temporary storage. A FileVault reboot requires an unlock before the runner comes back online.
