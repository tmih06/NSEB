import path from "path";
import { build as viteBuild } from "vite";

const rootDir = path.resolve(import.meta.dir, "..");
const outElectronDir = path.join(rootDir, "dist-electron");

export async function buildMainAndPreload(): Promise<void> {
  const mainResult = await Bun.build({
    entrypoints: [path.join(rootDir, "src/main/index.ts")],
    outdir: outElectronDir,
    naming: "main.js",
    target: "node",
    format: "cjs",
    external: ["electron"],
    sourcemap: "linked",
  });

  if (!mainResult.success) {
    for (const log of mainResult.logs) console.error(log);
    throw new Error("Failed to build Electron main process");
  }

  const preloadResult = await Bun.build({
    entrypoints: [path.join(rootDir, "src/preload/index.ts")],
    outdir: outElectronDir,
    naming: "preload.js",
    target: "node",
    format: "cjs",
    external: ["electron"],
    sourcemap: "linked",
  });

  if (!preloadResult.success) {
    for (const log of preloadResult.logs) console.error(log);
    throw new Error("Failed to build Electron preload script");
  }

  const spoofPreloadResult = await Bun.build({
    entrypoints: [path.join(rootDir, "src/preload/spoof.ts")],
    outdir: outElectronDir,
    naming: "spoofPreload.js",
    target: "node",
    format: "cjs",
    external: ["electron"],
    sourcemap: "linked",
  });

  if (!spoofPreloadResult.success) {
    for (const log of spoofPreloadResult.logs) console.error(log);
    throw new Error("Failed to build Electron Windows spoof preload script");
  }
}

async function main(): Promise<void> {
  await buildMainAndPreload();
  await viteBuild({
    configFile: path.join(rootDir, "vite.config.ts"),
  });
}

if (import.meta.main) {
  await main();
}
