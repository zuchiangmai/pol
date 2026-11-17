// pol-host: the host kernel. During migration step 3 most of the host is still the one row `host`.

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-host",
  patches: [
    { op: "insert", row: { id: "svc", name: "@pol/host/registry" } },
    { op: "insert", row: { id: "http", name: "@pol/host/http", config: { port: 4100, hostname: "127.0.0.1", origins: [] } } },
    {
      op: "insert",
      row: { id: "host", name: "@pol/host/server", config: { data: ".pol-data", directory: "https://plc.zuzalu.ink", dev: false } },
    },
  ],
} as const satisfies Layer;
