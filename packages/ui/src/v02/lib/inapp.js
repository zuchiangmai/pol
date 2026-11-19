/* App 自带的浏览器（微信、QQ、Telegram、WhatsApp、Facebook……）：
   网页存储是它自己的，也没有密码管理器；在这里建的身份、入的城，换系统浏览器打开就不见了。
   认出来就请人换到系统浏览器里打开。返回 App 的名字，不是返回空 */
import { domain } from "./i18n.js";

const t = domain("os");
/* 名字按各地的叫法：微信在英文里是 WeChat。UA 里写明了是哪个 App 的（规则照 inapp-spy） */
const RULES = () => [
  [/MicroMessenger/i, t("微信")], [/\sQQ\//, "QQ"], [/AlipayClient/i, t("支付宝")], [/Weibo/i, t("微博")], [/DingTalk/i, t("钉钉")],
  [/Lark|Feishu/i, t("飞书")], [/aweme/i, t("抖音")], [/musical_ly/i, "TikTok"], [/\sLine\//, "LINE"],
  [/Telegram-Android/, "Telegram"], [/\b(WAiOS|WA4A)\//, "WhatsApp"], [/FBAN|FBAV/, "Facebook"], [/Instagram/i, "Instagram"],
  [/Barcelona/, "Threads"], [/\bTwitter/i, "X"], [/Snapchat/i, "Snapchat"], [/LinkedInApp/, "LinkedIn"], [/\bReddit\//, "Reddit"],
  [/KAKAOTALK/i, "KakaoTalk"], [/NAVER\(inapp/, "NAVER"], [/\bGSA\//, "Google"],
];
/* 自己就是浏览器的：有几家是 WebView 套的壳（UA 带 wv，或者 iPhone 上没有 Safari/），可身份、记录就存在它自己那里，
   不算 App 里。微信、QQ 的 UA 里也带 MQQBrowser，上面的规则先认出它们 */
const BROWSERS = /Quark|UCBrowser|UCWEB|MQQBrowser|QQBrowser|baiduboxapp|baidubrowser|SogouMobileBrowser|MiuiBrowser|HuaweiBrowser|HeyTapBrowser|VivoBrowser|SamsungBrowser|DuckDuckGo|EdgiOS|EdgA\/|OPiOS|OPR\/|YaBrowser|CriOS|FxiOS|Mb2345Browser|LieBaoFast/i;
/* UA 认不出的：Telegram 的内置浏览器 UA 上不留名字，页面里挂着它自己的对象（安卓 TelegramWebview，iPhone TelegramWebviewProxy）。
   从主屏幕图标打开的网页 UA 里也没有 Safari/，不能当成 App 里 */
const here = () => {
  if (typeof window === "undefined") return {};
  let standalone = false;
  try { standalone = !!navigator.standalone || matchMedia("(display-mode: standalone)").matches; } catch (e) { /* 问不到就当不是 */ }
  return { telegram: "TelegramWebview" in window || "TelegramWebviewProxy" in window || "TelegramWebviewProxyProto" in window, standalone };
};
export function inApp(ua = typeof navigator === "undefined" ? "" : navigator.userAgent, env = here()) {
  if (env.telegram) return "Telegram";
  for (const [re, name] of RULES()) if (re.test(ua)) return name;
  if (env.standalone || BROWSERS.test(ua)) return "";
  /* 叫不出名字的：安卓 App 里的 WebView（UA 带 wv），iPhone 上 App 嵌的网页（系统和别家浏览器的 UA 都带 Safari/，它没有） */
  if (/Android.*; wv\)|\bWebView\b/i.test(ua) || (/iP(hone|ad|od)/.test(ua) && !/Safari\//.test(ua))) return t("此应用", { $ctx: "放进「{app}内无法保存」这类句子：一个叫不出名字的 App，介词后的格照那几句" });
  return "";
}
/* 微信、QQ 不让网页打开别的 App（也包括浏览器），只能请人点右上角的菜单 */
const SHUT = /MicroMessenger|\sQQ\//;
/* 从 App 内跳到系统浏览器用的地址：只在本机拼，不发给服务器；跳不了的（不在 App 里、微信和 QQ、不是 http(s)）给空。
   安卓：intent://，系统把链接交给默认浏览器（照 pauljump/escape-webview）。Intent.parseUri 取最后一个 # 之前的部分当地址，
   所以链接自己 # 后面那段（扫码登录的码、邀请密钥）原样放在 #Intent; 前面——escape-webview 把这段丢了，这里丢不得。
   iPhone：x-safari-https://，Apple 没写进文档，有人报告 iOS 15、17、18 能从 App 里打开 Safari，16 不行；App 也可能不放行 */
export function outUrl(url, ua = typeof navigator === "undefined" ? "" : navigator.userAgent, env = here()) {
  if (!inApp(ua, env) || SHUT.test(ua)) return "";
  let u;
  try { u = new URL(url); } catch (e) { return ""; }
  if (u.protocol !== "https:" && u.protocol !== "http:") return "";
  if (/Android/.test(ua)) {
    return `intent://${u.host}${u.pathname}${u.search}${u.hash}#Intent;scheme=${u.protocol.slice(0, -1)};action=android.intent.action.VIEW;`
      + `category=android.intent.category.BROWSABLE;S.browser_fallback_url=${encodeURIComponent(u.href)};end`;
  }
  return /iP(hone|ad|od)/.test(ua) ? "x-safari-" + u.href : "";
}
/* 本人点了「用浏览器打开」：把 outUrl 的地址交出去，1.5 秒内页面被切走（hidden、pagehide、blur）回 true，没动静回 false，由调用的地方给出路。
   只从一个藏起来的框里发一次：App 不接的，报错落在框里，当前页面不会被换成错误页。安卓 WebView 对子框架里的非 http(s) 地址
   也会问 App（shouldOverrideUrlLoading），iPhone 的 WKWebView 对子框架的跳转也会问 App（decidePolicyFor）。
   不像 escape-webview 那样本页、框里各发一次：App 两条都放行时 Safari 会开两个标签，扫码登录的码两边各说一声 hi，就作废了 */
export function leave(out, { doc = document, win = window, wait = 1500 } = {}) {
  return new Promise((done) => {
    let left = false;
    const away = () => { left = true; };
    const hidden = () => { if (doc.hidden) left = true; };
    doc.addEventListener("visibilitychange", hidden);
    win.addEventListener("pagehide", away);
    win.addEventListener("blur", away);
    const f = doc.createElement("iframe");
    f.hidden = true;
    f.setAttribute("aria-hidden", "true");
    f.tabIndex = -1;
    doc.body.append(f);
    f.src = out;
    setTimeout(() => f.remove(), 2000);
    setTimeout(() => {
      doc.removeEventListener("visibilitychange", hidden);
      win.removeEventListener("pagehide", away);
      win.removeEventListener("blur", away);
      done(left || !!doc.hidden);
    }, wait);
  });
}
/* 在 iPhone、iPad 的 Safari 标签页里（没加到主屏幕）：七天不打开，网站数据会被清掉 */
export const iosTab = () => typeof navigator !== "undefined" && /iP(hone|ad|od)/.test(navigator.userAgent)
  && !navigator.standalone && !matchMedia("(display-mode: standalone)").matches;
