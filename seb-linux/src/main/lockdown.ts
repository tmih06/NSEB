export type ClipboardPolicy = "allow" | "block" | "isolated";

export interface UrlFilterRule {
  active: boolean;
  action: "allow" | "block";
  expression: string;
  regex: boolean;
}

export interface DisplayBounds {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface DisplayInfo {
  id: number;
  bounds: DisplayBounds;
}

export interface DisplayViolation {
  count: number;
  maxAllowed: number;
  extraDisplays: DisplayInfo[];
}

export interface KeyInputLike {
  type?: string;
  key: string;
  code?: string;
  control?: boolean;
  alt?: boolean;
  shift?: boolean;
  meta?: boolean;
}

export interface InputLockdownPolicy {
  examActive: boolean;
  allowReload: boolean;
  allowBackForward: boolean;
  allowPrint: boolean;
  enablePrintScreen: boolean;
  clipboardPolicy: ClipboardPolicy;
}

const SIMPLIFIED_URL_RE =
  /^(?:([^:]*):\/\/)?(?:([^:@]*)(?::([^@]*))?@)?([^/:?#]*)(?::([0-9*]*))?([^?#]*)(?:\?([^#]*))?(?:#(.*))?$/;

function escapeRegex(str: string): string {
  return str.replace(/[.+?^${}()|[\]\\]/g, "\\$&");
}

function wildcardToRegex(pattern: string): RegExp {
  const escaped = escapeRegex(pattern).replace(/\*/g, ".*");
  return new RegExp(`^${escaped}$`, "i");
}

export function parseUrlFilterRules(raw: unknown): UrlFilterRule[] {
  if (!Array.isArray(raw)) return [];
  const rules: UrlFilterRule[] = [];

  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const dict = item as Record<string, unknown>;
    const active = dict.active === true || dict.active === 1;
    const expression = typeof dict.expression === "string" ? dict.expression.trim() : "";
    if (!active || !expression) continue;

    // Canonical SEB mapping: action === 1 -> Allow, 0 -> Block.
    const action = dict.action === 1 || dict.action === "allow" ? "allow" : "block";
    const regex = dict.regex === true || dict.regex === 1;
    rules.push({ active: true, action, expression, regex });
  }

  return rules;
}

function matchesSimplifiedExpression(urlStr: string, expression: string): boolean {
  let parsed: URL;
  try {
    parsed = new URL(urlStr);
  } catch {
    return false;
  }

  const m = expression.match(SIMPLIFIED_URL_RE);
  if (!m) return false;

  const [, scheme, user, pass, host, port, pathname, query, fragment] = m;

  if (scheme && scheme !== "*") {
    const actualScheme = parsed.protocol.replace(/:$/, "");
    if (!wildcardToRegex(scheme).test(actualScheme)) return false;
  }

  if (user || pass) {
    const expectedInfo = pass ? `${user}:${pass}` : user;
    const actualInfo = parsed.password ? `${parsed.username}:${parsed.password}` : parsed.username;
    if (!wildcardToRegex(expectedInfo).test(actualInfo)) return false;
  }

  if (host && host !== "*") {
    // Allow ".example.com" to match both "example.com" and subdomains.
    if (host.startsWith(".")) {
      const bare = host.slice(1).toLowerCase();
      const actualHost = parsed.hostname.toLowerCase();
      if (actualHost !== bare && !actualHost.endsWith(`.${bare}`)) return false;
    } else if (!wildcardToRegex(host).test(parsed.hostname)) {
      return false;
    }
  }

  if (port && port !== "*") {
    const actualPort = parsed.port || (parsed.protocol === "https:" ? "443" : parsed.protocol === "http:" ? "80" : "");
    if (actualPort !== port) return false;
  }

  if (pathname && pathname !== "/" && pathname !== "/*") {
    if (!wildcardToRegex(pathname).test(parsed.pathname)) return false;
  }

  if (query && query !== "*") {
    const actualQuery = parsed.search.replace(/^\?/, "");
    if (!wildcardToRegex(query).test(actualQuery)) return false;
  }

  if (fragment && fragment !== "*") {
    const actualHash = parsed.hash.replace(/^#/, "");
    if (!wildcardToRegex(fragment).test(actualHash)) return false;
  }

  return true;
}

function matchesRule(urlStr: string, rule: UrlFilterRule): boolean {
  if (rule.regex) {
    try {
      return new RegExp(rule.expression, "i").test(urlStr);
    } catch {
      return false;
    }
  }
  return matchesSimplifiedExpression(urlStr, rule.expression);
}

/**
 * Evaluates canonical SEB URL filter rules:
 * 1. Block rules take precedence over Allow rules.
 * 2. Allow rules permit matching URLs.
 * 3. Default is block when no rule matches.
 */
export function isUrlAllowed(
  urlStr: string,
  rules: UrlFilterRule[],
  quitUrl?: string | null,
): boolean {
  if (!urlStr || urlStr === "about:blank") return true;
  if (matchesQuitUrl(urlStr, quitUrl ?? null)) return true;

  const activeRules = rules.filter((r) => r.active);
  for (const rule of activeRules) {
    if (rule.action === "block" && matchesRule(urlStr, rule)) {
      return false;
    }
  }
  for (const rule of activeRules) {
    if (rule.action === "allow" && matchesRule(urlStr, rule)) {
      return true;
    }
  }
  return false;
}

export function normalizeUrlForMatch(urlStr: string): string {
  const trimmed = urlStr.trim();
  if (!trimmed) return "";
  try {
    const u = new URL(trimmed);
    u.hash = "";
    const normalized = u.toString();
    return normalized.endsWith("/") && u.pathname === "/" ? normalized.slice(0, -1) : normalized;
  } catch {
    return trimmed.replace(/#.*$/, "").replace(/\/$/, "");
  }
}

export function matchesQuitUrl(urlStr: string, quitUrl: string | null): boolean {
  if (!urlStr || !quitUrl) return false;
  const target = normalizeUrlForMatch(quitUrl);
  if (!target) return false;
  return normalizeUrlForMatch(urlStr).toLowerCase() === target.toLowerCase();
}

function sameBounds(a: DisplayBounds, b: DisplayBounds): boolean {
  return a.x === b.x && a.y === b.y && a.width === b.width && a.height === b.height;
}

export function checkDisplayViolation(
  displays: DisplayInfo[],
  primaryDisplayId: number,
  allowedMax: number,
  allowMirroring: boolean,
): DisplayViolation | null {
  const maxAllowed = Math.max(1, allowedMax);
  if (displays.length <= maxAllowed) return null;

  const primary = displays.find((d) => d.id === primaryDisplayId) ?? displays[0];
  if (allowMirroring && primary && displays.every((d) => sameBounds(d.bounds, primary.bounds))) {
    return null;
  }

  const extraDisplays = displays.filter((d) => d.id !== primary.id);
  return {
    count: displays.length,
    maxAllowed,
    extraDisplays,
  };
}

export function shouldBlockInputEvent(
  input: KeyInputLike,
  policy: InputLockdownPolicy,
): boolean {
  if (input.type && input.type !== "keyDown") return false;

  const key = (input.key || "").toLowerCase();
  const code = (input.code || "").toLowerCase();
  const ctrl = !!input.control;
  const alt = !!input.alt;
  const shift = !!input.shift;
  const meta = !!input.meta;

  // Always block DevTools / view-source even on the JoinCard screen.
  if (key === "f12" || code === "f12") return true;
  if (ctrl && shift && (key === "i" || key === "j" || key === "c")) return true;
  if (ctrl && key === "u") return true;

  if (!policy.examActive) return false;

  // Block OS / window-switch / fullscreen-exit shortcuts.
  if (key === "f11" || code === "f11") return true;
  if (meta || key === "meta" || key === "super" || key === "os") return true;
  if (alt && (key === "f4" || key === "tab" || key === "escape" || key === "f1" || key === "f2" || key === "f10")) {
    return true;
  }
  if (ctrl && alt) return true;
  if (ctrl && (key === "w" || key === "q" || key === "n" || key === "t" || key === "tab" || key === "f4")) {
    return true;
  }
  if (ctrl && (key === "s" || key === "o" || key === "h" || key === "j")) return true;

  // Print & screenshot protection.
  if (!policy.allowPrint && ctrl && key === "p") return true;
  if (!policy.enablePrintScreen && (key === "printscreen" || code === "printscreen")) return true;

  // Reload protection when disabled by exam config.
  if (!policy.allowReload && (key === "f5" || code === "f5" || (ctrl && key === "r"))) {
    return true;
  }

  // Back/forward navigation shortcuts when disabled by exam config.
  if (!policy.allowBackForward) {
    if (alt && (key === "arrowleft" || key === "arrowright")) return true;
    if (key === "browserback" || key === "browserforward") return true;
  }

  // Clipboard shortcuts when policy is strict "block".
  if (policy.clipboardPolicy === "block") {
    if (ctrl && (key === "c" || key === "v" || key === "x" || key === "insert")) return true;
    if (shift && key === "insert") return true;
  }

  return false;
}
