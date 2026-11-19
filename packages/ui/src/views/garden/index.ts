// 园地's views, V0.2's: the editor and the person's site as they read it
// (garden), with the place a name's row is drawn into in the publish sheet
// (garden.handle); and the reader a visitor's page at /@name would draw
// (garden.read), handed a GardenReader by whoever draws that page.

import type { Views } from "../types.ts";

export const views: Views = {
  garden: { places: ["garden.handle"], load: async () => (await import("./entry.jsx")).GardenEntry },
  "garden.read": { load: async () => (await import("./read/view.tsx")).ReadView },
};
