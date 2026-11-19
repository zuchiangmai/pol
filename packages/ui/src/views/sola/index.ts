// Social Layer's views, V0.2's parts (sibian-os src/apps/sola). V0.2 gave
// the app no page of its own: each part goes into a place another app's view
// leaves for it, by the name V0.2's os.fill used. The app shows each under
// its view name (market/sola, VIEWS). pol adds the app's own page (page.tsx),
// where it is opened by itself.

import type { ViewComponent, Views } from "../types.ts";

const part = (name: string) => async (): Promise<ViewComponent> => (await import("./fills.jsx"))[name] as ViewComponent;

export const views: Views = {
  // The app's own page: the group the city sends to, and which coming events go.
  sola: { load: async () => (await import("./page.tsx")).SolaPage as ViewComponent },
  // 活动's page of one event, the side column: where else it is published.
  "sola.out": { slot: "events.out", load: part("EventOut") },
  // 活动's sheet for a new event: one line on where it will go.
  "sola.new": { slot: "events.new", load: part("NewLine") },
  // 策展, one event opened: send it too, its venue and kind there.
  "sola.review": { slot: "curate.review", load: part("ReviewRows") },
  // 策展's calendar and waiting list, one row: a small tag.
  "sola.row": { slot: "curate.row", load: part("RowTag") },
  // 策展's usual places: the Social Layer venue a place is.
  "sola.place": { slot: "curate.place", load: part("PlaceVenue") },
  // 策展's left column: Social Layer's own section (nav, tab and pane).
  "sola.section": { slot: "curate.section", load: part("Section") },
  // 大使馆's today: the login broke, events not sent.
  "sola.today": { slot: "embassy.today", load: part("TodayRows") },
};
