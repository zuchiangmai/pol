import type { ModuleTable } from "@pol/boot";
import { uiModules } from "@pol/ui/modules";

export const healthModules = {
  ...uiModules,
  "@pol/boot/log": () => import("@pol/boot/log"),
  "@pol/locale": () => import("@pol/locale"),
  "@pol/ui-theme": () => import("@pol/ui-theme"),
  "@pol/ui-layout/client": () => import("@pol/ui-layout/client"),
  "@pol-market/health/client": () => import("@pol-market/health/client"),
} as const satisfies ModuleTable;
