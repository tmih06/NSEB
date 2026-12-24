import { describe, expect, test } from "bun:test";
import fs from "fs";
import path from "path";
import zlib from "zlib";
import { SebSession } from "../src/main/session";
import * as crypto from "../src/main/crypto";
import * as configParser from "../src/main/configParser";
import {
  checkDisplayViolation,
  isUrlAllowed,
  matchesQuitUrl,
  parseUrlFilterRules,
  shouldBlockInputEvent,
  type InputLockdownPolicy,
} from "../src/main/lockdown";
import { buildWindowsSpoofScript, SPOOF_OS_NAME, SPOOF_UA } from "../src/shared/windowsSpoof";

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
    expect(sess.allowedDisplaysMaxNumber).toBe(1);
    expect(sess.allowDownloads).toBe(false);
    expect(sess.allowPrint).toBe(false);
    expect(sess.allowBrowsingBackForward).toBe(false);
    expect(sess.clipboardPolicy).toBe("isolated");
  });

  test("SebSession extracts lockdown settings from .seb config", () => {
    const sess = new SebSession();
    sess.loadFromFile(EXAMPLE_SEB_PATH);
    expect(sess.allowedDisplaysMaxNumber).toBe(1);
    expect(sess.allowDisplayMirroring).toBe(false);
    expect(sess.allowBrowsingBackForward).toBe(false);
    expect(sess.allowDownloads).toBe(true);
    expect(sess.blockPopUpWindows).toBe(true);
    expect(sess.allowScreenSharing).toBe(false);
    expect(sess.enablePrintScreen).toBe(false);
  });
});

describe("Lockdown", () => {
  test("checkDisplayViolation blocks multiple displays unless mirroring is allowed", () => {
    const single = [{ id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } }];
    expect(checkDisplayViolation(single, 1, 1, false)).toBeNull();

    const dualExtended = [
      { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
      { id: 2, bounds: { x: 1920, y: 0, width: 1920, height: 1080 } },
    ];
    const violation = checkDisplayViolation(dualExtended, 1, 1, false);
    expect(violation).not.toBeNull();
    expect(violation!.count).toBe(2);
    expect(violation!.maxAllowed).toBe(1);
    expect(violation!.extraDisplays).toHaveLength(1);
    expect(violation!.extraDisplays[0].id).toBe(2);

    // Allowed when config permits 2 displays
    expect(checkDisplayViolation(dualExtended, 1, 2, false)).toBeNull();

    // Mirrored displays share identical bounds
    const dualMirrored = [
      { id: 1, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
      { id: 2, bounds: { x: 0, y: 0, width: 1920, height: 1080 } },
    ];
    expect(checkDisplayViolation(dualMirrored, 1, 1, false)).not.toBeNull();
    expect(checkDisplayViolation(dualMirrored, 1, 1, true)).toBeNull();
  });

  test("URL filter evaluates block rules before allow rules and defaults to block", () => {
    const rules = parseUrlFilterRules([
      { active: true, action: 1, expression: "https://*.example.com/*", regex: false },
      { active: true, action: 0, expression: "https://cheat.example.com/*", regex: false },
      { active: false, action: 1, expression: "https://inactive.org/*", regex: false },
      { active: true, action: 1, expression: "^https://sso\\.campus\\.edu/auth", regex: true },
    ]);

    expect(isUrlAllowed("https://lms.example.com/quiz/1", rules)).toBe(true);
    expect(isUrlAllowed("https://cheat.example.com/answers", rules)).toBe(false);
    expect(isUrlAllowed("https://inactive.org/page", rules)).toBe(false);
    expect(isUrlAllowed("https://sso.campus.edu/auth/login", rules)).toBe(true);
    expect(isUrlAllowed("https://google.com/search?q=help", rules)).toBe(false);
    expect(isUrlAllowed("https://quit.example.com/done", rules, "https://quit.example.com/done")).toBe(
      true,
    );
  });

  test("matchesQuitUrl normalizes trailing slash and hash fragments", () => {
    expect(matchesQuitUrl("https://exam.edu/quit#top", "https://exam.edu/quit")).toBe(true);
    expect(matchesQuitUrl("https://exam.edu/", "https://exam.edu")).toBe(true);
    expect(matchesQuitUrl("https://exam.edu/other", "https://exam.edu/quit")).toBe(false);
  });

  test("shouldBlockInputEvent blocks escape, DevTools, and restricted shortcuts", () => {
    const strictPolicy: InputLockdownPolicy = {
      examActive: true,
      allowReload: false,
      allowBackForward: false,
      allowPrint: false,
      enablePrintScreen: false,
      clipboardPolicy: "block",
    };

    expect(shouldBlockInputEvent({ key: "F12" }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "I", control: true, shift: true }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "F4", alt: true }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "Tab", alt: true }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "F11" }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "Meta", meta: true }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "w", control: true }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "q", control: true }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "p", control: true }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "PrintScreen" }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "F5" }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "r", control: true }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "ArrowLeft", alt: true }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "c", control: true }, strictPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "v", control: true }, strictPolicy)).toBe(true);

    // Normal typing remains allowed
    expect(shouldBlockInputEvent({ key: "a" }, strictPolicy)).toBe(false);
    expect(shouldBlockInputEvent({ key: "Enter" }, strictPolicy)).toBe(false);
    expect(shouldBlockInputEvent({ key: "Tab" }, strictPolicy)).toBe(false);

    // Isolated clipboard allows in-app Ctrl+C/V while system clipboard is cleared on boundaries
    const isolatedPolicy: InputLockdownPolicy = {
      ...strictPolicy,
      allowReload: true,
      clipboardPolicy: "isolated",
    };
    expect(shouldBlockInputEvent({ key: "c", control: true }, isolatedPolicy)).toBe(false);
    expect(shouldBlockInputEvent({ key: "r", control: true }, isolatedPolicy)).toBe(false);

    // Before exam starts, DevTools is still blocked while normal shortcuts work
    const preExamPolicy: InputLockdownPolicy = { ...strictPolicy, examActive: false };
    expect(shouldBlockInputEvent({ key: "F12" }, preExamPolicy)).toBe(true);
    expect(shouldBlockInputEvent({ key: "v", control: true }, preExamPolicy)).toBe(false);
  });
});

describe("Windows Agent Spoofing", () => {
  test("SPOOF_UA and SPOOF_OS_NAME identify as Windows SEB client", () => {
    expect(SPOOF_UA).toContain("Windows NT 10.0; Win64; x64");
    expect(SPOOF_UA).toContain("SEB/");
    expect(SPOOF_OS_NAME).toContain("Windows");
  });

  test("buildWindowsSpoofScript overrides navigator.platform and navigator.userAgentData", async () => {
    const mockProto = { platform: "Linux x86_64" };
    const mockNav = Object.create(mockProto) as {
      platform: string;
      oscpu?: string;
      userAgentData?: {
        platform: string;
        mobile: boolean;
        brands: Array<{ brand: string; version: string }>;
        toJSON: () => { platform: string; mobile: boolean };
        getHighEntropyValues: (hints: string[]) => Promise<Record<string, unknown>>;
      };
    };

    const fn = new Function("globalThis", buildWindowsSpoofScript());
    fn({ navigator: mockNav });

    expect(mockNav.platform).toBe("Win32");
    expect(mockNav.oscpu).toBe("Windows NT 10.0; Win64; x64");
    expect(mockNav.userAgentData?.platform).toBe("Windows");
    expect(mockNav.userAgentData?.mobile).toBe(false);
    expect(mockNav.userAgentData?.toJSON().platform).toBe("Windows");

    const high = await mockNav.userAgentData!.getHighEntropyValues([
      "platform",
      "platformVersion",
      "architecture",
      "bitness",
    ]);
    expect(high.platform).toBe("Windows");
    expect(high.platformVersion).toBe("15.0.0");
    expect(high.architecture).toBe("x86");
    expect(high.bitness).toBe("64");
  });
});
