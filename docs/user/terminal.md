# Terminal

T3 Code includes integrated terminals running on the environment's host machine, with persistent scrollback across reconnects.

## Choose a shell

Set `T3CODE_TERMINAL_SHELL` in the T3 server's environment to an executable name or full path (no quotes or arguments) to override the platform default shell for new terminals. This does not affect agent commands or project setup/settle scripts.

Example for Git Bash on Windows (PowerShell, then fully quit and reopen T3 Code):

```powershell
[Environment]::SetEnvironmentVariable('T3CODE_TERMINAL_SHELL', 'C:\Program Files\Git\bin\bash.exe', 'User')
```

> Note: Use `bin\bash.exe`, not `git-bash.exe`. Remove with `$null` to restore the default.

## Scrollback and navigation

Each terminal retains up to **5,000 lines** and **8 MiB** of scrollback on the server.

| Action                     | macOS                              | Windows / Linux                              |
| -------------------------- | ---------------------------------- | -------------------------------------------- |
| Scroll page up/down        | `Shift+PageUp` / `Shift+PageDown`  | `Shift+PageUp` / `Shift+PageDown`            |
| Jump to start / latest     | `Cmd+Shift+Home` / `Cmd+Shift+End` | `Ctrl+Shift+Home` / `Ctrl+Shift+End`         |
| Select all retained output | `Cmd+A`                            | `Ctrl+Shift+A` (`Ctrl+A` stays shell home)   |
| Paste                      | `Cmd+V`                            | `Ctrl+V` on Windows, `Ctrl+Shift+V` on Linux |
| Next / previous terminal   | `Cmd+Shift+]` / `Cmd+Shift+[`      | `Ctrl+Alt+]` / `Ctrl+Alt+[`                  |

In the desktop terminal, hold `Cmd` on macOS or `Ctrl` on Windows and Linux while clicking a URL or file path to open it.

On iOS/iPadOS, long-press the terminal to paste or choose **Select Text**.

In the mobile terminal, double-tap the output to send `Tab`, or drag the arrow key in the direction you want to move. Tap a modifier to apply it to the next keystroke. On iOS, use Command with Left or Right to move to the beginning or end of the shell command line.

Typing or pasting while reading scrollback takes you back to the live cursor. Incoming output keeps your place in scrollback.

## fish shell

T3 Code launches `fish` with `no-query-term` to avoid startup delays, which overrides universal `fish_features`. To keep custom flags or re-enable `query-term`, export `fish_features` in the environment that launches T3 Code.
