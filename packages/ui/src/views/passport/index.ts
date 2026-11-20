// 护照 (pol): the booklet turned sideways, a page at a time, with a ribbon at
// "now". The plugin that shows it came with pol: packages/app-passport,
// ctx.slots.show("passport", passport). It is the plugin's own page; where the
// React layer is not there (a test device), the plugin's passport.page stands.

import type { ViewComponent, Views } from "../types.ts";

export const views: Views = {
  passport: { load: async () => (await import("./view.tsx")).PassportView as ViewComponent },
};
