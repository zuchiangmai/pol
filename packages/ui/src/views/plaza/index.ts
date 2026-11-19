// 广场's view, V0.2's wall.

import type { Views } from "../types.ts";

export const views: Views = {
  plaza: { load: async () => (await import("./view.tsx")).PlazaView },
};
