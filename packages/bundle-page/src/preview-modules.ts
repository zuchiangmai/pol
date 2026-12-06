import type { ModuleTable } from "@pol/boot";

export const previewModules = {
  "@pol/ui-widgets/client": () => import("@pol/ui-widgets/client"),
} as const satisfies ModuleTable;
