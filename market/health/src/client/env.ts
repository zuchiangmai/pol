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

/** Whether `win` is running inside an embedded `<iframe>` rather than a top-level browsing context. */
export function isFramed(win: { readonly self: unknown; readonly top: unknown } | undefined = globalThis.window): boolean {
  if (!win) return false;
  try {
    return win.self !== win.top;
  } catch {
    return true;
  }
}

/** 打开健康的环境。standalone：加到主屏幕打开的；search：地址的查询串，带 via=escape 的是我们自己的跳转链接，不再拦 */
export function envOf(ua: string, at: { standalone: boolean; search: string; framed?: boolean }): Env {
  if (at.framed) return { kind: "framed" };
  if (at.standalone || new URLSearchParams(at.search).get("via") === "escape") return { kind: "ok" };
  const os = osOf(ua);
  for (const [app, re, menu] of APPS) if (re.test(ua)) return { kind: "inapp", app, os, menu };
  if (os === "android" && /;\s*wv\)/.test(ua)) return { kind: "inapp", app: null, os, menu: false };
  return { kind: "ok" };
}

/** 换到浏览器的几种链接：page 带 via=escape（跳过去以后不再拦）；android 用 Chrome 打开（intent，微信不认）；
    ios 用 Safari 打开（x-safari-https，苹果未公开、iOS 17 起可用，随时可能失效，只当附加手段）；copy 给用户贴到浏览器的原址 */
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
