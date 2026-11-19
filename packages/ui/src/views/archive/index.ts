// 档案馆's views, V0.2's archive and the block it filled into an event's page.

import type { Views } from "../types.ts";

export const views: Views = {
  archive: { load: async () => (await import("./page.jsx")).ArchivePage },
  // 活动's page of one event: its materials (V0.2's os.fill("events.materials")).
  "archive.materials": { slot: "events.materials", order: 10, load: async () => (await import("./materials.jsx")).Materials },
};
