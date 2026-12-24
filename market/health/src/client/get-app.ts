export const IOS_URL = "https://testflight.apple.com/join/H9Xkkjup";
export const ANDROID_PAGE = "https://github.com/zuchiangmai/PhysiMind/releases/latest";

const RELEASE_API = "https://api.github.com/repos/zuchiangmai/PhysiMind/releases/latest";
const DOWNLOAD = "https://github.com/zuchiangmai/PhysiMind/releases/download/";

export function webPageOf(pathname: string, device: string): string {
  return pathname.replace(/app\/?$/, `s/${device}`);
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
