/* 健康在什么环境里打开（纯函数）。本机数据只存在打开它的那个浏览器里，App 内置的网页（微信、QQ、Instagram……）各存一份，
   和手机浏览器互相看不到；所以在这些地方打开时，先请用户换到手机浏览器，不建身份、不开库（用户 2026-11-18 定：
   普通浏览器、加到主屏幕的 App 都放行，判断放在健康入口、不改内核）。
   按 User-Agent 里各 App 的标记认（参考 inapp-spy，MIT；它不认国内 App，这里补上）；Android 其他 App 的网页都带「; wv)」。
   认不出的：iPhone 上用 SFSafariViewController 打开的，UA 和 Safari 一样，放行（相机扫码打开的是真 Safari）。 */

export type AppKey =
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
export type Env = { kind: "ok" } | { kind: "inapp"; app: AppKey | null; os: Os; menu: boolean };

/** [App, UA 标记, 右上角菜单里有没有「在浏览器打开」]。先认的在前：企业微信也带 MicroMessenger，抖音和 TikTok 都带 BytedanceWebview */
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

const osOf = (ua: string): Os => (/iPhone|iPad|iPod/.test(ua) ? "ios" : /Android/.test(ua) ? "android" : "other");

/** 打开健康的环境。standalone：加到主屏幕打开的；search：地址的查询串，带 via=escape 的是我们自己的跳转链接，不再拦 */
export function envOf(ua: string, at: { standalone: boolean; search: string }): Env {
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
    /* 后备地址（没装 Chrome 时）不带 via=escape：有的 App 会在原地打开它，原地打开仍要被拦 */
    android: `intent://${noHash}#Intent;scheme=${u.protocol.slice(0, -1)};package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent(href)};end`,
    ios: `x-safari-${page}`,
    copy: href,
  };
}
