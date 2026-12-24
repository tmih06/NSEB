# LSEB — Linux Totally Safe Exam Browser

**LSEB (Linux Totally Safe Exam Browser)** is a Linux-dedicated, lockdown-enforced Safe Exam Browser built with Electron, React, TypeScript, and Bun.

Originally forked from NSEB (which patched SEB to enable window switching and cheating plugins), LSEB removes all cheating tools, bypasses, and Windows/macOS targets to restore genuine Safe Exam Browser lockdown behavior on Linux — while intentionally retaining **Windows User-Agent and platform spoofing** so Linux students can take exams on LMS/exam portals that only allow Windows SEB clients.

## Features

### Exam Lockdown
- **Kiosk & Anti-Close Enforcement** — engages fullscreen kiosk mode (`alwaysOnTop`, visible on all workspaces, non-resizable/non-minimizable) as soon as an exam session begins, and prevents closing the window via `Alt+F4` or window-manager close until authorized by the quit password, `quitURL`, `allowQuit`, or SEB Server `SEB_QUIT`.
- **Multi-Monitor Protection** — enforces `allowedDisplaysMaxNumber` (default `1`) and `allowDisplayMirroring` both on exam start and live when displays are plugged/unplugged. Extra displays are blacked out with fullscreen blocker windows and exam access is paused until external monitors are disconnected.
- **Window-Switch & Focus-Loss Protection** — intercepts escape, window-management, DevTools, print, and screenshot shortcuts, clears the clipboard on focus boundaries (per `clipboardPolicy`), aggressively re-focuses the exam window, and hides exam content behind a warning overlay whenever focus leaves the browser until focus returns.
- **Browser & Navigation Restrictions** — disables DevTools and right-click context menus, blocks unauthorized downloads (`allowDownloads` / `allowDownUploads`) and popup windows, enforces canonical SEB `URLFilterRules` (`URLFilterEnable` / `URLFilterEnableContentFilter`), enforces `browserWindowAllowReload`, `allowBrowsingBackForward`, `allowPrint`, `quitURL` / `quitURLConfirm`, content protection (`setContentProtection`), and SEB Server `SEB_FORCE_LOCK_SCREEN`.

### Linux Compatibility & Usability
- **Windows Agent Spoofing** — identifies as a Windows 10 SEB client across HTTP headers (`User-Agent`, `Sec-CH-UA`, `Sec-CH-UA-Platform`, `Sec-CH-UA-Mobile`), SEB Server handshakes (`seb_os_name`, `seb_version`), and page-level JavaScript (`navigator.userAgent`, `navigator.platform`, `navigator.userAgentData`).
- **Persistent SSO Sessions & Cookies** — keeps Electron's persistent browser session/cookies intact across launches so institutional SSO logins remain authenticated without forcing repeated re-verification.
- **SEB Protocol Parity** — supports XML plist and binary `plnd` `.seb` configs, Browser Exam Key (`X-SafeExamBrowser-RequestHash`), Config Key (`X-SafeExamBrowser-ConfigKeyHash`), and SEB Server discovery, OAuth2, handshake, ping, and remote instructions.

> **Linux X11 vs. Wayland note:** On X11, LSEB can register global shortcut grabs to intercept combinations like `Alt+Tab` and `Alt+F4` directly. On Wayland (GNOME, KDE, Hyprland, Sway), compositors intentionally prevent client applications from hijacking compositor-level keybindings; LSEB enforces kiosk mode, `alwaysOnTop`, immediate focus re-acquisition, clipboard clearing, and hides exam content behind a focus-lost overlay whenever focus leaves the window.

## Install (Linux)

### Quick install script

```bash
curl -fsSL https://raw.githubusercontent.com/catursetyo/LSEB/main/scripts/install.sh | bash
```

- **Debian/Ubuntu** — installs the `.deb` package via `apt` (`sudo`).
- **Fedora/RHEL** — installs the `.rpm` package via `dnf`/`yum` (`sudo`).
- **Any Linux distro (AppImage)** — automatically falls back to installing the `.AppImage` to `~/.local/bin/lseb` (no root required), or force AppImage explicitly with:

```bash
curl -fsSL https://raw.githubusercontent.com/catursetyo/LSEB/main/scripts/install.sh | LSEB_INSTALL_METHOD=appimage bash
```

### Manual download (.AppImage & native packages)

Download directly from [Releases](https://github.com/catursetyo/LSEB/releases):

| Format | Notes |
|---|---|
| `.AppImage` | Portable across Linux distributions (requires FUSE / `libfuse2`) |
| `.deb` | Debian, Ubuntu, Pop!_OS, Mint |
| `.rpm` | Fedora, RHEL, openSUSE |
| `.tar.gz` | Standalone extracted archive |

Running the `.AppImage` directly:

```bash
chmod +x LSEB-v*.AppImage
./LSEB-v*.AppImage                 # opens Join / Import .seb screen
./LSEB-v*.AppImage /path/exam.seb  # launches directly into an exam config
```

## Build from source

Requires [Bun](https://bun.sh) and Linux.

```bash
make install        # sync seb-server (if missing) + bun install in seb-linux
make dev            # run with Vite HMR + Electron main auto-reload
make start          # build and launch LSEB
make test           # run unit tests (bun test)
```

Package Linux binaries locally from `seb-linux/`:

```bash
bun run build:appimage   # build .AppImage
bun run build:deb        # build .deb
bun run build:linux      # build .AppImage, .deb, .rpm, and .tar.gz
```

Releases are automated via `.github/workflows/release.yml` on `v*` tags on `ubuntu-latest`.

## Local exam server testing

```bash
make serve          # build and boot local seb-server test stack (Docker)
make serve-down     # stop and clean up the local test stack
```

## Repository layout

| Path | Contents |
|---|---|
| `seb-linux/` | LSEB Linux Electron application (source, tests, packaging) |
| `seb-server/` | Upstream SEB Server (used for local Docker exam testing) |
| `scripts/` | Linux install script and local exam provisioning utilities |
| `config.seb` | Sample `.seb` exam configuration |

## Credits

Built as a hardened Linux-only fork of NSEB, implementing protocol compatibility with the upstream [ETH Zurich Safe Exam Browser](https://safeexambrowser.org) specification.
