import type { ModuleTable } from "@pol/boot";
import { deviceShell } from "./shell.ts";

export { workshopModules, workshopPageModules } from "./workshop.ts";

export const marketObjectModules = {
  "@pol-market/archive": () => import("@pol-market/archive"),
  "@pol-market/board": () => import("@pol-market/board"),
  "@pol-market/bulletin": () => import("@pol-market/bulletin"),
  "@pol-market/card": () => import("@pol-market/card"),
  "@pol-market/clock": () => import("@pol-market/clock"),
  "@pol-market/curate": () => import("@pol-market/curate"),
  "@pol-market/demos": () => import("@pol-market/demos"),
  "@pol-market/echo": () => import("@pol-market/echo"),
  "@pol-market/embassy": () => import("@pol-market/embassy"),
  "@pol-market/events": () => import("@pol-market/events"),
  "@pol-market/feed": () => import("@pol-market/feed"),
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

export const deviceModules = { ...deviceShell, ...marketObjectModules } as const satisfies ModuleTable;
