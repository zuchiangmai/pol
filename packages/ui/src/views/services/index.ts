// 设置's 服务 (pol; zumind 0128): it fills V0.2's place hall.section in 设置
// (views/hall), where V0.2's 连接 stood. The plugin that shows it came with pol:
// packages/app-services, ctx.views.show("services.section", services).

import type { ViewComponent, Views } from "../types.ts";

export const views: Views = {
  "services.section": {
    slot: "hall.section",
    order: 10,
    load: async () => (await import("./view.tsx")).ServicesSection as ViewComponent,
  },
};
