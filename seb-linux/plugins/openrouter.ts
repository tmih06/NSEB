import fs from "fs";
import os from "os";
import path from "path";
import { fileURLToPath } from "url";
import type { SebPlugin } from "../src/shared/types";

// Paste your OpenRouter API key here, or set OPENROUTER_API_KEY,
// or create seb-linux/plugins/openrouter.local.json (gitignored).
const INLINE_API_KEY = "";

export const DEFAULT_OPENROUTER_MODEL = "google/gemini-2.5-flash";
export const DEFAULT_OPENROUTER_PROMPT =
  "Answer all questions in the image. 1 line per question. Shortest exact answer only, no explanation or markdown.";

export interface OpenRouterConfig {
  apiKey: string;
  model: string;
  prompt: string;
}

function readJsonFile(filePath: string): Partial<OpenRouterConfig> {
  try {
    if (!fs.existsSync(filePath)) return {};
    return JSON.parse(fs.readFileSync(filePath, "utf8")) as Partial<OpenRouterConfig>;
  } catch {
    return {};
  }
}

const PLUGIN_DIR =
  typeof __dirname !== "undefined"
    ? __dirname
    : path.dirname(fileURLToPath(import.meta.url));

export function resolveOpenRouterConfig(
  userDataDir: string,
  pluginDir = PLUGIN_DIR,
): OpenRouterConfig {
  const localCfg = readJsonFile(path.join(pluginDir, "openrouter.local.json"));
  const devUserCfg = readJsonFile(path.join(userDataDir, "plugins", "openrouter.json"));
  const packagedUserCfg = readJsonFile(
    path.join(os.homedir(), ".config", "Safe Exam Browser", "plugins", "openrouter.json"),
  );

  return {
    apiKey:
      process.env.OPENROUTER_API_KEY ||
      devUserCfg.apiKey ||
      packagedUserCfg.apiKey ||
      localCfg.apiKey ||
      INLINE_API_KEY,
    model:
      process.env.OPENROUTER_MODEL ||
      devUserCfg.model ||
      packagedUserCfg.model ||
      localCfg.model ||
      DEFAULT_OPENROUTER_MODEL,
    prompt:
      process.env.OPENROUTER_PROMPT ||
      devUserCfg.prompt ||
      packagedUserCfg.prompt ||
      localCfg.prompt ||
      DEFAULT_OPENROUTER_PROMPT,
  };
}

export function cleanAiAnswer(raw: string): string {
  const withoutFences = raw
    .trim()
    .replace(/^```[\w-]*\r?\n?/, "")
    .replace(/\r?\n?```$/, "");
  return withoutFences
    .split(/\r?\n/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0)
    .join("\n");
}

interface OpenRouterResponse {
  choices?: Array<{
    message?: {
      content?: string | Array<{ type?: string; text?: string }>;
    };
  }>;
  error?: { message?: string };
}

function extractMessageText(data: OpenRouterResponse): string {
  const content = data.choices?.[0]?.message?.content;
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    return content
      .filter((part) => part?.type === "text" && typeof part.text === "string")
      .map((part) => part.text as string)
      .join("\n");
  }
  return "";
}

const openRouterPlugin: SebPlugin = {
  name: "openrouter",
  keybind: "rightclick",
  order: 10,
  showDot: true,
  dotColor: "#10b981",
  dotDurationMs: 2000,
  async run(ctx) {
    if (ctx.shared.get("selectionPending")) {
      return { showDot: false };
    }

    const config = resolveOpenRouterConfig(ctx.getUserDataDir());
    if (!config.apiKey) {
      ctx.shared.delete("lastCropPng");
      ctx.log("No OpenRouter API key configured; skipping.");
      return { showDot: false };
    }

    const sharedPng = ctx.shared.get("lastCropPng");
    ctx.shared.delete("lastCropPng");
    const pngBuffer = Buffer.isBuffer(sharedPng)
      ? sharedPng
      : await ctx.captureScreenshot();
    const imageUrl = `data:image/png;base64,${pngBuffer.toString("base64")}`;

    try {
      const response = await fetch("https://openrouter.ai/api/v1/chat/completions", {
        method: "POST",
        signal: AbortSignal.timeout(60000),
        headers: {
          Authorization: `Bearer ${config.apiKey}`,
          "Content-Type": "application/json",
          "HTTP-Referer": "https://safeexambrowser.org",
          "X-Title": "NSEB",
        },
        body: JSON.stringify({
          model: config.model,
          temperature: 0,
          max_tokens: 4096,
          reasoning: { max_tokens: 800 },
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: config.prompt },
                { type: "image_url", image_url: { url: imageUrl } },
              ],
            },
          ],
        }),
      });

      const data = (await response.json()) as OpenRouterResponse;
      if (!response.ok) {
        const msg = data.error?.message || `HTTP ${response.status}`;
        ctx.log("OpenRouter error:", msg);
        await ctx.renderOverlay({
          text: `ai error: ${msg}`,
          position: "cursor",
          dismissOn: "cursor-move",
          clearMarkersOnDismiss: true,
        });
        return { dotColor: "#ef4444" };
      }

      const answer = cleanAiAnswer(extractMessageText(data)) || "no answer";
      ctx.log("Answer:", answer);
      await ctx.renderOverlay({
        text: answer,
        position: "cursor",
        dismissOn: "cursor-move",
        clearMarkersOnDismiss: true,
      });
    } catch (err) {
      const msg = (err as Error).message || "request failed";
      ctx.log("Request failed:", msg);
      await ctx.renderOverlay({
        text: `ai error: ${msg}`,
        position: "cursor",
        dismissOn: "cursor-move",
        clearMarkersOnDismiss: true,
      });
      return { dotColor: "#ef4444" };
    }
  },
};

export default openRouterPlugin;
