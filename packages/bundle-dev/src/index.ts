import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-dev",
  patches: [
    {
      op: "insert",
      row: { id: "devdir", name: "@pol/devdir/server", config: { port: 4101, hostname: "127.0.0.1", file: ".dev-data/directory.jsonl" } },
    },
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
    {
      op: "config",
      id: "cities",
      config: { keyFile: ".dev-data/city.json", create: true, endpoint: "http://localhost:4102", admit: "open" },
    },
    { op: "disabled", id: "near", disabled: false },
  ],
} as const satisfies Layer;
