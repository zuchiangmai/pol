// The device kernel's modules by row name (packages/bundle-device), for the
// loader's module table: the browser has no Node resolution (packages/boot
// loader.ts). Each entry loads lazily, so the page fetches only what it runs.

import type { ModuleTable } from "@pol/boot";

export const deviceModules = {
  "@pol/boot/log": () => import("@pol/boot/log"),
  "@pol/device/keys": async () => (await import("./keys.ts")).KeyService,
  "@pol/device/services": async () => (await import("./services.ts")).ServiceTable,
  "@pol/device/env": async () => (await import("./env.ts")).VariableStore,
  "@pol/device/link": async () => (await import("./link.ts")).LinkService,
  "@pol/device/host-link": async () => (await import("./host-link.ts")).HostLink,
  "@pol/device/confirm": async () => (await import("./confirm.ts")).ConfirmService,
  "@pol/device/views": async () => (await import("./views.ts")).ViewService,
  "@pol/device/names": async () => (await import("./names.ts")).NameService,
  "@pol/device/data": async () => (await import("./data.ts")).DataService,
  "@pol/device/store": async () => (await import("./records.ts")).RecordClient,
  "@pol/device/sync": async () => (await import("./sync.ts")).SyncService,
  "@pol/device/files": async () => (await import("./files.ts")).FileService,
  "@pol/device/near": async () => (await import("./near.ts")).NearService,
  "@pol/device/projections": async () => (await import("./projections.ts")).ProjectionService,
  "@pol/device/city": async () => (await import("./city.ts")).CityService,
  "@pol/device/clock": async () => (await import("./clock.ts")).ClockService,
  "@pol/device/random": async () => (await import("./random.ts")).RandomService,
  "@pol/device/apps": async () => (await import("./apps.ts")).AppsService,
  "@pol/device/roster": () => import("./roster.ts"),
  "@pol/device/places": async () => (await import("./places.ts")).PlacesService,
  "@pol/device/registration": async () => (await import("./registration.ts")).RegistrationService,
} as const satisfies ModuleTable;
