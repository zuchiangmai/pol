import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-page",
  patches: [
    { op: "insert", row: { id: "ui-renderer", name: "@pol/ui/renderer" } },
    { op: "insert", row: { id: "locale", name: "@pol/locale" } },
    { op: "insert", row: { id: "ui-theme", name: "@pol/ui-theme" } },
    { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
    { op: "insert", row: { id: "ui-city", name: "@pol/ui-city" } },
    { op: "insert", row: { id: "ui", name: "@pol/ui" } },
    { op: "insert", row: { id: "app-hall-ui", name: "@pol/app-hall/client" } },
    { op: "insert", row: { id: "app-services-ui", name: "@pol/app-services/client" } },
    { op: "insert", row: { id: "app-push-ui", name: "@pol/app-push/client" } },
    { op: "insert", row: { id: "app-workshop-ui", name: "@pol/app-workshop/client" } },
    { op: "insert", row: { id: "ui-identity", name: "@pol/ui-identity/client", intercept: { keys: { types: ["garden/name"] } } } },
    { op: "insert", row: { id: "ui-desk", name: "@pol/ui-desk/client" } },
    { op: "insert", row: { id: "ui-notes", name: "@pol/ui-notes", intercept: { keys: { types: ["pol/note"] } } } },
    { op: "insert", row: { id: "app-passport-ui", name: "@pol/app-passport/client" } },
    { op: "insert", row: { id: "app-log-ui", name: "@pol/app-log/client" } },
    { op: "insert", row: { id: "app-vault-ui", name: "@pol/app-vault/client" } },
    { op: "insert", row: { id: "upgrade-ui", name: "@pol/upgrade/client" } },
    { op: "insert", row: { id: "garden-ui", name: "@pol/garden/client" } },
    { op: "insert", row: { id: "ui-tree", name: "@pol/ui-tree/client" } },
  ],
} as const satisfies Layer;

/** Standalone page layer for `/health` without city device kernel or workshop compartments. */
export const healthBundle = {
  source: "pol-health-page",
  patches: [
    { op: "insert", row: { id: "views", name: "@pol/views" } },
    { op: "insert", row: { id: "ui-renderer", name: "@pol/ui/renderer" } },
    { op: "insert", row: { id: "locale", name: "@pol/locale" } },
    { op: "insert", row: { id: "ui-theme", name: "@pol/ui-theme" } },
    { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client", config: { standalone: true } } },
    { op: "insert", row: { id: "ui-city", name: "@pol/ui-city" } },
    { op: "insert", row: { id: "ui", name: "@pol/ui" } },
    { op: "insert", row: { id: "health-ui", name: "@pol-market/health/client" } },
  ],
} as const satisfies Layer;
