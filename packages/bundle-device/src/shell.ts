import type { ModuleTable } from "@pol/boot";
import { deviceModules as kernelModules } from "@pol/device/modules";

export { workshopModules, workshopPageModules } from "./workshop.ts";

export const deviceShell = {
  ...kernelModules,
  "@pol/app-hall": () => import("@pol/app-hall"),
  "@pol/app-identity": () => import("@pol/app-identity"),
  "@pol/app-log": () => import("@pol/app-log"),
  "@pol/app-notes": () => import("@pol/app-notes"),
  "@pol/app-passport": () => import("@pol/app-passport"),
  "@pol/app-push": () => import("@pol/app-push"),
  "@pol/app-services": () => import("@pol/app-services"),
  "@pol/app-vault": () => import("@pol/app-vault"),
  "@pol/app-workshop": () => import("@pol/app-workshop"),
  "@pol/apps": async () => (await import("@pol/apps")).AppsService,
  "@pol/apps/roster": () => import("@pol/apps/roster"),
  "@pol/garden/device": () => import("@pol/garden/device"),
  "@pol/names": async () => (await import("@pol/names")).NameService,
  "@pol/near/device": async () => (await import("@pol/near/device")).NearService,
  "@pol/places": async () => (await import("@pol/places")).PlacesService,
  "@pol/pod": async () => (await import("@pol/pod")).PodService,
  "@pol/upgrade/device": () => import("@pol/upgrade/device"),
  "@pol/views": async () => (await import("@pol/views")).ViewService,
} as const satisfies ModuleTable;
