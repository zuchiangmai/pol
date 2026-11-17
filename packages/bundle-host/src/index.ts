// pol-host: the host kernel. Until migration step 3 the host is one row.

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-host",
  patches: [
    { op: "insert", row: { id: "svc", name: "@pol/host/registry" } },
    {
      op: "insert",
      row: {
        id: "host",
        name: "@pol/host/server",
        config: { port: 4100, hostname: "127.0.0.1", data: ".pol-data", directory: "https://plc.zuzalu.ink", dev: false },
      },
    },
  ],
} as const satisfies Layer;
