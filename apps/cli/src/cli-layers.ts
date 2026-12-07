import type { Layer } from "@pol/boot";

export const cliDeviceLayer = {
  source: "pol-cli",
  patches: [
    { op: "config", id: "log", config: { level: 0 } },
    { op: "insert", row: { id: "node-storage", name: "@pol/device/node-storage", config: { dir: "" } } },
    { op: "insert", row: { id: "keys", name: "@pol/device/keys", config: { sensitive: ["cap/grant"] } } },
    { op: "insert", row: { id: "confirm", name: "@pol/device/confirm", config: { policy: "prompt" } } },
    { op: "insert", row: { id: "services", name: "@pol/device/services" } },
    { op: "insert", row: { id: "env", name: "@pol/device/env" } },
    { op: "insert", row: { id: "data", name: "@pol/device/data", config: { space: "personal" } } },
    { op: "insert", row: { id: "link", name: "@pol/device/link", config: { origin: "http://127.0.0.1:4100" } } },
    { op: "insert", row: { id: "host", name: "@pol/device/host-link", config: { origin: "http://127.0.0.1:4100" } } },
    { op: "insert", row: { id: "store", name: "@pol/device/store", config: { directory: "https://plc.zuzalu.ink", dev: false } } },
    { op: "insert", row: { id: "sync", name: "@pol/device/sync" } },
    { op: "insert", row: { id: "files", name: "@pol/device/files" } },
    { op: "insert", row: { id: "projections", name: "@pol/device/projections" } },
    { op: "insert", row: { id: "city", name: "@pol/device/city", config: { city: "", label: "本城" } } },
    { op: "insert", row: { id: "clock", name: "@pol/device/clock" } },
    { op: "insert", row: { id: "random", name: "@pol/device/random" } },
    { op: "insert", row: { id: "apps", name: "@pol/apps", config: { key: "", target: "", lazy: true } } },
    {
      op: "insert",
      row: {
        id: "pod",
        name: "@pol/pod",
        config: { anchor: "" },
        intercept: { keys: { types: ["me/box"] }, files: { write: ["application/octet-stream"] } },
      },
    },
    {
      op: "insert",
      row: {
        id: "app-identity",
        name: "@pol/app-identity",
        intercept: {
          keys: { types: ["garden/name", "site/card", "seat/claim"] },
          files: { write: ["image/*"] },
        },
      },
    },
    { op: "insert", row: { id: "app-notes", name: "@pol/app-notes", intercept: { keys: { types: ["pol/note"] } } } },
  ],
} as const satisfies Layer;

export const mcpLayer = {
  source: "pol-mcp",
  patches: [{ op: "config", id: "confirm", config: { policy: "deny" } }],
} as const satisfies Layer;
