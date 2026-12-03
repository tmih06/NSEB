import fs from "fs";
import path from "path";
import { createServer } from "vite";
import { buildMainAndPreload } from "./build";

const rootDir = path.resolve(import.meta.dir, "..");

function getElectronBinary(): string {
  // Requiring `electron` triggers its lazy binary installer if path.txt is absent.
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  return require(path.join(rootDir, "node_modules/electron")) as string;
}

async function startDev(): Promise<void> {
  const viteServer = await createServer({
    configFile: path.join(rootDir, "vite.config.ts"),
  });
  await viteServer.listen();

  const resolvedUrls = viteServer.resolvedUrls;
  const devUrl = resolvedUrls?.local[0] ?? "http://127.0.0.1:5173";
  console.log(`[SEB dev] Vite renderer ready at ${devUrl}`);

  await buildMainAndPreload();
  const electronBin = getElectronBinary();

  let electronProc: ReturnType<typeof Bun.spawn> | null = null;
  let restarting = false;
  let shuttingDown = false;

  const launchElectron = () => {
    electronProc = Bun.spawn([electronBin, rootDir, ...process.argv.slice(2)], {
      cwd: rootDir,
      stdio: ["inherit", "inherit", "inherit"],
      env: {
        ...process.env,
        VITE_DEV_SERVER_URL: devUrl,
      },
    });

    electronProc.exited.then((code) => {
      if (restarting || shuttingDown) return;
      console.log(`[SEB dev] Electron exited with code ${code}; waiting for changes...`);
    });
  };

  const restartElectron = async () => {
    if (shuttingDown) return;
    restarting = true;
    try {
      if (electronProc) {
        electronProc.kill();
        await electronProc.exited;
        electronProc = null;
      }
      await buildMainAndPreload();
      launchElectron();
    } catch (err) {
      console.error("[SEB dev] Rebuild failed:", err);
    } finally {
      restarting = false;
    }
  };

  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  const watchers: fs.FSWatcher[] = [];

  for (const dir of ["src/main", "src/preload", "src/shared"]) {
    const watchPath = path.join(rootDir, dir);
    if (!fs.existsSync(watchPath)) continue;
    const watcher = fs.watch(watchPath, { recursive: true }, () => {
      if (debounceTimer) clearTimeout(debounceTimer);
      debounceTimer = setTimeout(() => {
        console.log("[SEB dev] Main/preload change detected, rebuilding...");
        void restartElectron();
      }, 150);
    });
    watchers.push(watcher);
  }

  const shutdown = async () => {
    if (shuttingDown) return;
    shuttingDown = true;
    for (const w of watchers) w.close();
    if (electronProc) {
      electronProc.kill();
      await electronProc.exited;
    }
    await viteServer.close();
    process.exit(0);
  };

  process.on("SIGINT", () => void shutdown());
  process.on("SIGTERM", () => void shutdown());

  launchElectron();
}

await startDev();
