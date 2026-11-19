// 健康's view, V0.2's health app: the person's own health data in an encrypted database on this device.

import type { Views } from "../types.ts";

export const views: Views = {
  health: { load: async () => (await import("./page.tsx")).HealthPage },
};
