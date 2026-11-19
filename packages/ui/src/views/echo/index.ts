// 回声's view, V0.2's echo: every event as a small theatre, one event's
// theatre and numbers, and the sheets over them. flows.jsx adds the page's
// side of V0.2's index.js to the app's api and draws view.jsx.

import type { Views } from "../types.ts";

export const views: Views = {
  echo: { load: async () => (await import("./flows.jsx")).EchoPage },
};
