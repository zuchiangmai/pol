import type { Layer } from "@pol/boot";
import type { Context } from "cordis";

export const bundle = {
  source: "pol-page",
  patches: [
    { op: "insert", row: { id: "ui-renderer", name: "@pol/ui/renderer" } },
    { op: "insert", row: { id: "locale", name: "@pol/locale" } },
    { op: "insert", row: { id: "ui-theme", name: "@pol/ui-theme", config: { default: "pol.classic" } } },
    { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
    { op: "insert", row: { id: "ui-city", name: "@pol/ui-city" } },
    { op: "insert", row: { id: "app-hall-ui", name: "@pol/app-hall/client" } },
    { op: "insert", row: { id: "hall-cities", name: "@pol/app-hall/client/cities" } },
    { op: "insert", row: { id: "hall-lang", name: "@pol/app-hall/client/lang" } },
    { op: "insert", row: { id: "hall-theme", name: "@pol/app-hall/client/theme" } },
    { op: "insert", row: { id: "hall-data", name: "@pol/app-hall/client/data" } },
    { op: "insert", row: { id: "hall-apps", name: "@pol/app-hall/client/apps" } },
    { op: "insert", row: { id: "hall-developer", name: "@pol/app-hall/client/developer" } },
    { op: "insert", row: { id: "app-services-ui", name: "@pol/app-services/client" } },
    { op: "insert", row: { id: "app-push-ui", name: "@pol/app-push/client" } },
    { op: "insert", row: { id: "app-workshop-ui", name: "@pol/app-workshop/client" } },
    { op: "config", id: "app-identity", config: { passive: true } },
    {
      op: "insert",
      row: {
        id: "ui-identity",
        name: "@pol/ui-identity/client",
        intercept: { keys: { types: ["garden/name", "site/card", "seat/claim"] }, files: { write: ["image/*"] } },
      },
    },
    { op: "insert", row: { id: "ui-desk", name: "@pol/ui-desk/client" } },
    { op: "insert", row: { id: "ui-developer-widgets", name: "@pol/bundle-page/developer-widgets" } },
    { op: "insert", row: { id: "ui-notes", name: "@pol/ui-notes" } },
    { op: "insert", row: { id: "app-passport-ui", name: "@pol/app-passport/client" } },
    { op: "insert", row: { id: "app-log-ui", name: "@pol/app-log/client" } },
    { op: "insert", row: { id: "app-vault-ui", name: "@pol/app-vault/client" } },
    { op: "insert", row: { id: "upgrade-ui", name: "@pol/upgrade/client" } },
    { op: "insert", row: { id: "garden-ui", name: "@pol/garden/client" } },
    { op: "insert", row: { id: "ui-tree", name: "@pol/ui-tree/client" } },
  ],
} as const satisfies Layer;

export const devThemesBundle = {
  source: "pol-dev-themes",
  patches: [{ op: "config", id: "ui-developer-widgets", config: { enabled: true } }],
} as const satisfies Layer;

const HEALTH_STANDALONE_PATH = /^\/health(?:\/|$)/;
const CITY_KEPT_KEY = "pol.city";

export function isHealthStandalonePath(pathname: string): boolean {
  return HEALTH_STANDALONE_PATH.test(pathname);
}

export function cachedCityLabel(storage: Pick<Storage, "getItem"> | undefined): string {
  try {
    const raw = storage?.getItem(CITY_KEPT_KEY);
    if (!raw) return "";
    const parsed: unknown = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || !("name" in parsed)) return "";
    return typeof parsed.name === "string" ? parsed.name : "";
  } catch {
    return "";
  }
}

export const healthBundle = {
  source: "pol-health-page",
  patches: [
    { op: "insert", row: { id: "ui-renderer", name: "@pol/ui/renderer" } },
    { op: "insert", row: { id: "locale", name: "@pol/locale" } },
    { op: "insert", row: { id: "ui-theme", name: "@pol/ui-theme", config: { default: "pol.classic" } } },
    { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client", config: { standalone: true } } },
    { op: "insert", row: { id: "health-ui", name: "@pol-market/health/client" } },
  ],
} as const satisfies Layer;

const READ_ONLY_CRAWLER_UA =
  /\b(?:Reflectionbot|GPTBot|OAI-SearchBot|ChatGPT-User|ClaudeBot|Claude-Web|anthropic-ai|Bytespider|CCBot|PerplexityBot|Perplexity-User|Amazonbot|Meta-ExternalAgent|Meta-ExternalFetcher|FacebookBot|facebookexternalhit|Facebot|Twitterbot|Slackbot|Slack-ImgProxy|TelegramBot|Discordbot|LinkedInBot|WhatsApp|Pinterestbot|Embedly|Googlebot|InspectionTool|GoogleOther|Bingbot|Applebot|DuckDuckBot|Baiduspider|YandexBot)\b/i;

export function isReadOnlyCrawlerUa(userAgent: string | null | undefined): boolean {
  return Boolean(userAgent && READ_ONLY_CRAWLER_UA.test(userAgent));
}

export function blockCrawlerMutations(ctx: Context): void {
  ctx.on("link/fetch", (req) => {
    const method = req.method.toUpperCase();
    if (method !== "GET" && method !== "HEAD") {
      return Promise.resolve(new Response(null, { status: 403 }));
    }
    return undefined;
  });
}

export const crawlerGuardModule = {
  name: "crawler-guard",
  apply: blockCrawlerMutations,
} as const;
