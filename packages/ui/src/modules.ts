import type { ModuleTable } from "@pol/boot";

export const uiModules = {
  "@pol/ui/renderer": () => import("./renderer.ts"),
  "@pol/ui": async () => (await import("./service.ts")).UiService,
} as const satisfies ModuleTable;
