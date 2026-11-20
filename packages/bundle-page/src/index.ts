// pol-page: the rows of the device's page (ARCHITECTURE.md "组合包与 profile"),
// on top of pol-device, named and split as DeepSeek Harness's client rows are.
// Where no page is drawn (the command line, a test of the kernel) the device
// profile starts without them.
//
//   ui-renderer  dsh's renderer on the root: ctx.slots, ctx.uiRenderer, the unbound
//                session scope, crashed entries in the log (packages/ui renderer.ts)
//   locale       the words: ctx.locale, installed as the registry's locale face (packages/ui locale.ts)
//   ui-theme     the look: ctx.theme, light or dark, and the page's icon and picture sprites (packages/client/ui-theme)
//   ui-layout    where the page is and the moves between pages: ctx.layout, the root's usePanelInfo and go;
//                pages register their addresses with it (packages/client/ui-layout)
//   ui           the React layer: what apps show, drawn in one box (packages/ui service.ts)
//   app-services-ui
//                设置's 服务 section: the interface plugin of the device's row app-services, up once that
//                row's model is (packages/app-services client/)
//
// The interface plugins of the apps installed from the workshop have no row
// here: the roster adds one beside an installed app's row, from the page's
// module table (modules.ts).

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-page",
  patches: [
    { op: "insert", row: { id: "ui-renderer", name: "@pol/ui/renderer" } },
    { op: "insert", row: { id: "locale", name: "@pol/ui/locale" } },
    { op: "insert", row: { id: "ui-theme", name: "@pol/ui-theme" } },
    { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout" } },
    { op: "insert", row: { id: "ui", name: "@pol/ui" } },
    { op: "insert", row: { id: "app-services-ui", name: "@pol/app-services/client" } },
  ],
} as const satisfies Layer;
