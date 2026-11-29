import { record, s } from "@pol/app-kit";

export const Places = record("ev/places", s.object({ places: s.array(s.text(120), 200) }));
