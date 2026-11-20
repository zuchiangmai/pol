// Whether the city's design assistant (posters, minutes, AI 整理) is there for
// the person in a place of the archive, as the model says (Archive.ai): it is
// asked in the city the place belongs to, else the city the person lives in.
// Where it is not on, the city's line says so to those who live there (V0.2's
// city-off.js): pol's host runs no key of its own for it, so there is no
// 前往配置 to follow.

import type { Archive } from "../model.ts";
import type { T } from "./face.ts";

/** The city a place's requests go to: its own, else the one the person lives in; "" for none. */
export function cityFor(w: Archive, chanId: string): string {
  const c = w.chans.get(chanId)?.city;
  if (c) return c;
  return w.here?.member ? w.here.id : "";
}

export interface Design {
  /** The city asked. */
  readonly city: string;
  /** On for the person there. */
  readonly on: boolean;
  /** The line that says it is not on, for one who lives in the city; null when nothing is to be said. */
  readonly off: string | null;
}

export function designOf(w: Archive, chanId: string, t: T): Design {
  const city = cityFor(w, chanId);
  if (city === "") return { city, on: false, off: null };
  const on = city === w.ai;
  const c = w.cities.get(city);
  const off =
    !on && c && c.members.has(w.me)
      ? t("{city}尚未启用{what}", {
          city: c.name,
          what: t("设计助手", { $ctx: "功能的名字：让大模型排园地、海报、纪要" }),
          $note: "city 是城的名字，what 是功能的名字（设计助手、转写、画纪念章……）",
        })
      : null;
  return { city, on, off };
}
