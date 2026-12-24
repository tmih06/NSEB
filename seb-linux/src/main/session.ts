import fs from "fs";
import os from "os";
import * as crypto from "./crypto";
import * as configParser from "./configParser";
import type { PlistDict } from "./configParser";
import { parseUrlFilterRules, type ClipboardPolicy, type UrlFilterRule } from "./lockdown";
import type { JoinExamPayload, SebServerConfiguration, SebServerInfo } from "../shared/types";

export class SebSession {
  settings: PlistDict = {};
  startUrl: string | null = null;
  configKey: string | null = null;
  browserExamKey: string | null = null;
  serverBrowserExamKey: string | null = null;
  examKeySalt: string | null = null;
  quitPassword: string | null = null;
  quitUrl: string | null = null;
  quitUrlConfirm = true;
  sebServerUrl: string | null = null;
  sebServerOauth2 = false;
  sebServerConfiguration: SebServerConfiguration | null = null;
  userAgent: string | null = null;
  urlFilterEnable = false;
  urlFilterEnableContentFilter = false;
  urlFilterRules: UrlFilterRule[] = [];
  allowQuit = true;
  hasSettingsPassword = false;
  allowedDisplaysMaxNumber = 1;
  allowDisplayMirroring = false;
  allowBrowsingBackForward = false;
  browserWindowAllowReload = true;
  showReloadButton = true;
  allowDownloads = false;
  allowUploads = false;
  allowPrint = false;
  blockPopUpWindows = true;
  newBrowserWindowByLinkPolicy = 1;
  enablePrintScreen = false;
  allowScreenSharing = false;
  clipboardPolicy: ClipboardPolicy = "isolated";

  loadFromFile(filePath: string): this {
    const buf = fs.readFileSync(filePath);
    return this.loadFromBuffer(buf);
  }

  loadFromBuffer(buf: Buffer): this {
    const result = configParser.loadConfig(buf);
    if (!result) throw new Error("Failed to parse SEB config file");
    this.settings = result.dict;
    this._extractSettings();
    this._computeKeys();
    return this;
  }

  loadFromUrl(url: string): this {
    this.startUrl = url;
    return this;
  }

  loadFromManualEntry({ startUrl, browserExamKey, quitPassword }: JoinExamPayload): this {
    this.startUrl = startUrl;
    this.settings = { startURL: startUrl };
    if (browserExamKey) {
      this.browserExamKey = browserExamKey;
      this.serverBrowserExamKey = browserExamKey;
    }
    if (quitPassword) {
      this.quitPassword = crypto.sha256Hex(quitPassword);
    }
    this.allowQuit = true;
    this.allowedDisplaysMaxNumber = 1;
    this.allowDisplayMirroring = false;
    this.allowBrowsingBackForward = false;
    this.browserWindowAllowReload = true;
    this.showReloadButton = true;
    this.allowDownloads = false;
    this.allowUploads = false;
    this.allowPrint = false;
    this.blockPopUpWindows = true;
    this.enablePrintScreen = false;
    this.allowScreenSharing = false;
    this.clipboardPolicy = "isolated";
    return this;
  }

  private _extractSettings(): void {
    const s = this.settings;

    this.startUrl = configParser.getString(s, "startURL", null);
    this.quitPassword =
      configParser.getString(s, "hashedQuitPassword", null) ||
      configParser.getString(s, "quitPassword", null);
    this.quitUrl = configParser.getString(s, "quitURL", null);
    this.quitUrlConfirm = configParser.getBool(s, "quitURLConfirm", true) ?? true;
    this.allowQuit = configParser.getBool(s, "allowQuit", true) ?? true;
    this.hasSettingsPassword = !!configParser.getString(s, "hashedSettingsPassword", null);

    if (!this.startUrl) {
      const urls = s["startURLs"];
      if (Array.isArray(urls) && urls.length > 0) {
        const first = urls[0] as string | { url?: string; startURL?: string };
        this.startUrl =
          typeof first === "string" ? first : first.url || first.startURL || null;
      }
    }

    this.sebServerUrl = configParser.getString(s, "sebServerURL", null);
    this.sebServerOauth2 = configParser.getBool(s, "sebServerOauth2", false) ?? false;
    this.sebServerConfiguration = this._extractServerConfiguration(s);

    const uaDesktop = configParser.getString(s, "browserUserAgentWinDesktopModeCustom", null);
    const uaTouch = configParser.getString(s, "browserUserAgentWinTouchModeCustom", null);
    const uaMac = configParser.getString(s, "browserUserAgentMacCustom", null);
    const uaGeneric = configParser.getString(s, "browserUserAgent", null);
    const uaDesktopMode = configParser.getInt(s, "browserUserAgentWinDesktopMode", 0);
    const uaTouchMode = configParser.getInt(s, "browserUserAgentWinTouchMode", 0);
    const uaMacMode = configParser.getInt(s, "browserUserAgentMac", 0);

    if (uaDesktopMode === 1 && uaDesktop) this.userAgent = uaDesktop;
    else if (uaTouchMode === 2 && uaTouch) this.userAgent = uaTouch;
    else if (uaMacMode === 1 && uaMac) this.userAgent = uaMac;
    else if (uaGeneric) this.userAgent = uaGeneric;

    this.urlFilterEnable = configParser.getBool(s, "URLFilterEnable", false) ?? false;
    this.urlFilterEnableContentFilter =
      configParser.getBool(s, "URLFilterEnableContentFilter", false) ?? false;
    this.urlFilterRules = parseUrlFilterRules(s["URLFilterRules"] ?? s["urlFilterRules"]);

    this.allowedDisplaysMaxNumber = Math.max(
      1,
      configParser.getInt(s, "allowedDisplaysMaxNumber", 1),
    );
    this.allowDisplayMirroring = configParser.getBool(s, "allowDisplayMirroring", false) ?? false;
    this.allowBrowsingBackForward =
      configParser.getBool(s, "allowBrowsingBackForward", false) ?? false;
    this.browserWindowAllowReload =
      configParser.getBool(s, "browserWindowAllowReload", true) ?? true;
    this.showReloadButton = configParser.getBool(s, "showReloadButton", true) ?? true;

    const allowDownUploads = configParser.getBool(s, "allowDownUploads", false) ?? false;
    this.allowDownloads = configParser.getBool(s, "allowDownloads") ?? allowDownUploads;
    this.allowUploads = configParser.getBool(s, "allowUploads") ?? allowDownUploads;
    this.allowPrint = configParser.getBool(s, "allowPrint", false) ?? false;
    this.blockPopUpWindows = configParser.getBool(s, "blockPopUpWindows", true) ?? true;
    this.newBrowserWindowByLinkPolicy = configParser.getInt(
      s,
      "newBrowserWindowByLinkPolicy",
      1,
    );
    this.enablePrintScreen = configParser.getBool(s, "enablePrintScreen", false) ?? false;
    this.allowScreenSharing = configParser.getBool(s, "allowScreenSharing", false) ?? false;

    const rawClipboard = configParser.getInt(s, "clipboardPolicy", 2);
    this.clipboardPolicy =
      rawClipboard === 0 ? "allow" : rawClipboard === 1 ? "block" : "isolated";

    const rawSalt = s["examKeySalt"];
    if (Buffer.isBuffer(rawSalt)) {
      this.examKeySalt = rawSalt.toString("hex");
    } else if (typeof rawSalt === "string") {
      this.examKeySalt = rawSalt;
    } else {
      this.examKeySalt = null;
    }
  }

  private _extractServerConfiguration(settings: PlistDict): SebServerConfiguration | null {
    const config = settings["sebServerConfiguration"];
    if (!config || typeof config !== "object" || Array.isArray(config)) {
      return null;
    }

    const dict = config as PlistDict;
    return {
      institution: configParser.getString(dict, "institution", ""),
      exam: configParser.getString(dict, "exam", ""),
      clientName: configParser.getString(dict, "clientName", ""),
      clientSecret: configParser.getString(dict, "clientSecret", ""),
      apiDiscovery: configParser.getString(dict, "apiDiscovery", "/exam-api/discovery"),
      pingInterval: configParser.getInt(dict, "pingInterval", 1000),
    };
  }

  private _computeKeys(): void {
    if (!this.examKeySalt) {
      this.examKeySalt = crypto.randomBytesHex(32);
    }

    const xmlStr = configToXmlString(this.settings);
    this.browserExamKey = crypto.computeBrowserExamKey(xmlStr, this.examKeySalt);
    this.configKey = crypto.computeConfigKey(this.settings);
  }

  getHeaderRequestHash(url: string): string | null {
    const examKey = this.serverBrowserExamKey || this.browserExamKey;
    if (!examKey) return null;
    return crypto.computeHeaderRequestHash(examKey, url);
  }

  getHeaderConfigKeyHash(url: string): string | null {
    if (!this.configKey) return null;
    return crypto.computeHeaderConfigKeyHash(this.configKey, url);
  }

  setServerBrowserExamKey(browserExamKey: string | null): void {
    this.serverBrowserExamKey = browserExamKey || null;
  }

  canConnectToServer(): boolean {
    const config = this.sebServerConfiguration;
    return !!(
      this.sebServerUrl &&
      config &&
      config.institution &&
      config.clientName &&
      config.clientSecret
    );
  }

  getSeServerInfo(): SebServerInfo {
    return {
      osName: os.platform() + " " + os.release(),
      sebVersion: "0.1.0-linux",
      machineName: os.hostname(),
    };
  }
}

function configToXmlString(settings: PlistDict): string {
  const lines: string[] = [
    '<?xml version="1.0" encoding="UTF-8"?>',
    '<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">',
    '<plist version="1.0">',
    "<dict>",
  ];
  encodeDict(settings, lines, 1);
  lines.push("</dict>");
  lines.push("</plist>");
  return lines.join("\n");
}

function encodeDict(dict: PlistDict, lines: string[], indent: number): void {
  const prefix = "  ".repeat(indent);
  for (const [k, v] of Object.entries(dict)) {
    lines.push(prefix + "<key>" + escapeXml(k) + "</key>");
    encodeValue(v, lines, indent);
  }
}

function encodeValue(v: unknown, lines: string[], indent: number): void {
  const prefix = "  ".repeat(indent);
  if (v === null || v === undefined) {
    lines.push(prefix + "<string></string>");
  } else if (typeof v === "boolean") {
    lines.push(prefix + (v ? "<true/>" : "<false/>"));
  } else if (typeof v === "number") {
    if (Number.isInteger(v)) {
      lines.push(prefix + "<integer>" + v + "</integer>");
    } else {
      lines.push(prefix + "<real>" + v + "</real>");
    }
  } else if (typeof v === "string") {
    lines.push(prefix + "<string>" + escapeXml(v) + "</string>");
  } else if (Buffer.isBuffer(v) || v instanceof Uint8Array) {
    lines.push(prefix + "<data>" + Buffer.from(v).toString("base64") + "</data>");
  } else if (Array.isArray(v)) {
    lines.push(prefix + "<array>");
    for (const item of v) encodeValue(item, lines, indent + 1);
    lines.push(prefix + "</array>");
  } else if (typeof v === "object") {
    lines.push(prefix + "<dict>");
    encodeDict(v as PlistDict, lines, indent + 1);
    lines.push(prefix + "</dict>");
  }
}

function escapeXml(s: unknown): string {
  return String(s)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}
