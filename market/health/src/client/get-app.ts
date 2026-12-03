import { osOf } from "./env.ts";

/** Where iPhones install the app: its TestFlight invitation */
export const IOS_URL = "https://testflight.apple.com/join/H9Xkkjup";
/** The app's latest release page; Android falls back to it when the APK can't be found */
export const ANDROID_PAGE = "https://github.com/zuchiangmai/PhysiMind/releases/latest";

const RELEASE_API = "https://api.github.com/repos/zuchiangmai/PhysiMind/releases/latest";
const DOWNLOAD = "https://github.com/zuchiangmai/PhysiMind/releases/download/";
const SENT_TO_APP: ReadonlySet<string> = new Set();
const STAY_KEY = "health:stay-on-web";

/**
 * The self-service page (`s/<device>`) that opening sends to the app's download page, or null. No page is sent while the
 * app is not offered; when one is, only phones and tablets (iOS, Android) are sent, and `?web` or having chosen to stay
 * on the web keeps the web page.
 */
export function sentToApp(sub: string, search: string, ua: string, stay: boolean): string | null {
  const m = /^s\/([^/]+)\/?$/.exec(sub);
  if (!m || !SENT_TO_APP.has(m[1] as string)) return null;
  if (stay || osOf(ua) === "other" || new URLSearchParams(search).has("web")) return null;
  return m[1] as string;
}

/** Whether this browser chose to stay on the web and never be shown the app's download page again */
export function staysOnWeb(): boolean {
  try {
    return localStorage.getItem(STAY_KEY) === "1";
  } catch {
    return false;
  }
}

/** Remembers that this browser stays on the web from now on */
export function stayOnWeb(): void {
  try {
    localStorage.setItem(STAY_KEY, "1");
  } catch {}
}

/** The download page's address for a path ending in `s/<device>` */
export function appPageOf(pathname: string, device: string): string {
  return `${pathname.replace(/s\/[^/]+\/?$/, "app")}?from=${encodeURIComponent(device)}`;
}

/** The web self-service page's address for the download page's path, marked to stay on the web */
export function webPageOf(pathname: string, device: string): string {
  return `${pathname.replace(/app\/?$/, `s/${device}`)}?web=1`;
}

/** The release's APK download from the GitHub release JSON, or null when it has none */
export function apkOf(release: unknown): string | null {
  if (!release || typeof release !== "object") return null;
  const assets = (release as { assets?: unknown }).assets;
  if (!Array.isArray(assets)) return null;
  for (const a of assets) {
    const url = a && typeof a === "object" ? (a as { browser_download_url?: unknown }).browser_download_url : null;
    if (typeof url === "string" && url.startsWith(DOWNLOAD) && url.endsWith(".apk")) return url;
  }
  return null;
}

/** Looks up the latest APK, giving up after `ms` */
export async function latestApk(fetch: typeof globalThis.fetch, ms = 5000): Promise<string | null> {
  try {
    const r = await fetch(RELEASE_API, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(ms) });
    return r.ok ? apkOf(await r.json()) : null;
  } catch {
    return null;
  }
}
