import { describe, expect, it } from "vitest";
import { envOf, escapeUrls, isFramed } from "../src/client/env.ts";

const IOS = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko)";
const AND =
  "Mozilla/5.0 (Linux; Android 14; 23013RK75C Build/UKQ1.230804.001; wv) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/122.0.6261.120 Mobile Safari/537.36";
const ok = { standalone: false, search: "" };

describe("envOf", () => {
  it("lets ordinary browsers and home-screen apps through", () => {
    for (const ua of [
      `${IOS} Version/17.5 Mobile/15E148 Safari/604.1`,
      `${IOS} CriOS/124.0.6367.111 Mobile/15E148 Safari/604.1`,
      "Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Linux; Android 13; SM-S911B) AppleWebKit/537.36 (KHTML, like Gecko) SamsungBrowser/24.0 Chrome/117.0.0.0 Mobile Safari/537.36",
      "Mozilla/5.0 (Linux; U; Android 13; zh-cn; 2211133C Build/TKQ1) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/109.0.5414.86 MQQBrowser/14.6 Mobile Safari/537.36",
      "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    ])
      expect(envOf(ua, ok), ua).toEqual({ kind: "ok" });
    expect(envOf(`${IOS} Mobile/15E148 MicroMessenger/8.0.49`, { standalone: true, search: "" })).toEqual({ kind: "ok" });
  });

  it("remembers that the page was opened from an in-app browser after the address has lost its mark", () => {
    const ua = `${IOS} Mobile/15E148 MicroMessenger/8.0.49`;
    expect(envOf(ua, { ...ok, search: "?via=escape" })).toEqual({ kind: "ok" });
    expect(envOf(ua, { ...ok, escaped: true })).toEqual({ kind: "ok" });
    expect(envOf(ua, { ...ok, escaped: false })).toMatchObject({ kind: "inapp" });
  });

  it("names the Chinese apps whose menu has 「在浏览器打开」", () => {
    const cases: [string, string][] = [
      [`${IOS} Mobile/15E148 MicroMessenger/8.0.49(0x18003137) NetType/WIFI Language/zh_CN`, "wechat"],
      [`${AND} XWEB/1220099 MMWEBSDK/20240404 MicroMessenger/8.0.49.2600(0x28003133) WeChat/arm64 Weixin`, "wechat"],
      [`${IOS} Mobile/15E148 wxwork/4.1.22 MicroMessenger/7.0.1 Language/zh`, "wxwork"],
      [`${IOS} Mobile/15E148 QQ/9.0.50.610 V1_IPH_SQ_9.0.50_1_APP_A Core/WKWebView`, "qq"],
      [`${IOS} Mobile/15E148 Weibo (iPhone14,5__weibo__14.5.0__iphone__os17.5)`, "weibo"],
      [`${IOS} Mobile/15E148 AliApp(DingTalk/7.5.0) com.laiwang.DingTalk/34506181`, "dingtalk"],
      [`${IOS} Mobile/15E148 AlipayChannelId/5136 AliApp(AP/10.5.86.6000) AlipayClient/10.5.86.6000`, "alipay"],
      [`${IOS} Mobile/15E148 Lark/7.20.5 LarkLocale/zh_CN ChannelName/Feishu`, "feishu"],
      [`${AND} aweme_29.4.0 JsSdk/1.0 NetType/WIFI Channel/douyin_tengxun_wzl_1108 app_version/29.4.0 BytedanceWebview/d8a21c6`, "douyin"],
      [`${AND} xhsdiscover/8.40.0 NetType/WiFi`, "xiaohongshu"],
      [`${IOS} Mobile/15E148 baiduboxapp/13.60.0.10 (Baidu; P2 17.5)`, "baidu"],
      [`${IOS} Mobile/15E148 AliApp(TB/10.34.0) WindVane/8.7.2`, "taobao"],
    ];
    for (const [ua, app] of cases) expect(envOf(ua, ok), app).toMatchObject({ kind: "inapp", app, menu: true });
  });

  it("names other in-app browsers, and catches any Android WebView by its wv mark", () => {
    expect(envOf(`${IOS} Mobile/15E148 [FBAN/FBIOS;FBAV/465.0.0.40.110]`, ok)).toMatchObject({
      kind: "inapp",
      app: "facebook",
      menu: false,
      os: "ios",
    });
    expect(envOf(`${IOS} Mobile/15E148 Instagram 330.0.0.40.92 (iPhone14,5; iOS 17_5)`, ok)).toMatchObject({ app: "instagram", os: "ios" });
    expect(envOf(`${IOS} Mobile/15E148 Safari Line/14.6.0`, ok)).toMatchObject({ app: "line" });
    expect(envOf(`${IOS} Mobile/15E148 Twitter for iPhone/10.40`, ok)).toMatchObject({ app: "twitter" });
    expect(envOf(`${IOS} GSA/317.0.635508028 Mobile/15E148 Safari/604.1`, ok)).toMatchObject({ app: "google" });
    expect(envOf(`${AND} musical_ly_2023405030 JsSdk/1.0 BytedanceWebview/d8a21c6`, ok)).toMatchObject({ app: "tiktok" });
    expect(envOf(`${AND} SomeApp/1.2`, ok)).toEqual({ kind: "inapp", app: null, menu: false, os: "android" });
  });

  it("does not ask again on a page opened by our own escape link", () => {
    expect(envOf(`${IOS} Mobile/15E148 [FBAN/FBIOS;FBAV/465.0]`, { standalone: false, search: "?via=escape" })).toEqual({ kind: "ok" });
  });

  it("gates embedded iframes even when via=escape is present", () => {
    const mac = "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36";
    expect(envOf(mac, { standalone: false, search: "", framed: true })).toEqual({ kind: "framed" });
    expect(envOf(mac, { standalone: false, search: "?via=escape", framed: true })).toEqual({ kind: "framed" });
    const win = {};
    expect(isFramed({ self: win, top: win })).toBe(false);
    expect(isFramed({ self: win, top: {} })).toBe(true);
    const crossOrigin = {
      self: win,
      get top(): unknown {
        throw new Error("Blocked a frame with origin");
      },
    };
    expect(isFramed(crossOrigin)).toBe(true);
  });
});

describe("escapeUrls", () => {
  it("builds a Chrome intent for Android and an x-safari link for iPhone, marked so the page does not ask again", () => {
    const u = escapeUrls("https://city.example.org/health/d/seca-1?x=1#top");
    expect(u.page).toBe("https://city.example.org/health/d/seca-1?x=1&via=escape#top");
    expect(u.android).toBe(
      `intent://city.example.org/health/d/seca-1?x=1&via=escape#Intent;scheme=https;package=com.android.chrome;S.browser_fallback_url=${encodeURIComponent("https://city.example.org/health/d/seca-1?x=1#top")};end`,
    );
    expect(u.ios).toBe("x-safari-https://city.example.org/health/d/seca-1?x=1&via=escape#top");
    expect(u.copy).toBe("https://city.example.org/health/d/seca-1?x=1#top");
  });
});
