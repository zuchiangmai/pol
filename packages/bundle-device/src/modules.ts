import type { ModuleTable } from "@pol/boot";
import { deviceModules as kernelModules } from "@pol/device";

export const deviceModules = {
  ...kernelModules,
  "@pol/apps": async () => (await import("@pol/apps")).AppsService,
  "@pol/apps/roster": () => import("@pol/apps/roster"),
  "@pol/app-vault": () => import("@pol/app-vault"),
  "@pol/names": async () => (await import("@pol/names")).NameService,
  "@pol/near/device": async () => (await import("@pol/near/device")).NearService,
  "@pol/places": async () => (await import("@pol/places")).PlacesService,
  "@pol/pod": async () => (await import("@pol/pod")).PodService,
  "@pol/views": async () => (await import("@pol/views")).ViewService,
} as const satisfies ModuleTable;
