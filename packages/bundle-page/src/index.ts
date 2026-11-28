// pol-page: the rows of the device's page (ARCHITECTURE.md "Boot, bundles, and profiles"),
// on top of pol-device, named and split as DeepSeek Harness's client rows are.
// Where no page is drawn (the command line, a test of the kernel) the device
// profile starts without them.
//
//   ui-renderer  dsh's renderer on the root: ctx.slots, ctx.uiRenderer, crashed entries in the log (packages/ui renderer.ts)
//   locale       the words: ctx.locale, installed as the registry's locale face (packages/ui locale.ts)
//   ui-theme     the look: ctx.theme, light or dark, and the page's icon and picture sprites (packages/client/ui-theme)
//   ui-layout    occupies root with the frame (main, the page by key; shell.overlay, what lies over it; the line at
//                its foot); ctx.layout, where the page is and the moves between pages, the root's usePanelInfo, go and
//                toast; pages register their addresses with it (packages/client/ui-layout)
//   ui-city      the city the page shows as dsh's session scope, useCity, the city's sheet (packages/client/ui-city)
//   ui           the React layer: the standard kit, and what apps show through the door, in main and its places
//                (packages/ui service.ts)
//   ui-identity  the keys this origin holds and the identity pages, and the sheet that asks someone with no identity
//                for one when something they do is to be signed; granted the person's name in the city alone
//   ui-desk      the desktop
//   ui-notes     日志 and the page for an address that leads nowhere; granted the notes' type alone
//   app-hall-ui  设置 (/settings), with the place hall.section for 身份 and 服务: the interface plugin of the
//                device's row app-hall, up once that row's model is (packages/app-hall client/)
//   app-services-ui
//                设置's 服务 section: the interface plugin of the device's row app-services, up once that
//                row's model is (packages/app-services client/)
//   app-passport-ui
//                护照's booklet: the interface plugin of the device's row app-passport, up once that row's
//                model is (packages/app-passport client/)
//   app-push-ui  出品 (/push): the interface plugin of the device's row app-push, up once its model.push is
//                (packages/app-push client/)
//   app-log-ui   日志 (/settings/log): the interface plugin of the device's row app-log, up once its model.log is
//                (packages/app-log client/)
//   app-workshop-ui
//                工坊 at /workshop and 大使馆's 本城的应用: the interface plugin of the device's row app-workshop,
//                up once that row's model is (packages/app-workshop client/)
//   upgrade-ui   升级你的身份 (/upgrade, /upgrade/key): the interface plugin of the device's row upgrade, up once
//                that row provides its guide, model.upgrade (packages/upgrade client/)
//
// The page mounts the renderer on <main id="app"> once these are up (apps/web main.ts). The interface plugins of
// the apps installed from the workshop have no row here: the roster adds one beside an installed app's row, from
// the page's module table (modules.ts).

import type { Layer } from "@pol/boot";

export const bundle = {
  source: "pol-page",
  patches: [
    { op: "insert", row: { id: "ui-renderer", name: "@pol/ui/renderer" } },
    { op: "insert", row: { id: "locale", name: "@pol/locale" } },
    { op: "insert", row: { id: "ui-theme", name: "@pol/ui-theme" } },
    { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client" } },
    { op: "insert", row: { id: "ui-city", name: "@pol/ui-city" } },
    { op: "insert", row: { id: "ui", name: "@pol/ui" } },
    { op: "insert", row: { id: "app-hall-ui", name: "@pol/app-hall/client" } },
    { op: "insert", row: { id: "app-services-ui", name: "@pol/app-services/client" } },
    { op: "insert", row: { id: "app-push-ui", name: "@pol/app-push/client" } },
    { op: "insert", row: { id: "app-workshop-ui", name: "@pol/app-workshop/client" } },
    { op: "insert", row: { id: "ui-identity", name: "@pol/ui-identity/client", intercept: { keys: { types: ["garden/name"] } } } },
    { op: "insert", row: { id: "ui-desk", name: "@pol/ui-desk/client" } },
    { op: "insert", row: { id: "ui-notes", name: "@pol/ui-notes", intercept: { keys: { types: ["pol/note"] } } } },
    { op: "insert", row: { id: "app-passport-ui", name: "@pol/app-passport/client" } },
    { op: "insert", row: { id: "app-log-ui", name: "@pol/app-log/client" } },
    { op: "insert", row: { id: "app-vault-ui", name: "@pol/app-vault/client" } },
    { op: "insert", row: { id: "upgrade-ui", name: "@pol/upgrade/client" } },
    // A resident's page at /@name, where 花园's reader goes (packages/garden client/).
    { op: "insert", row: { id: "garden-ui", name: "@pol/garden/client" } },
    // An installed app with no page of its own: the data tree it draws (packages/client ui-tree).
    { op: "insert", row: { id: "ui-tree", name: "@pol/ui-tree/client" } },
  ],
} as const satisfies Layer;

/** Standalone page layer for `/health` without city device kernel or workshop compartments. */
export const healthBundle = {
  source: "pol-health-page",
  patches: [
    { op: "insert", row: { id: "views", name: "@pol/views" } },
    { op: "insert", row: { id: "ui-renderer", name: "@pol/ui/renderer" } },
    { op: "insert", row: { id: "locale", name: "@pol/locale" } },
    { op: "insert", row: { id: "ui-theme", name: "@pol/ui-theme" } },
    { op: "insert", row: { id: "ui-layout", name: "@pol/ui-layout/client", config: { standalone: true } } },
    { op: "insert", row: { id: "ui-city", name: "@pol/ui-city" } },
    { op: "insert", row: { id: "ui", name: "@pol/ui" } },
    { op: "insert", row: { id: "health-ui", name: "@pol-market/health/client" } },
  ],
} as const satisfies Layer;
