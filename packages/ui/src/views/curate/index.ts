// 策展's view, V0.2's curate: the page, with the places it leaves for other apps (V0.2's slots).

import type { Views } from "../types.ts";

export const views: Views = {
  curate: {
    places: ["curate.review", "curate.row", "curate.place", "curate.section"],
    load: async () => (await import("./flows.js")).CuratePage,
  },
};
