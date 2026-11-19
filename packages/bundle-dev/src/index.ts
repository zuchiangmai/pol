// pol-dev: a did:zu directory in memory on :4101 and the host set up to use
// it, with its data under .dev-data/. The page (Vite, :4102) passes its
// /.well-known/ to this host. Nothing here talks to https://plc.zuzalu.ink.

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-dev",
  patches: [
    // Kept in a file, so the dev city's DID is still there after a restart.
    {
      op: "insert",
      row: { id: "devdir", name: "@pol/devdir/server", config: { port: 4101, hostname: "127.0.0.1", file: ".dev-data/directory.jsonl" } },
    },
    { op: "config", id: "did", config: { data: ".dev-data", directory: "http://127.0.0.1:4101", dev: true } },
    { op: "config", id: "records", config: { data: ".dev-data" } },
    { op: "config", id: "auth", config: { loginPage: "http://localhost:4102/login" } },
    // A city of its own for development: made on first start, every join admitted.
    {
      op: "config",
      id: "cities",
      config: { keyFile: ".dev-data/city.json", create: true, endpoint: "http://localhost:4102", admit: "open" },
    },
    // Same-network transfer (在地传输), on in development.
    { op: "disabled", id: "near", disabled: false },
    // Each resident's space: names (/@name), what each person keeps, a quota (packages/garden).
    { op: "insert", row: { id: "garden", name: "@pol/garden/host", config: {} } },
  ],
} as const satisfies Layer;
