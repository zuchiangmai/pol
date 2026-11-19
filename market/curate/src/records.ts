// 策展's own record type, besides the shared ones in kinds/events.ts (ev/review,
// ev/hosts, ev/trash: every app that reads the calendar honours them).
//
//   ev/places  by a curator or coordinator, to the city; key: "list";
//              body { places: string[] }: the city's usual places, the whole list
//
// The newest record by someone in office counts.

import { record, s } from "@pol/app-kit";

export const Places = record("ev/places", s.object({ places: s.array(s.text(120), 200) }));
