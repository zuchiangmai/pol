import type { Archive } from "../../model.ts";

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
