// Where the code of pol-page's rows comes from, for the loader's module table
// on the device's page (packages/boot loader.ts: the browser has no Node
// resolution). The bundle that names the rows says where they live, as dsh's
// module table is made from the client rows it composes; each entry loads
// lazily. The React layer's own three come from @pol/ui.
//
// With them, the interface plugins of the apps pol publishes that the page
// carries. Their rows are not in the bundle: the roster adds an app's
// interface row when it adds the app's (packages/device apps.ts), so an
// interface's code is loaded only for an app installed here.

import type { ModuleTable } from "@pol/boot";
import { uiModules } from "@pol/ui/modules";

export const pageModules = {
  ...uiModules,
  "@pol/ui-theme": () => import("@pol/ui-theme"),
  "@pol/ui-layout": async () => (await import("@pol/ui-layout")).LayoutService,
  "@pol-market/bulletin/client": () => import("@pol-market/bulletin/client"),
  "@pol-market/clock/client": () => import("@pol-market/clock/client"),
} as const satisfies ModuleTable;
