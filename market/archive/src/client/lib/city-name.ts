/* The name the Archive shows for the city it is in.
   The object layer names the city by the label the page started with (packages/device city.ts): on a first visit that
   is the shell's stand-in 「本城」, untranslated, until the next start. The shell (ui-city's useCity) reads the city's
   signed card and knows its real name sooner; that name wins. With neither, the page says 「本城」 in the person's
   language. Pure: the snapshot is returned unchanged when the name is already right, so memoised parts stay. */
import type { Archive } from "../../model.ts";

/** The shell's stand-in for a city whose name is not known yet (apps/web main.ts). */
const STAND_IN = "本城";

export function withCityName(w: Archive, shellName: string, fallback: string): Archive {
  const here = w.here;
  if (!here) return w;
  const known = here.name !== "" && here.name !== STAND_IN ? here.name : "";
  const name = shellName !== "" && shellName !== STAND_IN ? shellName : known || fallback;
  if (name === here.name) return w;
  const cities = new Map(w.cities);
  const city = cities.get(here.id);
  if (city) cities.set(here.id, { ...city, name });
  return { ...w, here: { ...here, name }, cities };
}
