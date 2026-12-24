# seb-linux — LSEB Application

Linux-dedicated Electron application for **LSEB (Linux Totally Safe Exam Browser)**.

## Build & Run

```bash
cd seb-linux
bun install
bun run dev
# or build and start:
bun start -- /path/to/config.seb
```

## Packaging (Linux)

```bash
bun run build:appimage   # dist/LSEB-v<version>.AppImage
bun run build:deb        # dist/LSEB-v<version>.deb
bun run build:linux      # AppImage, deb, rpm, tar.gz
bun test                 # unit test suite
bun run typecheck        # TypeScript strict check
```

## Features

- Parse `.seb` configuration files (XML plist, gzipped XML, and binary `plnd` format)
- Compute Browser Exam Key (HMAC-SHA256) and Config Key (SHA-256)
- Inject `X-SafeExamBrowser-RequestHash` and `X-SafeExamBrowser-ConfigKeyHash` per request
- Windows client agent spoofing on Linux:
  - HTTP `User-Agent`, `Sec-CH-UA`, `Sec-CH-UA-Platform: "Windows"`, `Sec-CH-UA-Mobile: ?0`
  - SEB Server handshake `seb_os_name` (`Windows 10 Pro`) and `seb_version` (`3.6.0.517`)
  - Main-world JS overrides for `navigator.platform` (`"Win32"`) and `navigator.userAgentData` (`platform: "Windows"`)
- Persistent browser session and cookies across restarts (SSO sessions stay signed in)
- Fullscreen kiosk lockdown during active exams with anti-close protection
- Multi-monitor detection and secondary-display fullscreen blackout (`allowedDisplaysMaxNumber`, `allowDisplayMirroring`)
- Focus-loss re-focus and exam-hiding warning overlay
- Shortcut blocking (DevTools, `Alt+Tab`, `Alt+F4`, `Super`, `F11`, `PrintScreen`, print, save/open, restricted reload/back-forward/clipboard)
- Canonical SEB `URLFilterRules` (block-first, allow-second, default-block; simplified wildcards and regex)
- Download blocking (`allowDownloads` / `allowDownUploads`), popup containment, `quitURL` / `quitURLConfirm`, and content protection (`setContentProtection`)
- SEB Server discovery, OAuth2 handshake, periodic ping, `SEB_QUIT`, and `SEB_FORCE_LOCK_SCREEN` UI

## Supported SEB Configuration Keys

| Key | Description |
|---|---|
| `startURL` / `startURLs` | Exam start page URL |
| `hashedQuitPassword` / `quitPassword` | SHA-256 hashed quit/unlock password |
| `allowQuit` | Allow quitting without password |
| `quitURL` / `quitURLConfirm` | URL that ends the exam session (with optional confirmation) |
| `allowedDisplaysMaxNumber` | Maximum permitted displays (default `1`) |
| `allowDisplayMirroring` | Permit mirrored displays sharing primary bounds (default `false`) |
| `URLFilterEnable` / `URLFilterEnableContentFilter` / `URLFilterRules` | Allow/block URL filtering |
| `browserWindowAllowReload` / `showReloadButton` | Page reload permission and toolbar button visibility |
| `allowBrowsingBackForward` | Back/forward navigation permission (default `false`) |
| `allowDownUploads` / `allowDownloads` / `allowUploads` | File download/upload permissions (default `false`) |
| `allowPrint` | Printing permission (default `false`) |
| `blockPopUpWindows` / `newBrowserWindowByLinkPolicy` | Popup and new-window link handling |
| `enablePrintScreen` / `allowScreenSharing` | Screen capture / content protection policy |
| `clipboardPolicy` | `0` allow, `1` block, `2` isolated (default `isolated`) |
| `browserUserAgent*` | Optional custom User-Agent override |
| `examKeySalt` | Salt for Browser Exam Key |
| `sebServerURL` / `sebServerConfiguration` | SEB Server connection and OAuth2 credentials |

## Architecture

```
seb-linux/
  scripts/
    build.ts                  - Bun + Vite production bundler
    dev.ts                    - Vite HMR + Electron main auto-reload dev runner
  src/
    main/
      index.ts                - Electron main process, kiosk lockdown, display blockers, SEB headers
      appState.ts             - Singleton session state
      configParser.ts         - .seb file parser (XML plist + binary plnd)
      crypto.ts               - SHA-256, HMAC-SHA256, Config Key computation
      lockdown.ts             - Pure URL filter, display violation, quitURL, and shortcut rules
      serverClient.ts         - SEB Server discovery, OAuth2, handshake, ping
      session.ts              - SEB session settings extraction and key computation
    preload/
      index.ts                - Context bridge for shell renderer
      spoof.ts                - Main-world Windows navigator spoof preload for exam views
    renderer/
      App.tsx                 - React + Tailwind CSS shell UI
      components/             - Toolbar, JoinCard, Taskbar, QuitModal, LockOverlay
    shared/
      types.ts                - Shared TypeScript interfaces
      windowsSpoof.ts         - Windows UA/client-hint constants and JS spoof generator
  test/
    seb.test.ts               - Unit tests (crypto, parser, session, lockdown, spoofing)
```

## Known Limitations

- Server-delivered encrypted exam configs (`pswd`/`pwcc`/`pkhs`/`phsk`) are not supported yet; plain XML and `plnd` configs work.
- On Wayland compositors, global compositor keybindings (such as `Super` or `Alt+Tab`) cannot be grabbed by client applications; LSEB mitigates this via kiosk mode, `alwaysOnTop`, forced re-focus, clipboard clearing, and hiding the exam behind a focus-lost overlay until focus returns.
- Hardware acceleration is disabled by default on Linux to prevent Wayland/Vulkan fullscreen blackouts (override with `SEB_ENABLE_HW_ACCEL=1`).
- Process monitoring, VM detection, and native screen-proctoring streams are not implemented.
