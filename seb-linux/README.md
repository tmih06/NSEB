# seb-linux

Safe Exam Browser - Linux Port (Educational Prototype)

## Build & Run

```bash
cd seb-linux
bun install
bun run dev
# or build and start:
bun start -- /path/to/config.seb
```

## Features

- Parse `.seb` configuration files (XML plist & binary format)
- Compute Browser Exam Key (HMAC-SHA256 over settings XML)
- Compute Config Key (SHA256 over sorted JSON of settings)
- Inject `X-SafeExamBrowser-RequestHash` header per-request
- Inject `X-SafeExamBrowser-ConfigKeyHash` header per-request
- Custom User-Agent override from config
- Fullscreen kiosk browser mode
- Quit password support (SHA256 hash comparison)
- `seb://` protocol handler
- URL filter rule support (allow/block)
- SEB Server discovery, OAuth2 handshake, and exam config download

## Configuration Keys Supported

| Key | Description |
|-----|-------------|
| `startURL` | Exam start page URL |
| `startURLs` | Multiple start URLs (uses first) |
| `quitPassword` / `hashedQuitPassword` | SHA256 hashed quit password |
| `allowQuit` | Allow quitting without password |
| `sebServerURL` | SEB Server URL |
| `sebServerConfiguration` | SEB Server client credentials and discovery settings |
| `browserUserAgent*` | Custom user agent strings |
| `URLFilterRules` | URL allow/block rules |
| `examKeySalt` | Salt for Browser Exam Key |

## SEB Server Flow

If a `.seb` file contains `sebServerURL` plus a `sebServerConfiguration` dictionary,
`seb-linux` will:

1. Fetch the exam API discovery document.
2. Request an OAuth2 access token with the exported `clientName` and `clientSecret`.
3. Perform the SEB Server handshake.
4. Download the server-provided exam configuration.
5. Start the exam URL from that downloaded config.

Current limitation:

- Server-delivered encrypted exam configs are not supported yet. Plain XML exam configs work.

## Architecture

```
seb-linux/
  plugins/
    screenshot.ts           - Default right-click screenshot plugin script
    openrouter.ts           - OpenRouter vision AI answer plugin (right-click)
  scripts/
    build.ts                - Bun + Vite production build
    dev.ts                  - Vite HMR + Electron main auto-reload dev runner
  src/
    main/
      index.ts              - Electron main process, WebContentsView, SEB headers
      appState.ts           - Singleton session state
      configParser.ts       - .seb file parser (XML plist + binary)
      crypto.ts             - SHA256, HMAC-SHA256, Config Key computation
      pluginManager.ts      - Keybind-triggered plugin loader and dot notifier
      screenshot.ts         - Window/WebContentsView bitmap compositor
      serverClient.ts       - SEB Server discovery, OAuth2, handshake, ping
      session.ts            - SEB session state, config key computation
    preload/
      index.ts              - Context bridge for renderer process
    renderer/
      App.tsx               - React + Tailwind CSS shell UI
      components/           - Toolbar, JoinCard, Taskbar, QuitModal
    shared/
      types.ts              - Shared TypeScript interfaces
  package.json
```

## Plugins

Plugins are `.ts`/`.js` scripts loaded from `seb-linux/plugins/` (and overridden by `~/.config/Safe Exam Browser/plugins/` or `SEB_PLUGINS_DIR`). Each plugin exports `keybind` (e.g. `"rightclick"` or `"ctrl+shift+s"`), optional `showDot` (defaults to `true`) and `dotColor` (defaults to `#1e90ff`, 2000ms run-out on the top-right menu button), and `run(ctx)`.

To enable OpenRouter AI answers in `plugins/openrouter.ts`, set `OPENROUTER_API_KEY` or copy `plugins/openrouter.local.example.json` to `plugins/openrouter.local.json` with your key.

## Limitations

This is an educational prototype. It does NOT implement:
- Windows/macOS desktop lockdown features
- Process monitoring/prohibition
- Virtual machine detection
- Screen proctoring client
- Integrity verification
- MDM/enterprise management
