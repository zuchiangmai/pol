import type { Layer } from "@pol/boot";

export const cliDeviceOverlay = {
  source: "pol-cli",
  patches: [
    { op: "config", id: "log", config: { level: 0 } },
    { op: "insert", row: { id: "node-storage", name: "@pol/device/node-storage", config: { dir: "" } } },
    { op: "insert", row: { id: "terminal-preferences", name: "@pol/bundle-cli/preferences" } },
    { op: "insert", row: { id: "command-catalog", name: "@pol/bundle-cli/catalog-plugin" } },
    { op: "insert", row: { id: "cli-tools", name: "@pol/command/cli-tools" } },
    { op: "insert", row: { id: "commands", name: "@pol/command" } },
    { op: "config", id: "confirm", config: { policy: "prompt" } },
    { op: "config", id: "link", config: {} },
    { op: "inject", id: "keys", inject: ["nodeStorage"] },
    { op: "inject", id: "data", inject: ["nodeStorage"] },
    { op: "inject", id: "store", inject: ["nodeStorage"] },
    { op: "inject", id: "files", inject: ["nodeStorage"] },
    { op: "inject", id: "app-identity", inject: ["nodeStorage", "keys"] },
    { op: "config", id: "app-identity", config: { registerUpgrade: true } },
    { op: "inject", id: "app-notes", inject: ["projections"] },
    { op: "disabled", id: "views", disabled: true },
    { op: "disabled", id: "health", disabled: true },
    { op: "disabled", id: "registration", disabled: true },
    { op: "disabled", id: "near", disabled: true },
    { op: "disabled", id: "roster", disabled: true },
    { op: "config", id: "city", config: { city: "", label: "Polis" } },
    { op: "config", id: "garden", config: { origin: "http://127.0.0.1:4100", city: "", label: "Polis" } },
    { op: "config", id: "apps", config: { key: "", target: "", lazy: true } },
    {
      op: "config",
      id: "places",
      config: { directory: "https://plc.zuzalu.ink", dev: false, key: "", background: false, findMs: 0 },
    },
    { op: "config", id: "app-workshop", config: { city: "", label: "Polis" } },
    { op: "config", id: "app-push", config: { city: "", label: "Polis" } },
    { op: "config", id: "app-passport", config: { city: "", label: "Polis" } },
  ],
} as const satisfies Layer;

export const cliLayer = {
  source: "pol-cli-runner",
  patches: [{ op: "insert", row: { id: "cli-runner", name: "@pol/command/cli-runner" } }],
} as const satisfies Layer;

export const mcpLayer = {
  source: "pol-mcp",
  patches: [
    { op: "config", id: "confirm", config: { policy: "deny" } },
    { op: "insert", row: { id: "mcp", name: "@pol/command/mcp" } },
  ],
} as const satisfies Layer;

export const daemonLayer = {
  source: "pol-daemon",
  patches: [
    { op: "config", id: "confirm", config: { policy: "deny" } },
    { op: "insert", row: { id: "cli-runner", name: "@pol/command/cli-runner" } },
    { op: "insert", row: { id: "daemon", name: "@pol/command/daemon" } },
  ],
} as const satisfies Layer;
