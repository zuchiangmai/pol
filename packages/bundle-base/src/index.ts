// pol-base: the rows both the host and the device have (ARCHITECTURE.md "组合包与 profile").

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-base",
  patches: [{ op: "insert", row: { id: "log", name: "@pol/boot/log", config: { level: 2 } } }],
} as const satisfies Layer;
