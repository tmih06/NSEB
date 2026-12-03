import fs from "fs";
import path from "path";
import { createRequire } from "module";
import type { WebContents } from "electron";
import type {
  PluginCursorPosition,
  PluginDotEvent,
  SebPlugin,
  SebPluginContext,
  SebPluginRunResult,
} from "../shared/types";

export const DEFAULT_DOT_COLOR = "#1e90ff";
export const DEFAULT_DOT_DURATION_MS = 2000;

export interface LoadedPlugin {
  id: string;
  filePath: string;
  plugin: SebPlugin;
}

export interface PluginManagerOptions {
  pluginDirs: string[];
  createContext: (
    keybind: string,
    pluginName: string,
    cursor: PluginCursorPosition | null,
  ) => SebPluginContext;
  onDot: (event: PluginDotEvent) => void;
  onError?: (pluginName: string, err: Error) => void;
}

const PLUGIN_EXTENSIONS = new Set([".ts", ".js", ".mjs", ".cjs"]);

function getNodeRequire(fromPath: string): NodeRequire {
  return createRequire(fromPath);
}

function formatInputAccelerator(input: Electron.Input): string {
  const parts: string[] = [];
  if (input.control) parts.push("ctrl");
  if (input.meta) parts.push("meta");
  if (input.alt) parts.push("alt");
  if (input.shift) parts.push("shift");
  const key = input.key.toLowerCase();
  if (!["control", "meta", "alt", "shift"].includes(key)) {
    parts.push(key);
  }
  return parts.join("+");
}

function normalizeKeybind(keybind: string): string {
  return keybind
    .trim()
    .toLowerCase()
    .replace(/\bcommandorcontrol\b/g, process.platform === "darwin" ? "meta" : "ctrl")
    .replace(/\bcontrol\b/g, "ctrl")
    .replace(/\s+/g, "");
}

function isPluginFile(fileName: string): boolean {
  if (fileName.startsWith(".") || fileName.endsWith(".d.ts")) return false;
  return PLUGIN_EXTENSIONS.has(path.extname(fileName).toLowerCase());
}

function extractPluginExport(mod: unknown): SebPlugin | null {
  if (!mod || typeof mod !== "object") return null;
  const record = mod as Record<string, unknown>;
  const candidate = (record.default ?? record.plugin ?? record) as Partial<SebPlugin>;
  if (
    candidate &&
    typeof candidate.keybind === "string" &&
    candidate.keybind.trim().length > 0 &&
    typeof candidate.run === "function"
  ) {
    return candidate as SebPlugin;
  }
  return null;
}

export class PluginManager {
  private readonly pluginDirs: string[];
  private readonly createContext: (
    keybind: string,
    pluginName: string,
    cursor: PluginCursorPosition | null,
  ) => SebPluginContext;
  private readonly onDot: (event: PluginDotEvent) => void;
  private readonly onError?: (pluginName: string, err: Error) => void;
  private plugins: LoadedPlugin[] = [];
  private activeTriggers = new Set<string>();

  constructor(options: PluginManagerOptions) {
    this.pluginDirs = options.pluginDirs;
    this.createContext = options.createContext;
    this.onDot = options.onDot;
    this.onError = options.onError;
  }

  loadPlugins(): LoadedPlugin[] {
    const byId = new Map<string, LoadedPlugin>();

    for (const dir of this.pluginDirs) {
      if (!dir || !fs.existsSync(dir)) continue;

      let entries: string[];
      try {
        entries = fs.readdirSync(dir).sort();
      } catch {
        continue;
      }

      for (const fileName of entries) {
        if (!isPluginFile(fileName)) continue;
        const filePath = path.join(dir, fileName);
        try {
          if (!fs.statSync(filePath).isFile()) continue;
          const nodeRequire = getNodeRequire(filePath);
          const resolved = nodeRequire.resolve(filePath);
          delete nodeRequire.cache[resolved];
          const mod = nodeRequire(resolved);
          const plugin = extractPluginExport(mod);
          if (!plugin) {
            console.warn(`[SEB:plugins] Skipping invalid plugin ${filePath}`);
            continue;
          }
          const id = plugin.name || path.basename(fileName, path.extname(fileName));
          byId.set(id, { id, filePath, plugin });
        } catch (err) {
          console.error(`[SEB:plugins] Failed to load plugin ${filePath}:`, err);
        }
      }
    }

    this.plugins = Array.from(byId.values()).sort(
      (a, b) => (a.plugin.order ?? 0) - (b.plugin.order ?? 0) || a.id.localeCompare(b.id),
    );
    return this.plugins;
  }

  getPlugins(): readonly LoadedPlugin[] {
    return this.plugins;
  }

  hasKeybind(keybind: string): boolean {
    const normalized = normalizeKeybind(keybind);
    return this.plugins.some((entry) => normalizeKeybind(entry.plugin.keybind) === normalized);
  }

  async triggerKeybind(
    keybind: string,
    cursor: PluginCursorPosition | null = null,
  ): Promise<boolean> {
    const normalized = normalizeKeybind(keybind);
    const matching = this.plugins.filter(
      (entry) => normalizeKeybind(entry.plugin.keybind) === normalized,
    );
    if (matching.length === 0) return false;
    if (this.activeTriggers.has(normalized)) return true;

    this.activeTriggers.add(normalized);
    try {
      for (const entry of matching) {
        const { id, plugin } = entry;
        try {
          const ctx = this.createContext(normalized, id, cursor);
          const result = (await plugin.run(ctx)) as SebPluginRunResult | void;
          if (result?.render) {
            await ctx.renderOverlay(result.render);
          }
          const showDot = result?.showDot ?? plugin.showDot ?? true;
          if (showDot) {
            const color = result?.dotColor ?? plugin.dotColor ?? DEFAULT_DOT_COLOR;
            const durationMs =
              result?.dotDurationMs ?? plugin.dotDurationMs ?? DEFAULT_DOT_DURATION_MS;
            this.onDot({ color, durationMs });
          }
        } catch (err) {
          const error = err instanceof Error ? err : new Error(String(err));
          console.error(`[SEB:plugins] Plugin "${id}" failed:`, error);
          this.onError?.(id, error);
        }
      }
    } finally {
      this.activeTriggers.delete(normalized);
    }

    return true;
  }

  attachWebContents(
    webContents: WebContents,
    getOffset: () => PluginCursorPosition = () => ({ x: 0, y: 0 }),
  ): void {
    webContents.on("context-menu", (event, params) => {
      if (!this.hasKeybind("rightclick")) return;
      event.preventDefault();
      const offset = getOffset();
      void this.triggerKeybind("rightclick", {
        x: params.x + offset.x,
        y: params.y + offset.y,
      });
    });

    webContents.on("before-input-event", (event, input) => {
      if (input.type !== "keyDown") return;
      const accel = formatInputAccelerator(input);
      if (!accel || !this.hasKeybind(accel)) return;
      event.preventDefault();
      void this.triggerKeybind(accel, null);
    });
  }
}
