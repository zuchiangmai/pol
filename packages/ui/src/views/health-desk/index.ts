// 健康服务台's view, V0.2's desk.

import type { Views } from "../types.ts";

export const views: Views = {
  "health-desk": { load: async () => (await import("./page.tsx")).DeskPage },
};
