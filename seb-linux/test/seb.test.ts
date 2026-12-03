import { describe, expect, test } from "bun:test";
import fs from "fs";
import os from "os";
import path from "path";
import zlib from "zlib";
import { SebSession } from "../src/main/session";
import * as crypto from "../src/main/crypto";
import * as configParser from "../src/main/configParser";
import { compositeBgra, scaleAndClampRect } from "../src/main/screenshot";
import { DEFAULT_DOT_COLOR, DEFAULT_DOT_DURATION_MS, PluginManager } from "../src/main/pluginManager";
import { buildOverlayHtml, computeOverlayBounds } from "../src/main/overlayHelpers";
import screenshotPlugin, {
  formatScreenshotFilename,
  rectFromTwoPoints,
} from "../plugins/screenshot";
import openRouterPlugin, {
  cleanAiAnswer,
  DEFAULT_OPENROUTER_PROMPT,
  resolveOpenRouterConfig,
} from "../plugins/openrouter";
import type {
  PluginCursorPosition,
  PluginDotEvent,
  PluginRect,
  PluginRenderOptions,
} from "../src/shared/types";

const EXAMPLE_SEB_PATH = path.join(import.meta.dir, "example.seb");

describe("Crypto", () => {
  test("sha256Hex produces 64-char hex", () => {
    expect(crypto.sha256Hex("hello")).toHaveLength(64);
  });

  test("sha256Hex matches known value", () => {
    expect(crypto.sha256Hex("hello")).toBe(
      "2cf24dba5fb0a30e26e83b2ac5b9e29e1b161e5c1fa7425e73043362938b9824",
    );
  });

  test("hmacSha256Hex produces 64-char hex", () => {
    expect(crypto.hmacSha256Hex("key", "data")).toHaveLength(64);
  });

  test("computeHeaderRequestHash produces 64-char hex", () => {
    const bek = "a".repeat(64);
    expect(crypto.computeHeaderRequestHash(bek, "https://example.com")).toHaveLength(64);
  });

  test("computeHeaderConfigKeyHash produces 64-char hex", () => {
    const ck = "b".repeat(64);
    expect(crypto.computeHeaderConfigKeyHash(ck, "https://example.com#anchor")).toHaveLength(64);
  });

  test("URL fragment stripped in header hash", () => {
    const bek = "a".repeat(64);
    const h1 = crypto.computeHeaderRequestHash(bek, "https://ex.com/path");
    const h2 = crypto.computeHeaderRequestHash(bek, "https://ex.com/path#frag");
    expect(h1).toBe(h2);
  });
});

describe("Config Parser", () => {
  test("parse XML plist config", () => {
    const buf = fs.readFileSync(EXAMPLE_SEB_PATH);
    const result = configParser.loadConfig(buf);
    expect(result).not.toBeNull();
    const d = result!.dict;
    expect(d.startURL).toBe("https://example.com/exam");
    expect(d.allowQuit).toBe(false);
    expect(d.allowedDisplaysMaxNumber).toBe(1);
    expect(d.allowDownUploads).toBe(true);
    expect(d.browserViewMode).toBe(0);
    expect(d.blockPopUpWindows).toBe(true);
    expect(d.sebServerURL).toBe("https://exam-server.example.com");

    const srv = d.sebServerConfiguration as Record<string, unknown>;
    expect(srv.institution).toBe("1");
    expect(srv.exam).toBe("42");
    expect(srv.clientName).toBe("seb-client");
    expect(srv.clientSecret).toBe("seb-secret");
    expect(srv.apiDiscovery).toBe("/exam-api/discovery");
    expect(srv.pingInterval).toBe(2500);
  });

  test("configParser getString helper", () => {
    const d = { startURL: "https://example.com", someBool: false, someInt: 42 };
    expect(configParser.getString(d, "startURL")).toBe("https://example.com");
    expect(configParser.getString(d, "missing", "default")).toBe("default");
  });

  test("configParser getBool helper", () => {
    const d = { a: true, b: false, c: 1, d: 0 };
    expect(configParser.getBool(d, "a")).toBe(true);
    expect(configParser.getBool(d, "b")).toBe(false);
    expect(configParser.getBool(d, "c")).toBe(true);
    expect(configParser.getBool(d, "d")).toBe(false);
    expect(configParser.getBool(d, "missing", true)).toBe(true);
  });

  test("self-closing <array/> does not swallow following keys", () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<plist version="1.0">\n' +
      "<dict>\n" +
      "  <key>URLFilterRules</key>\n" +
      "  <array/>\n" +
      "  <key>startURL</key>\n" +
      "  <string>https://example.com/exam</string>\n" +
      "  <key>sendBrowserExamKey</key>\n" +
      "  <true/>\n" +
      "</dict>\n" +
      "</plist>";
    const result = configParser.loadConfig(Buffer.from(xml, "utf-8"));
    expect(result).not.toBeNull();
    expect(Array.isArray(result!.dict.URLFilterRules)).toBe(true);
    expect(result!.dict.URLFilterRules).toHaveLength(0);
    expect(result!.dict.startURL).toBe("https://example.com/exam");
    expect(result!.dict.sendBrowserExamKey).toBe(true);
  });

  test("loadConfig parses a single-gzipped XML payload", () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<plist version="1.0"><dict>' +
      "<key>startURL</key><string>https://example.com/exam</string>" +
      "</dict></plist>";
    const gz = zlib.gzipSync(Buffer.from(xml, "utf-8"));
    const result = configParser.loadConfig(gz);
    expect(result).not.toBeNull();
    expect(result!.format).toBe("xml");
    expect(result!.dict.startURL).toBe("https://example.com/exam");
  });

  test("loadConfig parses canonical SEB binary plnd block (gzip(plnd + gzip(xml)))", () => {
    const xml =
      '<?xml version="1.0" encoding="UTF-8"?>\n' +
      '<plist version="1.0"><dict>' +
      "<key>startURL</key><string>https://example.com/binary</string>" +
      "</dict></plist>";
    const innerGz = zlib.gzipSync(Buffer.from(xml, "utf-8"));
    const block = Buffer.concat([Buffer.from("plnd", "ascii"), innerGz]);
    const outerGz = zlib.gzipSync(block);
    const result = configParser.loadConfig(outerGz);
    expect(result).not.toBeNull();
    expect(result!.format).toBe("binary");
    expect(result!.dict.startURL).toBe("https://example.com/binary");
  });

  test("ENCRYPTED_BLOCK_PREFIXES uses canonical 4-char block names", () => {
    for (const p of ["pswd", "pwcc", "pkhs", "phsk"]) {
      expect(configParser.ENCRYPTED_BLOCK_PREFIXES.has(p)).toBe(true);
    }
    expect(configParser.ENCRYPTED_BLOCK_PREFIXES.has("pswcc")).toBe(false);
  });
});

describe("Session", () => {
  test("SebSession loads config and computes keys", () => {
    const sess = new SebSession();
    sess.loadFromFile(EXAMPLE_SEB_PATH);
    expect(sess.startUrl).toBe("https://example.com/exam");
    expect(sess.configKey).toHaveLength(64);
    expect(sess.browserExamKey).toHaveLength(64);
    expect(sess.sebServerUrl).toBe("https://exam-server.example.com");
    expect(sess.sebServerConfiguration?.institution).toBe("1");
    expect(sess.sebServerConfiguration?.clientName).toBe("seb-client");
    expect(sess.sebServerConfiguration?.apiDiscovery).toBe("/exam-api/discovery");
    expect(sess.sebServerConfiguration?.pingInterval).toBe(2500);
    expect(sess.canConnectToServer()).toBe(true);
  });

  test("SebSession loads config from buffer", () => {
    const buf = fs.readFileSync(EXAMPLE_SEB_PATH);
    const sess = new SebSession();
    sess.loadFromBuffer(buf);
    expect(sess.startUrl).toBe("https://example.com/exam");
    expect(sess.canConnectToServer()).toBe(true);
  });

  test("SebSession getHeaderRequestHash", () => {
    const sess = new SebSession();
    sess.loadFromFile(EXAMPLE_SEB_PATH);
    const h = sess.getHeaderRequestHash("https://example.com/page");
    expect(h).not.toBeNull();
    expect(h!).toHaveLength(64);
  });

  test("SebSession getHeaderConfigKeyHash", () => {
    const sess = new SebSession();
    sess.loadFromFile(EXAMPLE_SEB_PATH);
    const h = sess.getHeaderConfigKeyHash("https://example.com/page");
    expect(h).not.toBeNull();
    expect(h!).toHaveLength(64);
  });

  test("SebSession getSeServerInfo returns platform info", () => {
    const sess = new SebSession();
    sess.loadFromFile(EXAMPLE_SEB_PATH);
    const info = sess.getSeServerInfo();
    expect(typeof info.osName).toBe("string");
    expect(typeof info.sebVersion).toBe("string");
    expect(typeof info.machineName).toBe("string");
  });

  test("SebSession loads manual entry and hashes quit password", () => {
    const sess = new SebSession();
    sess.loadFromManualEntry({
      startUrl: "https://example.com/manual",
      browserExamKey: "a".repeat(64),
      quitPassword: "secret123",
    });
    expect(sess.startUrl).toBe("https://example.com/manual");
    expect(sess.browserExamKey).toBe("a".repeat(64));
    expect(sess.serverBrowserExamKey).toBe("a".repeat(64));
    expect(sess.quitPassword).toBe(crypto.sha256Hex("secret123"));
    expect(sess.getHeaderRequestHash("https://example.com/page")).toHaveLength(64);
    expect(sess.getHeaderConfigKeyHash("https://example.com/page")).toBeNull();
  });
});

describe("Screenshot", () => {
  test("formatScreenshotFilename produces timestamped PNG name", () => {
    const dt = new Date(2026, 11, 3, 20, 32, 5, 42);
    expect(formatScreenshotFilename(dt)).toBe("seb-screenshot-2026-12-03_20-32-05-042.png");
  });

  test("compositeBgra overlays exam view pixels onto base shell bitmap", () => {
    const base = Buffer.alloc(4 * 4 * 4, 0x11);
    const overlay = Buffer.alloc(2 * 2 * 4, 0x99);
    const out = compositeBgra(
      base,
      { width: 4, height: 4 },
      overlay,
      { width: 2, height: 2 },
      { width: 4, height: 4 },
      { x: 1, y: 1, width: 2, height: 2 },
    );

    // Top-left corner (0,0) remains base (0x11)
    expect(out[0]).toBe(0x11);
    // Overlaid pixel at (1,1) is 0x99
    const p11 = (1 * 4 + 1) * 4;
    expect(out[p11]).toBe(0x99);
    // Overlaid pixel at (2,2) is 0x99
    const p22 = (2 * 4 + 2) * 4;
    expect(out[p22]).toBe(0x99);
    // Outside overlay at (3,3) remains base (0x11)
    const p33 = (3 * 4 + 3) * 4;
    expect(out[p33]).toBe(0x11);
  });

  test("exported screenshot plugin uses 2 rightclicks to mark, crop, and save PNG", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "seb-shot-"));
    const tmpPluginsDir = fs.mkdtempSync(path.join(os.tmpdir(), "seb-shot-plug-"));
    const prevEnv = process.env.SEB_SCREENSHOT_DIR;
    process.env.SEB_SCREENSHOT_DIR = tmpDir;
    try {
      fs.copyFileSync(
        path.resolve(import.meta.dir, "../plugins/screenshot.ts"),
        path.join(tmpPluginsDir, "screenshot.ts"),
      );
      expect(screenshotPlugin.keybind).toBe("rightclick");
      const dots: PluginDotEvent[] = [];
      const markers: PluginCursorPosition[] = [];
      const capturedRects: Array<PluginRect | undefined> = [];
      const shared = new Map<string, unknown>();
      const rendered: Array<{ options: PluginRenderOptions; cursor: PluginCursorPosition | null }> = [];
      const manager = new PluginManager({
        pluginDirs: [tmpPluginsDir],
        createContext: (keybind, _name, cursor) => ({
          keybind,
          cursor,
          shared,
          captureScreenshot: async (rect) => {
            capturedRects.push(rect);
            return Buffer.from("fake-png");
          },
          renderOverlay: async (options) => {
            rendered.push({ options, cursor });
          },
          clearOverlay: () => {},
          addMarker: async (pos) => {
            markers.push(pos);
          },
          clearMarkers: () => {
            markers.length = 0;
          },
          getPicturesDir: () => tmpDir,
          getDownloadsDir: () => tmpDir,
          getUserDataDir: () => tmpDir,
          log: () => {},
        }),
        onDot: (event) => dots.push(event),
      });

      const loaded = manager.loadPlugins();
      expect(loaded.some((p) => p.id === "screenshot")).toBe(true);

      // 1st right-click: places first black point, waits for 2nd click
      await manager.triggerKeybind("rightclick", { x: 100, y: 120 });
      expect(markers).toEqual([{ x: 100, y: 120 }]);
      expect(fs.readdirSync(tmpDir)).toHaveLength(0);
      expect(dots).toHaveLength(0);
      expect(shared.get("selectionPending")).toBe(true);

      // 2nd right-click: places second black point, crops rectangle, saves PNG
      await manager.triggerKeybind("rightclick", { x: 420, y: 360 });
      expect(markers).toEqual([
        { x: 100, y: 120 },
        { x: 420, y: 360 },
      ]);
      expect(capturedRects).toEqual([{ x: 100, y: 120, width: 320, height: 240 }]);
      expect(shared.get("selectionPending")).toBe(false);
      expect(Buffer.isBuffer(shared.get("lastCropPng"))).toBe(true);

      const files = fs.readdirSync(tmpDir);
      expect(files).toHaveLength(1);
      expect(files[0]).toMatch(/^seb-screenshot-.*\.png$/);
      expect(dots).toEqual([{ color: DEFAULT_DOT_COLOR, durationMs: DEFAULT_DOT_DURATION_MS }]);
      expect(rendered).toEqual([
        {
          options: {
            text: "screenshot taken",
            position: "cursor",
            dismissOn: "cursor-move",
            clearMarkersOnDismiss: true,
          },
          cursor: { x: 420, y: 360 },
        },
      ]);
    } finally {
      if (prevEnv === undefined) delete process.env.SEB_SCREENSHOT_DIR;
      else process.env.SEB_SCREENSHOT_DIR = prevEnv;
      fs.rmSync(tmpDir, { recursive: true, force: true });
      fs.rmSync(tmpPluginsDir, { recursive: true, force: true });
    }
  });

  test("rectFromTwoPoints and scaleAndClampRect compute scaled crop rectangle", () => {
    const r = rectFromTwoPoints({ x: 300, y: 400 }, { x: 100, y: 150 });
    expect(r).toEqual({ x: 100, y: 150, width: 200, height: 250 });
    expect(rectFromTwoPoints({ x: 10, y: 10 }, { x: 11, y: 12 })).toBeUndefined();

    const scaled = scaleAndClampRect(
      { x: 100, y: 150, width: 200, height: 250 },
      { width: 800, height: 600 },
      { width: 1600, height: 1200 },
    );
    expect(scaled).toEqual({ x: 200, y: 300, width: 400, height: 500 });
  });
});

describe("Plugins", () => {
  test("shows default dot color and allows custom plugin dotColor overrides", async () => {
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "seb-plugins-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "01-default.js"),
        `module.exports = { keybind: "rightclick", run() {} };`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "02-static-color.js"),
        `module.exports = { keybind: "rightclick", dotColor: "#22c55e", dotDurationMs: 1500, run() {} };`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "03-dynamic-color.js"),
        `module.exports = { keybind: "rightclick", dotColor: "#ef4444", run() { return { dotColor: "#eab308" }; } };`,
      );
      fs.writeFileSync(
        path.join(tmpDir, "04-silent.js"),
        `module.exports = { keybind: "rightclick", showDot: false, run() {} };`,
      );

      const dots: PluginDotEvent[] = [];
      const rendered: PluginRenderOptions[] = [];
      const shared = new Map<string, unknown>();
      const manager = new PluginManager({
        pluginDirs: [tmpDir],
        createContext: (keybind, _name, cursor) => ({
          keybind,
          cursor,
          shared,
          captureScreenshot: async () => Buffer.alloc(0),
          renderOverlay: async (options) => {
            rendered.push(options);
          },
          clearOverlay: () => {},
          addMarker: async () => {},
          clearMarkers: () => {},
          getPicturesDir: () => tmpDir,
          getDownloadsDir: () => tmpDir,
          getUserDataDir: () => tmpDir,
          log: () => {},
        }),
        onDot: (event) => dots.push(event),
      });

      manager.loadPlugins();
      await manager.triggerKeybind("rightclick");

      expect(dots).toEqual([
        { color: DEFAULT_DOT_COLOR, durationMs: DEFAULT_DOT_DURATION_MS },
        { color: "#22c55e", durationMs: 1500 },
        { color: "#eab308", durationMs: DEFAULT_DOT_DURATION_MS },
      ]);
      expect(rendered).toHaveLength(0);
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("computeOverlayBounds places text box under cursor and flips near bottom edge", () => {
    const under = computeOverlayBounds(
      { text: "screenshot taken", position: "cursor" },
      { x: 400, y: 200 },
      { width: 1280, height: 800 },
    );
    expect(under.y).toBe(216);
    expect(under.x).toBeGreaterThan(300);

    const nearBottom = computeOverlayBounds(
      { text: "screenshot taken", position: "cursor" },
      { x: 400, y: 785 },
      { width: 1280, height: 800 },
    );
    expect(nearBottom.y).toBeLessThan(785);
  });

  test("buildOverlayHtml escapes plain text and preserves custom html", () => {
    const escaped = buildOverlayHtml({ text: "<script>alert(1)</script>" });
    expect(escaped).toContain("&lt;script&gt;alert(1)&lt;/script&gt;");
    expect(escaped).not.toContain("<script>alert(1)</script>");

    const custom = buildOverlayHtml({ html: '<div id="custom-badge">OK</div>' });
    expect(custom).toContain('<div id="custom-badge">OK</div>');
  });

  test("computeOverlayBounds scales height for multi-line answers", () => {
    const single = computeOverlayBounds(
      { text: "A", position: "cursor" },
      { x: 400, y: 200 },
      { width: 1280, height: 800 },
    );
    const multi = computeOverlayBounds(
      { text: "1. B\n2. True\n3. 42", position: "cursor" },
      { x: 400, y: 200 },
      { width: 1280, height: 800 },
    );
    expect(multi.height).toBeGreaterThan(single.height);
  });

  test("openrouter plugin cleans multi-line answers and resolves local config", () => {
    const raw = "```\n1. B\n\n2. 42\n3. True\n```";
    expect(cleanAiAnswer(raw)).toBe("1. B\n2. 42\n3. True");
    expect(DEFAULT_OPENROUTER_PROMPT.length).toBeLessThan(120);

    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "seb-or-"));
    try {
      fs.writeFileSync(
        path.join(tmpDir, "openrouter.local.json"),
        JSON.stringify({ apiKey: "sk-test-123", model: "openai/gpt-4o-mini" }),
      );
      const prevKey = process.env.OPENROUTER_API_KEY;
      const prevModel = process.env.OPENROUTER_MODEL;
      delete process.env.OPENROUTER_API_KEY;
      delete process.env.OPENROUTER_MODEL;
      try {
        const cfg = resolveOpenRouterConfig(tmpDir, tmpDir);
        expect(cfg.apiKey).toBe("sk-test-123");
        expect(cfg.model).toBe("openai/gpt-4o-mini");
        expect(cfg.prompt).toBe(DEFAULT_OPENROUTER_PROMPT);
      } finally {
        if (prevKey !== undefined) process.env.OPENROUTER_API_KEY = prevKey;
        if (prevModel !== undefined) process.env.OPENROUTER_MODEL = prevModel;
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  });

  test("openRouterPlugin sends screenshot + prompt and renders compact answer", async () => {
    const prevKey = process.env.OPENROUTER_API_KEY;
    const prevFetch = globalThis.fetch;
    process.env.OPENROUTER_API_KEY = "sk-or-test-key";

    let capturedRequest: { url: string; body: Record<string, unknown>; auth: string | null } | null = null;
    globalThis.fetch = (async (url: string | URL | Request, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      capturedRequest = {
        url: String(url),
        auth: headers.get("Authorization"),
        body: JSON.parse(String(init?.body)) as Record<string, unknown>,
      };
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "1. 56\n2. Tokyo" } }],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } },
      );
    }) as typeof fetch;

    const rendered: PluginRenderOptions[] = [];
    const shared = new Map<string, unknown>();
    shared.set("lastCropPng", Buffer.from("cropped-png-bytes"));
    try {
      await openRouterPlugin.run({
        keybind: "rightclick",
        cursor: { x: 150, y: 100 },
        shared,
        captureScreenshot: async () => Buffer.from("full-png-bytes"),
        renderOverlay: async (opts) => {
          rendered.push(opts);
        },
        clearOverlay: () => {},
        addMarker: async () => {},
        clearMarkers: () => {},
        getPicturesDir: () => "/tmp",
        getDownloadsDir: () => "/tmp",
        getUserDataDir: () => "/tmp/nonexistent-seb-test-dir",
        log: () => {},
      });

      expect(capturedRequest).not.toBeNull();
      expect(capturedRequest!.url).toBe("https://openrouter.ai/api/v1/chat/completions");
      expect(capturedRequest!.auth).toBe("Bearer sk-or-test-key");
      expect(rendered).toEqual([
        {
          text: "1. 56\n2. Tokyo",
          position: "cursor",
          dismissOn: "cursor-move",
          clearMarkersOnDismiss: true,
        },
      ]);
    } finally {
      globalThis.fetch = prevFetch;
      if (prevKey === undefined) delete process.env.OPENROUTER_API_KEY;
      else process.env.OPENROUTER_API_KEY = prevKey;
    }
  });
});
