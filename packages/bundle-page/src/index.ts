// pol-page: the rows of the device's page (ARCHITECTURE.md "组合包与 profile"),
// on top of pol-device, named and split as DeepSeek Harness's client rows are.
// Where no page is drawn (the command line, a test of the kernel) the device
// profile starts without them.
//
//   ui-renderer  dsh's renderer on the root: ctx.slots, ctx.uiRenderer, the unbound
//                session scope, crashed entries in the log (packages/ui renderer.ts)
//   locale       the words: ctx.locale, installed as the registry's locale face (packages/ui locale.ts)
//   ui           the React layer: what apps show, drawn in one box (packages/ui service.ts)

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-page",
  patches: [
    { op: "insert", row: { id: "ui-renderer", name: "@pol/ui/renderer" } },
    { op: "insert", row: { id: "locale", name: "@pol/ui/locale" } },
    { op: "insert", row: { id: "ui", name: "@pol/ui" } },
  ],
} as const satisfies Layer;
