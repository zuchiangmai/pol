type AppKey =
  | "wechat"
  | "wxwork"
  | "qq"
  | "weibo"
  | "dingtalk"
  | "alipay"
  | "feishu"
  | "douyin"
  | "xiaohongshu"
  | "baidu"
  | "taobao"
  | "facebook"
  | "instagram"
  | "line"
  | "twitter"
  | "tiktok"
  | "snapchat"
  | "linkedin"
  | "whatsapp"
  | "google";

export type Os = "ios" | "android" | "other";
export type Env = { kind: "ok" } | { kind: "framed" } | { kind: "inapp"; app: AppKey | null; os: Os; menu: boolean };

const APPS: readonly [AppKey, RegExp, boolean][] = [
  ["wxwork", /\bwxwork\//i, true],
  ["wechat", /MicroMessenger\//i, true],
  ["qq", /\sQQ\/\d/, true],
  ["weibo", /\bWeibo\b/i, true],
  ["dingtalk", /DingTalk/i, true],
  ["alipay", /AlipayClient|AliApp\(AP\//i, true],
  ["feishu", /\bLark\/|Feishu/i, true],
  ["douyin", /\baweme/i, true],
  ["xiaohongshu", /xhsdiscover/i, true],
  ["baidu", /baiduboxapp/i, true],
  ["taobao", /AliApp\(TB\//i, true],
  ["facebook", /FBAN|FBAV|FB_IAB/, false],
  ["instagram", /\bInstagram\s/, false],
  ["line", /\bLine\//, false],
  ["twitter", /Twitter for/i, false],
  ["tiktok", /musical_ly|\bTikTok/i, false],
  ["snapchat", /Snapchat/i, false],
  ["linkedin", /LinkedInApp/i, false],
  ["whatsapp", /WhatsApp/i, false],
  ["google", /\bGSA\//, false],
];

export const osOf = (ua: string): Os => (/iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/.test(ua) ? "android" : "other");

export function isFramed(win: { readonly self: unknown; readonly top: unknown } | undefined = globalThis.window): boolean {
  if (!win) return false;
  try {
    return win.self !== win.top;
  } catch {
    return true;
  }
}

const viaEscape = (search: string): boolean => new URLSearchParams(search).get("via") === "escape";

export function envOf(ua: string, at: { standalone: boolean; search: string; escaped?: boolean; framed?: boolean }): Env {
  if (at.framed) return { kind: "framed" };
  if (at.standalone || at.escaped || viaEscape(at.search)) return { kind: "ok" };
  const os = osOf(ua);
  for (const [app, re, menu] of APPS) if (re.test(ua)) return { kind: "inapp", app, os, menu };
  if (os === "android" && /;\s*wv\)/.test(ua)) return { kind: "inapp", app: null, os, menu: false };
  return { kind: "ok" };
}

export function escapeUrls(href: string): { page: string; android: string; ios: string; copy: string } {
  const u = new URL(href);
  u.searchParams.set("via", "escape");
  const page = u.toString();
  const rest = page.slice(`${u.protocol}//`.length);
  const hash = u.hash;
  const noHash = hash ? rest.slice(0, -hash.length) : rest;
  return {
    page,
    android: `intent://${noHash}#Intent;scheme=${u.protocol.slice(0, -1)};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(href)};end`,
    ios: `x-safari-${page}`,
    copy: href,
  };
}

export const isStandalone = (): boolean =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) ||
  (typeof navigator !== "undefined" && (navigator as { standalone?: boolean }).standalone === true);

const ESCAPED = "health:escaped";

function escaped(search: string): boolean {
  const now = viaEscape(search);
  try {
    if (now) sessionStorage.setItem(ESCAPED, "1");
    return now || sessionStorage.getItem(ESCAPED) === "1";
  } catch {
    return now;
  }
}

export const envHere = (): Env =>
  envOf(typeof navigator === "undefined" ? "" : navigator.userAgent, {
    standalone: isStandalone(),
    search: location.search,
    escaped: escaped(location.search),
    framed: isFramed(),
  });

export const privacyControl = (): boolean =>
  typeof navigator !== "undefined" && (navigator as { globalPrivacyControl?: boolean }).globalPrivacyControl === true;
