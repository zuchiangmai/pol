// 布告栏's view, V0.2's board.

import type { Views } from "../types.ts";

export const views: Views = {
  bulletin: { load: async () => (await import("./view.tsx")).BulletinView },
};
