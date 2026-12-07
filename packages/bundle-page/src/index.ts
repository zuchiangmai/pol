import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-page",
  patches: [
    { op: "insert", row: { id: "ui-renderer", name: "@pol/ui/renderer" } },
    { op: "insert", row: { id: "locale", name: "@pol/locale" } },
    { op: "insert", row: { id: "ui-theme", name: "@pol/ui-theme", config: { default: "pol.classic" } } },
    { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
    { op: "insert", row: { id: "ui-city", name: "@pol/ui-city" } },
    { op: "insert", row: { id: "app-hall-ui", name: "@pol/app-hall/client" } },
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
    { op: "insert", row: { id: "ui-notes", name: "@pol/ui-notes" } },
    { op: "insert", row: { id: "app-passport-ui", name: "@pol/app-passport/client" } },
    { op: "insert", row: { id: "app-log-ui", name: "@pol/app-log/client" } },
    { op: "insert", row: { id: "app-vault-ui", name: "@pol/app-vault/client" } },
    { op: "insert", row: { id: "upgrade-ui", name: "@pol/upgrade/client" } },
    { op: "insert", row: { id: "garden-ui", name: "@pol/garden/client" } },
    { op: "insert", row: { id: "ui-tree", name: "@pol/ui-tree/client" } },
  ],
} as const satisfies Layer;

export const previewBundle = {
  source: "pol-preview-page",
  patches: [
    { op: "config", id: "ui-theme", config: { default: "pol.pages" } },
    { op: "config", id: "ui-desk", config: { now: true } },
    { op: "insert", row: { id: "ui-widgets", name: "@pol/ui-widgets/client" } },
  ],
} as const satisfies Layer;

const DEVPLC_DIRECTORY = "https://devplc.zuzalu.ink";

export function isPolisOrigin(hostname: string, directory: string, dev: boolean): boolean {
  const host = hostname.toLowerCase();
  if (host === "zuchiangmai.com" || host.endsWith(".zuchiangmai.com")) return false;
  if (dev && (host === "localhost" || host === "127.0.0.1")) return true;
  return directory.replace(/\/+$/, "") === DEVPLC_DIRECTORY && (host === "polis.exe.xyz" || host.endsWith(".polis.exe.xyz"));
}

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
