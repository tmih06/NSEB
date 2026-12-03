import zlib from "zlib";

// Canonical 4-character SEB binary block prefixes — matches seb-mac/seb-win/seb-server.
//   pswd : password-encrypted
//   pwcc : password-configure-client encrypted
//   plnd : plain (still gzipped) data
//   pkhs : public key hash (asymmetric)
//   phsk : public key hash (symmetric inner)
export const BLOCK_PREFIX = {
  Password: "pswd",
  PasswordConfigureClient: "pwcc",
  PlainData: "plnd",
  PublicKey: "pkhs",
  PublicKeySymmetric: "phsk",
} as const;

const ALL_BLOCK_PREFIXES = new Set<string>(Object.values(BLOCK_PREFIX));
export const ENCRYPTED_BLOCK_PREFIXES = new Set<string>([
  BLOCK_PREFIX.Password,
  BLOCK_PREFIX.PasswordConfigureClient,
  BLOCK_PREFIX.PublicKey,
  BLOCK_PREFIX.PublicKeySymmetric,
]);

export type PlistDict = Record<string, unknown>;

export interface LoadedSebConfig {
  dict: PlistDict;
  format: "xml" | "binary";
}

function isGzipBuffer(buf: Buffer | null | undefined): boolean {
  return !!buf && buf.length >= 2 && buf[0] === 0x1f && buf[1] === 0x8b;
}

function parseBinaryConfig(buf: Buffer): PlistDict | null {
  if (!buf || buf.length < 4) return null;

  // SEB ".seb" files are always at least gzipped once on the outside, even for
  // the "plain" plnd block.
  let working = buf;
  if (isGzipBuffer(working)) {
    try {
      working = zlib.gunzipSync(working);
    } catch {
      return null;
    }
  }

  if (working.length < 4) return null;
  const prefix = working.subarray(0, 4).toString("ascii");

  if (!ALL_BLOCK_PREFIXES.has(prefix)) {
    return parseXmlPlist(working);
  }

  if (ENCRYPTED_BLOCK_PREFIXES.has(prefix)) {
    return null;
  }

  let inner = working.subarray(4);
  if (isGzipBuffer(inner)) {
    try {
      inner = zlib.gunzipSync(inner);
    } catch {
      return null;
    }
  }

  const xmlStart = findPlistStart(inner);
  if (xmlStart === -1) return null;
  return parseXmlPlist(inner.subarray(xmlStart));
}

function findPlistStart(buf: Buffer): number {
  const str = buf.toString("utf-8");
  const idx = str.indexOf("<plist");
  if (idx !== -1) return idx;
  return str.indexOf("<?xml");
}

interface KeyValueNode {
  _kv: true;
  key: string;
  value: unknown;
}

function isKeyValueNode(val: unknown): val is KeyValueNode {
  return !!val && typeof val === "object" && "_kv" in val && (val as KeyValueNode)._kv === true;
}

class PlistParser {
  private str: string;
  private pos = 0;

  constructor(str: string) {
    this.str = str;
  }

  private readTo(c: string): void {
    while (this.pos < this.str.length && this.str[this.pos] !== c) {
      this.pos++;
    }
  }

  private readPast(c: string): void {
    this.readTo(c);
    if (this.pos < this.str.length) this.pos++;
  }

  private readOpenTag(): { tag: string | null; selfClosing: boolean } {
    const start = this.pos;
    this.readPast(">");
    const raw = this.str.slice(start, this.pos);
    const selfClosing = raw.endsWith("/>") || raw.endsWith("/ >");
    const m = raw.match(/^<\s*([a-zA-Z_-]+)/);
    if (!m) return { tag: null, selfClosing: false };
    return { tag: m[1].toLowerCase(), selfClosing };
  }

  private readTextContent(parentTag: string): string {
    const closeTag = "</" + parentTag + ">";
    const closeTagLen = closeTag.length;
    const start = this.pos;
    while (this.pos < this.str.length) {
      if (this.str[this.pos] === "<") {
        const slice = this.str.slice(this.pos, this.pos + closeTagLen);
        if (slice.toLowerCase() === closeTag.toLowerCase()) {
          const text = this.str.slice(start, this.pos).trim();
          this.pos += closeTagLen;
          return text;
        }
      }
      this.pos++;
    }
    return this.str.slice(start).trim();
  }

  parseValue(): unknown {
    while (this.pos < this.str.length) {
      if (this.str[this.pos] !== "<") {
        this.pos++;
        continue;
      }

      if (
        this.str[this.pos + 1] === "/" ||
        this.str.slice(this.pos, this.pos + 6) === "</dict" ||
        this.str.slice(this.pos, this.pos + 7) === "</array" ||
        this.str.slice(this.pos, this.pos + 7) === "</plist"
      ) {
        return undefined;
      }

      const { tag, selfClosing } = this.readOpenTag();
      if (!tag) {
        this.pos++;
        continue;
      }

      switch (tag) {
        case "key": {
          const key = this.readTextContent("key");
          const v = this.parseValue();
          if (v !== undefined) {
            return { _kv: true, key, value: v } satisfies KeyValueNode;
          }
          return undefined;
        }
        case "dict": {
          if (selfClosing) return {};
          const d: PlistDict = {};
          while (this.pos < this.str.length) {
            const saved = this.pos;
            if (
              this.str[this.pos] === "<" &&
              (this.str.slice(this.pos, this.pos + 6) === "</dict" ||
                this.str.slice(this.pos, this.pos + 7) === "</dict ")
            ) {
              this.readPast(">");
              break;
            }
            if (
              this.str.slice(this.pos, this.pos + 2) === "</" &&
              this.str.slice(this.pos, this.pos + 2) !== "<!"
            ) {
              this.readPast(">");
              break;
            }
            const kv = this.parseValue();
            if (isKeyValueNode(kv)) {
              d[kv.key] = kv.value;
            }
            if (this.pos === saved) {
              this.pos++;
            }
          }
          return d;
        }
        case "array": {
          // A self-closing <array/> has no contents and no closing tag — return
          // an empty array immediately so the caller continues parsing the
          // following key/value pairs.
          if (selfClosing) return [];
          const arr: unknown[] = [];
          while (this.pos < this.str.length) {
            const saved = this.pos;
            if (
              this.str[this.pos] === "<" &&
              (this.str.slice(this.pos, this.pos + 7) === "</array" ||
                this.str.slice(this.pos, this.pos + 8) === "</array ")
            ) {
              this.readPast(">");
              break;
            }
            if (
              this.str.slice(this.pos, this.pos + 2) === "</" &&
              this.str.slice(this.pos, this.pos + 2) !== "<!" &&
              this.str.slice(this.pos, this.pos + 7) !== "</array" &&
              this.str.slice(this.pos, this.pos + 8) !== "</array "
            ) {
              break;
            }
            const v = this.parseValue();
            if (v !== undefined) {
              arr.push(isKeyValueNode(v) ? v.value : v);
            }
            if (this.pos === saved) {
              this.pos++;
            }
          }
          return arr;
        }
        case "string":
          if (selfClosing) return "";
          return this.readTextContent("string");
        case "integer":
          if (selfClosing) return 0;
          return parseInt(this.readTextContent("integer"), 10);
        case "real":
          if (selfClosing) return 0.0;
          return parseFloat(this.readTextContent("real"));
        case "true":
          if (!selfClosing) this.readTextContent("true");
          return true;
        case "false":
          if (!selfClosing) this.readTextContent("false");
          return false;
        case "data": {
          if (selfClosing) return Buffer.from("");
          const val = this.readTextContent("data");
          try {
            return Buffer.from(val.replace(/\s/g, ""), "base64");
          } catch {
            return Buffer.from("");
          }
        }
        case "plist":
          if (selfClosing) return {};
          return this.parseValue();
        case "?xml":
        case "!doctype":
          this.readPast(">");
          break;
        default:
          if (!selfClosing) {
            this.readTextContent(tag);
          }
          break;
      }
    }
    return undefined;
  }
}

export function parseXmlPlist(buf: Buffer | string): PlistDict {
  const str = Buffer.isBuffer(buf) ? buf.toString("utf-8") : String(buf);
  const parser = new PlistParser(str);
  const result = parser.parseValue();
  if (isKeyValueNode(result) && result.key === "plist") {
    return (result.value as PlistDict) || {};
  }
  if (result && !isKeyValueNode(result) && typeof result === "object" && !Array.isArray(result)) {
    return result as PlistDict;
  }
  if (isKeyValueNode(result)) {
    return { [result.key]: result.value };
  }
  return (result as PlistDict) || {};
}

function safeGunzipPeek(buf: Buffer): Buffer | null {
  try {
    return zlib.gunzipSync(buf).subarray(0, 16);
  } catch {
    return null;
  }
}

export function loadConfig(fileBuffer: Buffer): LoadedSebConfig | null {
  if (!fileBuffer || fileBuffer.length === 0) return null;

  // Inspect the uncompressed head when the buffer is gzipped so raw XML saved
  // as gzip (e.g. from seb-server) is routed to the XML parser.
  const headBuf = isGzipBuffer(fileBuffer)
    ? safeGunzipPeek(fileBuffer)
    : fileBuffer.subarray(0, 16);
  const head = headBuf ? headBuf.toString("utf-8").trimStart() : "";

  if (head.startsWith("<?xml") || head.startsWith("<plist")) {
    const xmlBuf = isGzipBuffer(fileBuffer) ? zlib.gunzipSync(fileBuffer) : fileBuffer;
    return { dict: parseXmlPlist(xmlBuf), format: "xml" };
  }

  const dict = parseBinaryConfig(fileBuffer);
  if (dict) {
    return { dict, format: "binary" };
  }
  return null;
}

export function getString(dict: PlistDict, key: string): string | undefined;
export function getString(dict: PlistDict, key: string, defaultValue: string): string;
export function getString(dict: PlistDict, key: string, defaultValue: null): string | null;
export function getString(
  dict: PlistDict,
  key: string,
  defaultValue?: string | null,
): string | null | undefined {
  const v = dict[key];
  if (typeof v === "string") return v;
  if (Buffer.isBuffer(v)) return v.toString("utf-8");
  return defaultValue;
}

export function getBool(dict: PlistDict, key: string, defaultValue?: boolean): boolean | undefined {
  const v = dict[key];
  if (typeof v === "boolean") return v;
  if (typeof v === "number") return v !== 0;
  return defaultValue;
}

export function getInt(dict: PlistDict, key: string, defaultValue: number): number;
export function getInt(dict: PlistDict, key: string, defaultValue?: number): number | undefined;
export function getInt(dict: PlistDict, key: string, defaultValue?: number): number | undefined {
  const v = dict[key];
  if (typeof v === "number") return v;
  return defaultValue;
}
