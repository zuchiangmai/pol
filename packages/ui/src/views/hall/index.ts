// 设置's 语言 and 数据: V0.2's 市政厅 (view.jsx), the two sections pol lacked.
// The plugin that shows it came with pol: packages/app-hall.

import type { Views } from "../types.ts";

export const views: Views = {
  hall: { load: async () => (await import("./view.jsx")).HallView },
};
