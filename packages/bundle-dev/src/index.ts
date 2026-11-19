// pol-dev: a did:zu directory in memory on :4101 and the host set up to use
// it, with its data under .dev-data/. The page (Vite, :4102) passes its
// /.well-known/ to this host. Nothing here talks to https://plc.zuzalu.ink.
// The city index (:4103) is here but off: the tests that start this profile
// would all want its port; the preview turns it on, and so can a developer
// (`{ "op": "disabled", "id": "city-index", "disabled": false }`).

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-dev",
  patches: [
    // Kept in a file, so the dev city's DID is still there after a restart.
    {
      op: "insert",
      row: { id: "devdir", name: "@pol/devdir/server", config: { port: 4101, hostname: "127.0.0.1", file: ".dev-data/directory.jsonl" } },
    },
    // The city index beside it (zumind 0153): the page finds cities by name at :4103/cities. Off until turned on.
    {
      op: "insert",
      row: {
        id: "city-index",
        name: "@pol/city-index/server",
        disabled: true,
        config: { directory: "http://127.0.0.1:4101", port: 4103, hostname: "127.0.0.1", file: ".dev-data/cities.json", everyMs: 10_000 },
      },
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
