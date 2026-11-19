// 设置's 身份 (pol): it fills V0.2's place hall.section in 设置 (views/hall), as
// V0.2's identity app did. Its api comes from the shell (apps/web), which
// holds the keys: ctx.slots.show("identity.section", identity).

import type { ViewComponent, Views } from "../types.ts";

export const views: Views = {
  "identity.section": {
    slot: "hall.section",
    order: 0,
    load: async () => (await import("./view.tsx")).IdentitySection as ViewComponent,
  },
};
