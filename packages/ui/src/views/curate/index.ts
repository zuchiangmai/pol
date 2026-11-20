// 策展's view, V0.2's curate: the page, with the places it leaves for other apps (V0.2's slots).

import type { ViewComponent, Views } from "../types.ts";

export const views: Views = {
  curate: {
    places: ["curate.review", "curate.row", "curate.place", "curate.section"],
    load: async () => (await import("./flows.js")).CuratePage,
  },
  // V0.2's fills: on an event's page, the way to review it; on 大使馆's today, how many events wait.
  "curate.links": { slot: "events.curate", order: 10, load: async () => (await import("./fills.jsx")).EventLinks },
  "curate.today": { slot: "embassy.today", order: 10, load: async () => (await import("./fills.jsx")).TodayRow },
  // The tile's count (V0.2's os.waiting: events waiting for review), kept up while other pages are shown; it draws nothing.
  "curate.tile": { slot: "shell.overlay", order: 901, load: async () => (await import("./tile.tsx")).CurateTile as ViewComponent },
};
