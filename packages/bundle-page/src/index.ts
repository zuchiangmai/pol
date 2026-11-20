// pol-page: the rows of the device's page (ARCHITECTURE.md "组合包与 profile"),
// on top of pol-device. Where no page is drawn (the command line, a test of the
// kernel) the device profile starts without them.
//
//   ui-kernel  DeepSeek Harness's renderer on the root: ctx.slots, ctx.uiRenderer,
//              the words, the unbound session scope (packages/ui kernel.ts)
//   ui         the React layer: what apps show, drawn in one box (packages/ui service.ts)

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-page",
  patches: [
    { op: "insert", row: { id: "ui-kernel", name: "@pol/ui/kernel" } },
    { op: "insert", row: { id: "ui", name: "@pol/ui" } },
  ],
} as const satisfies Layer;
