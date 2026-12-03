import crypto from "crypto";

export function sha256Hex(data: string | Buffer): string {
  return crypto.createHash("sha256").update(data).digest("hex");
}

export function hmacSha256Hex(key: string | Buffer, data: string | Buffer): string {
  return crypto.createHmac("sha256", key).update(data).digest("hex");
}

export function randomBytesHex(len: number): string {
  return crypto.randomBytes(len).toString("hex");
}

export function sortKeys<T>(obj: T): T {
  if (typeof obj !== "object" || obj === null) return obj;
  if (Array.isArray(obj)) return obj.map(sortKeys) as unknown as T;
  const sorted: Record<string, unknown> = {};
  Object.keys(obj as Record<string, unknown>)
    .sort((a, b) => a.localeCompare(b))
    .forEach((k) => {
      sorted[k] = sortKeys((obj as Record<string, unknown>)[k]);
    });
  return sorted as T;
}

function toJsonValue(v: unknown): string {
  if (v === null || v === undefined) return "null";
  if (typeof v === "boolean") return v ? "true" : "false";
  if (typeof v === "number") return String(v);
  if (Array.isArray(v)) return jsonArray(v);
  if (typeof v === "object") {
    if (Buffer.isBuffer(v)) return '"' + v.toString("base64") + '"';
    return jsonDict(v as Record<string, unknown>);
  }
  return '"' + String(v) + '"';
}

export function jsonDict(obj: Record<string, unknown>): string {
  const keys = Object.keys(obj).sort((a, b) => a.localeCompare(b));
  const parts: string[] = [];
  for (const k of keys) {
    if (k === "originatorVersion") continue;
    const v = obj[k];
    if (v === null || v === undefined) continue;
    parts.push('"' + k + '":' + toJsonValue(v));
  }
  return "{" + parts.join(",") + "}";
}

function jsonArray(arr: unknown[]): string {
  return "[" + arr.map(toJsonValue).join(",") + "]";
}

export function computeConfigKey(settingsDict: Record<string, unknown>): string {
  const sorted = sortKeys(settingsDict);
  const jsonStr = jsonDict(sorted);
  return sha256Hex(jsonStr);
}

export function computeBrowserExamKey(settingsXml: string, saltHex: string): string {
  const saltBuf = Buffer.from(saltHex, "hex");
  return hmacSha256Hex(saltBuf, settingsXml);
}

export function computeHeaderRequestHash(bekHex: string, url: string): string {
  const urlNoFragment = url.replace(/#.*$/, "");
  return sha256Hex(urlNoFragment + bekHex);
}

export function computeHeaderConfigKeyHash(ckHex: string, url: string): string {
  const urlNoFragment = url.replace(/#.*$/, "");
  return sha256Hex(urlNoFragment + ckHex);
}
