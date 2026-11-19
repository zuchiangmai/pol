// 日志's view, V0.2's log page (view.jsx), given V0.2's two actions by flows.js.
// The plugin that shows it came with pol: packages/app-log.

import type { Views } from "../types.ts";

export const views: Views = {
  log: { load: async () => (await import("./flows.js")).LogPage },
};
