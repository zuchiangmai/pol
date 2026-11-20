// 活动's view, V0.2's events: the calendar, an event's page, the form, the
// manage pages and the door. The app (market/events) hands the records and
// their actions; root.jsx adds the view's own side (flows.js) and draws.

import type { ViewComponent, Views } from "../types.ts";

export const views: Views = {
  events: {
    // The places V0.2's events left for other apps (现场, 回声, 档案馆, 策展…), each drawn with renderSlot.
    places: ["events.live", "events.echo", "events.says", "events.materials", "events.curate", "events.out", "events.new", "events.hack", "events.prep"],
    load: async () => (await import("./root.jsx")).EventsRoot,
  },
  // The tile's count and dot (V0.2's os.waiting and os.unread), kept up while other pages are shown; it draws nothing.
  "events.tile": { slot: "shell.overlay", order: 900, load: async () => (await import("./tile.tsx")).EventsTile as ViewComponent },
};
