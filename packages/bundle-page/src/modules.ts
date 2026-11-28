// Where the code of pol-page's rows comes from, for the loader's module table
// on the device's page (packages/boot loader.ts: the browser has no Node
// resolution). The bundle that names the rows says where they live, as dsh's
// module table is made from the client rows it composes; each entry loads
// lazily. The React layer's own three come from @pol/ui.
//
// With them, the interface plugins the page carries: 设置, its 服务 section,
// 护照's booklet, 出品, 工坊 and the upgrade's guide, whose rows are in the
// bundle (each comes up with the device's row whose model it draws: app-hall,
// app-services, app-passport, app-push, app-workshop, upgrade), and those of the apps pol
// publishes. An app's interface row is not in the
// bundle: the roster adds it when it adds the app's (packages/device
// apps.ts), so an app's interface code is loaded only for an app installed
// here.

import type { ModuleTable } from "@pol/boot";
import { uiModules } from "@pol/ui/modules";

export const pageModules = {
  ...uiModules,
  "@pol/locale": () => import("@pol/locale"),
  "@pol/ui-theme": () => import("@pol/ui-theme"),
  "@pol/ui-layout/client": () => import("@pol/ui-layout/client"),
  "@pol/ui-city": async () => (await import("@pol/ui-city")).UiCityService,
  "@pol/ui-identity/client": () => import("@pol/ui-identity/client"),
  "@pol/ui-desk/client": () => import("@pol/ui-desk/client"),
  "@pol/ui-notes": () => import("@pol/ui-notes"),
  "@pol/app-hall/client": () => import("@pol/app-hall/client"),
  "@pol/app-services/client": () => import("@pol/app-services/client"),
  "@pol/app-passport/client": () => import("@pol/app-passport/client"),
  "@pol/app-push/client": () => import("@pol/app-push/client"),
  "@pol/app-log/client": () => import("@pol/app-log/client"),
  "@pol/app-vault/client": () => import("@pol/app-vault/client"),
  "@pol/app-workshop/client": () => import("@pol/app-workshop/client"),
  "@pol/upgrade/client": () => import("@pol/upgrade/client"),
  "@pol/garden/client": () => import("@pol/garden/client"),
  "@pol/ui-tree/client": () => import("@pol/ui-tree/client"),
  "@pol-market/archive/client": () => import("@pol-market/archive/client"),
  "@pol-market/bulletin/client": () => import("@pol-market/bulletin/client"),
  "@pol-market/clock/client": () => import("@pol-market/clock/client"),
  "@pol-market/curate/client": () => import("@pol-market/curate/client"),
  "@pol-market/echo/client": () => import("@pol-market/echo/client"),
  "@pol-market/embassy/client": () => import("@pol-market/embassy/client"),
  "@pol-market/events/client": () => import("@pol-market/events/client"),
  "@pol-market/garden/client": () => import("@pol-market/garden/client"),
  "@pol-market/health/client": () => import("@pol-market/health/client"),
  "@pol-market/health-desk/client": () => import("@pol-market/health-desk/client"),
  "@pol-market/live/client": () => import("@pol-market/live/client"),
  "@pol-market/local/client": () => import("@pol-market/local/client"),
  "@pol-market/plaza/client": () => import("@pol-market/plaza/client"),
  "@pol-market/poap/client": () => import("@pol-market/poap/client"),
  "@pol-market/podcast/client": () => import("@pol-market/podcast/client"),
  "@pol-market/podcast-r2/client": () => import("@pol-market/podcast-r2/client"),
  "@pol-market/post/client": () => import("@pol-market/post/client"),
  "@pol-market/sola/client": () => import("@pol-market/sola/client"),
  "@pol-market/spaces/client": () => import("@pol-market/spaces/client"),
  "@pol-market/tape/client": () => import("@pol-market/tape/client"),
  "@pol-market/zutalk/client": () => import("@pol-market/zutalk/client"),
} as const satisfies ModuleTable;
