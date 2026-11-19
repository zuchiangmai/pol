// 现场's views, V0.2's live page and what it put into other apps' pages.

import type { Views } from "../types.ts";

export const views: Views = {
  live: { load: async () => (await import("./page.jsx")).LivePage },
  "live.says": { slot: "events.says", order: 10, load: async () => (await import("./page.jsx")).LiveSays },
  "live.recap": { slot: "events.live", order: 10, load: async () => (await import("./page.jsx")).LiveRecap },
  "live.review": { slot: "curate.review", order: 10, load: async () => (await import("./page.jsx")).LiveReview },
};
