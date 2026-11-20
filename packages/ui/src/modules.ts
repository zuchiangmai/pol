// The React layer's modules by row name (packages/bundle-page), for the
// loader's module table on the device's page: the browser has no Node
// resolution (packages/boot loader.ts). Each entry loads lazily.

import type { ModuleTable } from "@pol/boot";

export const uiModules = {
  "@pol/ui/renderer": () => import("./renderer.ts"),
  "@pol/ui/locale": () => import("./locale.ts"),
  "@pol/ui": async () => (await import("./service.ts")).UiService,
} as const satisfies ModuleTable;
