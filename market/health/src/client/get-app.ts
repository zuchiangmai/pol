/** Where iPhones install the app: its TestFlight invitation */
export const IOS_URL = "https://testflight.apple.com/join/H9Xkkjup";
/** The app's latest release page; Android falls back to it when the APK can't be found */
export const ANDROID_PAGE = "https://github.com/zuchiangmai/PhysiMind/releases/latest";

const RELEASE_API = "https://api.github.com/repos/zuchiangmai/PhysiMind/releases/latest";
const DOWNLOAD = "https://github.com/zuchiangmai/PhysiMind/releases/download/";
const SENT_TO_APP = new Set(["seca-mbca-01", "forcedecks-01"]);

/** The self-service page (`s/<device>`) that opening sends to the app's download page, or null; `?web` keeps the web page */
export function sentToApp(sub: string, search: string): string | null {
  const m = /^s\/([^/]+)\/?$/.exec(sub);
  if (!m || !SENT_TO_APP.has(m[1] as string)) return null;
  return new URLSearchParams(search).has("web") ? null : (m[1] as string);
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
