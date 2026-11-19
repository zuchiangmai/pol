// 黑客松's views, V0.2's: its own pages, its part of an event page, and its line on the host's checklist there.
// The two places are the event page's (V0.2's events.hack and events.prep); they are drawn once that page leaves them.

import type { Views } from "../types.ts";

export const views: Views = {
  hack: { load: async () => (await import("./app.jsx")).HackPage },
  "hack.slot": { slot: "events.hack", order: 0, load: async () => (await import("./app.jsx")).SlotView },
  "hack.prep": { slot: "events.prep", order: 0, load: async () => (await import("./app.jsx")).PrepView },
};
