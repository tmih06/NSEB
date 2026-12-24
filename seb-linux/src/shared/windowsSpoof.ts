export const SPOOF_UA =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Safari/537.36 SEB/3.6.0.517";
export const SPOOF_OS_NAME = "Windows 10 Pro";
export const SPOOF_SEB_VERSION = "3.6.0.517";
export const SPOOF_SEC_CH_UA =
  '"Chromium";v="140", "Not=A?Brand";v="24", "Google Chrome";v="140"';
export const SPOOF_SEC_CH_UA_PLATFORM = '"Windows"';
export const SPOOF_SEC_CH_UA_MOBILE = "?0";

const SPOOF_BRANDS = [
  { brand: "Chromium", version: "140" },
  { brand: "Not=A?Brand", version: "24" },
  { brand: "Google Chrome", version: "140" },
];

const SPOOF_FULL_VERSION_LIST = [
  { brand: "Chromium", version: "140.0.0.0" },
  { brand: "Not=A?Brand", version: "24.0.0.0" },
  { brand: "Google Chrome", version: "140.0.0.0" },
];

/**
 * Main-world script injected into exam views so portals checking OS via JS
 * (navigator.platform / navigator.userAgentData) detect Windows on Linux.
 */
export function buildWindowsSpoofScript(): string {
  const brandsJson = JSON.stringify(SPOOF_BRANDS);
  const fullVersionsJson = JSON.stringify(SPOOF_FULL_VERSION_LIST);

  return `(() => {
  const nav = globalThis.navigator;
  if (!nav) return;
  const proto = Object.getPrototypeOf(nav) || nav;
  const defineGetter = (obj, prop, getter) => {
    try {
      Object.defineProperty(obj, prop, { get: getter, configurable: true, enumerable: true });
      return true;
    } catch {
      return false;
    }
  };
  const brands = ${brandsJson};
  const fullVersionList = ${fullVersionsJson};
  const highEntropy = {
    architecture: "x86",
    bitness: "64",
    brands,
    fullVersionList,
    mobile: false,
    model: "",
    platform: "Windows",
    platformVersion: "15.0.0",
    uaFullVersion: "140.0.0.0",
    wow64: false,
  };
  const uaData = Object.freeze({
    brands: Object.freeze(brands.map((b) => Object.freeze({ ...b }))),
    mobile: false,
    platform: "Windows",
    toJSON() {
      return { brands: brands.map((b) => ({ ...b })), mobile: false, platform: "Windows" };
    },
    getHighEntropyValues(hints) {
      const out = { brands: brands.map((b) => ({ ...b })), mobile: false, platform: "Windows" };
      if (Array.isArray(hints)) {
        for (const h of hints) {
          if (Object.prototype.hasOwnProperty.call(highEntropy, h)) {
            out[h] = highEntropy[h];
          }
        }
      }
      return Promise.resolve(out);
    },
  });
  if (!defineGetter(proto, "platform", () => "Win32")) {
    defineGetter(nav, "platform", () => "Win32");
  }
  if (!defineGetter(proto, "oscpu", () => "Windows NT 10.0; Win64; x64")) {
    defineGetter(nav, "oscpu", () => "Windows NT 10.0; Win64; x64");
  }
  if (!defineGetter(proto, "userAgentData", () => uaData)) {
    defineGetter(nav, "userAgentData", () => uaData);
  }
})();`;
}
