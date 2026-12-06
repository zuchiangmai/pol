import { osOf } from "./env.ts";

export const IOS_URL = "https://testflight.apple.com/join/H9Xkkjup";
export const ANDROID_PAGE = "https://github.com/zuchiangmai/PhysiMind/releases/latest";

const RELEASE_API = "https://api.github.com/repos/zuchiangmai/PhysiMind/releases/latest";
const DOWNLOAD = "https://github.com/zuchiangmai/PhysiMind/releases/download/";
const SENT_TO_APP: ReadonlySet<string> = new Set();
const STAY_KEY = "health:stay-on-web";

export function sentToApp(sub: string, search: string, ua: string, stay: boolean): string | null {
  const m = /^s\/([^/]+)\/?$/.exec(sub);
  if (!m || !SENT_TO_APP.has(m[1] as string)) return null;
  if (stay || osOf(ua) === "other" || new URLSearchParams(search).has("web")) return null;
  return m[1] as string;
}

export function staysOnWeb(): boolean {
  try {
    return localStorage.getItem(STAY_KEY) === "1";
  } catch {
    return false;
  }
}

export function stayOnWeb(): void {
  try {
    localStorage.setItem(STAY_KEY, "1");
  } catch {}
}

export function appPageOf(pathname: string, device: string): string {
  return `${pathname.replace(/s\/[^/]+\/?$/, "app")}?from=${encodeURIComponent(device)}`;
}

export function webPageOf(pathname: string, device: string): string {
  return `${pathname.replace(/app\/?$/, `s/${device}`)}?web=1`;
}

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

export async function latestApk(fetch: typeof globalThis.fetch, ms = 5000): Promise<string | null> {
  try {
    const r = await fetch(RELEASE_API, { headers: { accept: "application/vnd.github+json" }, signal: AbortSignal.timeout(ms) });
    return r.ok ? apkOf(await r.json()) : null;
  } catch {
    return null;
  }
}
