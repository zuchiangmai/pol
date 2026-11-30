import type { ModuleTable } from "@pol/boot";

export const uiModules = {
  "@pol/ui/renderer": async () => {
    const mod = await import("./renderer.ts");
    await mod.prepare();
    return mod;
  },
  "@pol/ui": async () => (await import("./service.ts")).UiService,
} as const satisfies ModuleTable;
