import type { ModuleTable } from "@pol/boot";
import { deviceModules as kernelModules } from "@pol/device/modules";

export { workshopModules, workshopPageModules } from "./workshop.ts";

export const marketObjectModules = {
  "@pol-market/archive": () => import("@pol-market/archive"),
  "@pol-market/bulletin": () => import("@pol-market/bulletin"),
  "@pol-market/card": () => import("@pol-market/card"),
  "@pol-market/clock": () => import("@pol-market/clock"),
  "@pol-market/curate": () => import("@pol-market/curate"),
  "@pol-market/demos": () => import("@pol-market/demos"),
  "@pol-market/echo": () => import("@pol-market/echo"),
  "@pol-market/embassy": () => import("@pol-market/embassy"),
  "@pol-market/events": () => import("@pol-market/events"),
  "@pol-market/garden": () => import("@pol-market/garden"),
  "@pol-market/health": () => import("@pol-market/health"),
  "@pol-market/health-desk": () => import("@pol-market/health-desk"),
  "@pol-market/live": () => import("@pol-market/live"),
  "@pol-market/local": () => import("@pol-market/local"),
  "@pol-market/plaza": () => import("@pol-market/plaza"),
  "@pol-market/poap": () => import("@pol-market/poap"),
  "@pol-market/podcast": () => import("@pol-market/podcast"),
  "@pol-market/podcast-r2": () => import("@pol-market/podcast-r2"),
  "@pol-market/post": () => import("@pol-market/post"),
  "@pol-market/role": () => import("@pol-market/role"),
  "@pol-market/sola": () => import("@pol-market/sola"),
  "@pol-market/spaces": () => import("@pol-market/spaces"),
  "@pol-market/zutalk": () => import("@pol-market/zutalk"),
  "@pol-market/who": () => import("@pol-market/who"),
} as const satisfies ModuleTable;

export const deviceModules = {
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
  ...marketObjectModules,
} as const satisfies ModuleTable;
