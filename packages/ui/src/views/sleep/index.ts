// 睡眠's view, V0.2's sleep page.

import type { Views } from "../types.ts";

export const views: Views = {
  sleep: { load: async () => (await import("./page.tsx")).SleepPage },
};
