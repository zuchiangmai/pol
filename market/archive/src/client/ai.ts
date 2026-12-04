import type { Archive } from "../model.ts";
import type { T } from "./face.ts";

/** The city a place's requests go to: its own, else the one the person lives in; "" for none. */
export function cityFor(w: Archive, chanId: string): string {
  const c = w.chans.get(chanId)?.city;
  if (c) return c;
  return w.here?.member ? w.here.id : "";
}

interface Design {
  readonly city: string;
  readonly on: boolean;
  readonly off: string | null;
}

export function designOf(w: Archive, chanId: string, t: T): Design {
  const city = cityFor(w, chanId);
  if (city === "") return { city, on: false, off: null };
  const on = city === w.ai;
  const c = w.cities.get(city);
  const off =
    !on && c && c.members.has(w.me)
      ? t("{city} hasn’t turned on {what}.", {
          city: c.name,
          what: t("the design assistant", { $ctx: "Feature name: let a large model lay out gardens, posters, and minutes" }),
          $note: "city is the city's name; what is the feature's name (design assistant, transcription, badge drawing, …)",
        })
      : null;
  return { city, on, off };
}
