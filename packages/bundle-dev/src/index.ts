// pol-dev: a did:zu directory in memory on :4101 and the host set up to use
// it, with its data under .dev-data/. The page (Vite, :4102) passes its
// /.well-known/ to this host. Nothing here talks to https://plc.zuzalu.ink.

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-dev",
  patches: [
    { op: "insert", row: { id: "devdir", name: "@pol/devdir/server", config: { port: 4101, hostname: "127.0.0.1" } } },
    {
      op: "config",
      id: "host",
      config: {
        port: 4100,
        hostname: "127.0.0.1",
        data: ".dev-data",
        directory: "http://127.0.0.1:4101",
        loginPage: "http://localhost:4102/#/login",
        dev: true,
      },
    },
  ],
} as const satisfies Layer;
