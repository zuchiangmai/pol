// Where the code of pol-page's rows comes from, for the loader's module table
// on the device's page (packages/boot loader.ts: the browser has no Node
// resolution). The bundle that names the rows says where they live, as dsh's
// module table is made from the client rows it composes; each entry loads
// lazily. The React layer's own three come from @pol/ui.

import type { ModuleTable } from "@pol/boot";
import { uiModules } from "@pol/ui/modules";

export const pageModules = {
  ...uiModules,
  "@pol/ui-theme": () => import("@pol/ui-theme"),
  "@pol/ui-layout": async () => (await import("@pol/ui-layout")).LayoutService,
} as const satisfies ModuleTable;
