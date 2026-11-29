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
      ? t("{city}尚未启用{what}", {
          city: c.name,
          what: t("设计助手", { $ctx: "功能的名字：让大模型排花园、海报、纪要" }),
          $note: "city 是城的名字，what 是功能的名字（设计助手、转写、画纪念章……）",
        })
      : null;
  return { city, on, off };
}
