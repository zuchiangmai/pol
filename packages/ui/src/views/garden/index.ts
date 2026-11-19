// 园地's views, V0.2's: the editor and the person's site as they read it
// (garden), which draws the address row of its publish sheet itself (V0.2
// left that place, garden.handle, to the identity app; in pol names are
// 园地's); and the reader of a visitor's page at /@name
// (garden.read), which 园地 shows with a GardenReader into the shell's
// person slot. The shell draws that slot on /@name with `sub` "<name>/<page>".

import type { Views } from "../types.ts";

export const views: Views = {
  garden: { load: async () => (await import("./entry.jsx")).GardenEntry },
  "garden.read": { slot: "shell.person", order: 0, load: async () => (await import("./read/view.tsx")).ReadView },
};
