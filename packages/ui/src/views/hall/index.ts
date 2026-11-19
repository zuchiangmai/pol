// 设置: V0.2's 市政厅 (view.jsx) with the place hall.section, where 身份
// (views/identity, the shell's) and 服务 (views/services) come in, as V0.2's
// identity app came in. The plugin that shows it came with pol: packages/app-hall.

import type { Views } from "../types.ts";

export const views: Views = {
  hall: { places: ["hall.section"], load: async () => (await import("./view.jsx")).HallView },
};
