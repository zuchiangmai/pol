import type { ModuleTable } from "@pol/boot";
import { uiModules } from "@pol/ui/modules";

/** Module table for the standalone `health` page profile without SES or city device kernel rows. */
export const healthModules = {
  ...uiModules,
  "@pol/boot/log": () => import("@pol/boot/log"),
  "@pol/views": async () => (await import("@pol/views")).ViewService,
  "@pol/locale": () => import("@pol/locale"),
  "@pol/ui-theme": () => import("@pol/ui-theme"),
  "@pol/ui-layout/client": () => import("@pol/ui-layout/client"),
  "@pol/ui-city": async () => (await import("@pol/ui-city")).UiCityService,
  "@pol-market/health/client": () => import("@pol-market/health/client"),
} as const satisfies ModuleTable;
