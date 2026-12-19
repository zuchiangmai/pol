// @vitest-environment happy-dom

import { type App, boot } from "@pol/boot";
import { blockCrawlerMutations, crawlerGuardModule, isReadOnlyCrawlerUa } from "@pol/bundle-page";
import { type LinkError, LinkService } from "@pol/device";
import { afterEach, expect, test, vi } from "vitest";

let app: App | undefined;

afterEach(async () => {
  await app?.dispose();
  app = undefined;
  vi.restoreAllMocks();
});

test("isReadOnlyCrawlerUa matches AI bots, social preview bots, and search indexers while sparing HeadlessChrome, MicroMessenger, and browsers without reading navigator.webdriver", () => {
  const originalNavigator = globalThis.navigator;
  const guardedNavigator = Object.create(originalNavigator) as Navigator;
  Object.defineProperty(guardedNavigator, "webdriver", {
    configurable: true,
    get() {
      throw new Error("navigator.webdriver must not be read");
    },
  });
  vi.stubGlobal("navigator", guardedNavigator);

  const crawlers = [
    "Mozilla/5.0 Reflectionbot/1.0 (+https://reflection.ai/bot) Chrome/159",
    "Mozilla/5.0 (compatible; GPTBot/1.0; +https://openai.com/gptbot)",
    "OAI-SearchBot/1.0",
    "ChatGPT-User/1.0",
    "ClaudeBot/1.0",
    "Claude-Web/1.0",
    "anthropic-ai",
    "Bytespider",
    "CCBot/2.0",
    "PerplexityBot/1.0",
    "Perplexity-User/1.0",
    "Amazonbot/0.1",
    "Meta-ExternalAgent/1.1",
    "Meta-ExternalFetcher/1.1",
    "FacebookBot/1.0",
    "facebookexternalhit/1.1",
    "Facebot",
    "Twitterbot/1.0",
    "Slackbot-LinkExpanding 1.0",
    "Slack-ImgProxy",
    "TelegramBot (like TwitterBot)",
    "Discordbot/2.0",
    "LinkedInBot/1.0",
    "WhatsApp/2.23.20.0",
    "Pinterestbot/1.0",
    "Embedly/0.2",
    "Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)",
    "Mozilla/5.0 (compatible; Google-InspectionTool/1.0;)",
    "GoogleOther",
    "Mozilla/5.0 (compatible; bingbot/2.0; +http://www.bing.com/bingbot.htm)",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_5) Applebot/0.1",
    "DuckDuckBot/1.1",
    "Mozilla/5.0 (compatible; Baiduspider/2.0)",
    "Mozilla/5.0 (compatible; YandexBot/3.0)",
  ];
  for (const ua of crawlers) expect(isReadOnlyCrawlerUa(ua), ua).toBe(true);

  const browsers = [
    undefined,
    null,
    "",
    "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) HeadlessChrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) Playwright/1.49 Chrome/131.0.0.0 Safari/537.36",
    "Mozilla/5.0 (Linux; Android 14) Chrome/126.0.0.0 Mobile Safari/537.36 MicroMessenger/8.0.50",
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
  ];
  for (const ua of browsers) expect(isReadOnlyCrawlerUa(ua), String(ua)).toBe(false);
});

test("blockCrawlerMutations passes GET and HEAD through to fetch and returns local 403 for POST and PUT without touching network fetch", async () => {
  const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (input) => {
    const req = input instanceof Request ? input : new Request(input);
    return new Response(new Uint8Array([0xa0]), {
      status: 200,
      headers: { "content-type": "application/cbor", "x-seen-method": req.method },
    });
  });

  app = await boot(
    {
      name: "test-crawler-link",
      kind: "device",
      runtime: "browser",
      layers: [
        {
          source: "test",
          patches: [
            { op: "insert", row: { id: "crawler-guard", name: "@pol/web/crawler-guard" } },
            { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: "https://city.test" } } },
          ],
        },
      ],
    },
    [],
    {
      modules: {
        "@pol/web/crawler-guard": () => Promise.resolve({ ...crawlerGuardModule, apply: blockCrawlerMutations }),
        "@pol/device/link": () => Promise.resolve(LinkService),
      },
    },
  );

  const link = app.ctx.link;
  const getRes = await link.request("/.well-known/zu-recs?type=arc%2Fitem&all=&n=10");
  expect(getRes.status).toBe(200);
  expect(getRes.headers.get("x-seen-method")).toBe("GET");
  expect(fetchSpy).toHaveBeenCalledTimes(1);

  const headRes = await link.request("/.well-known/zu-svc", { method: "HEAD" });
  expect(headRes.status).toBe(200);
  expect(headRes.headers.get("x-seen-method")).toBe("HEAD");
  expect(fetchSpy).toHaveBeenCalledTimes(2);

  fetchSpy.mockClear();

  const diffRes = await link.fetch("https://city.test/.well-known/zu-diff", {
    method: "POST",
    body: new Uint8Array([1, 2, 3]),
  });
  expect(diffRes.status).toBe(403);
  expect(fetchSpy).not.toHaveBeenCalled();

  await expect(
    link.request("/.well-known/zu-recs", {
      method: "POST",
      body: new Uint8Array([0xa0]),
    }),
  ).rejects.toMatchObject({
    name: "LinkError",
    status: 403,
  } satisfies Partial<LinkError>);
  expect(fetchSpy).not.toHaveBeenCalled();

  const putRes = await link.fetch("https://city.test/.well-known/zu-blob/bafkreia", {
    method: "PUT",
    body: new Uint8Array([9]),
  });
  expect(putRes.status).toBe(403);
  expect(fetchSpy).not.toHaveBeenCalled();
  expect(link.state).toBe("up");
});
