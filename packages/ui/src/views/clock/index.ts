// 水钟's view, V0.2's clock (view.jsx), given V0.2's api by flows.js.

import type { Views } from "../types.ts";

export const views: Views = {
  clock: { load: async () => (await import("./flows.js")).ClockPage },
};
