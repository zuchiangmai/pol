// 在地传输's view, V0.2's local: drawn by V0.2's own code (flows.js) into the element view.jsx gives it.

import type { Views } from "../types.ts";

export const views: Views = {
  local: { load: async () => (await import("./view.jsx")).LocalPage },
};
