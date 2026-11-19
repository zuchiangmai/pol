// 助手's view, V0.2's aide: drawn by V0.2's own code (flows.js) into the element view.jsx gives it.

import type { Views } from "../types.ts";

export const views: Views = {
  aide: { load: async () => (await import("./view.jsx")).AidePage },
};
