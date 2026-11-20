// 大使馆's 本城的应用 (pol): the apps in the city's workshop, which the city
// installs for everyone and which it has taken down. It fills the place
// 大使馆 leaves for it (embassy.apps); the plugin that shows it is
// packages/app-workshop, ctx.views.show("city-apps.list", api).

import type { ViewComponent, Views } from "../types.ts";

export const views: Views = {
  "city-apps.list": {
    slot: "embassy.apps",
    load: async () => (await import("./view.tsx")).CityApps as ViewComponent,
  },
};
