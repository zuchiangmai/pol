import { domain } from "@pol/locale/words";
import { type Rider, vo2Readings } from "../devices/bike/bike-vo2.tsx";
import { handReadings } from "../devices/dynamo/dynamo-model.ts";
import { movementName } from "../devices/dynamo/dynamo-movements.ts";
import { figureOf, readingsOf as jumpReadings, KEY, soundBest } from "../devices/forcedecks/fd-model.ts";
import type { Kind } from "../devices/registry.tsx";
import { C, readingsOf as scanReadings } from "../devices/seca/seca-model.ts";
import { TRACKED } from "../devices/tracked.ts";
import { type Figure, fixed, handsOf, type Results } from "../devices/visit/outcome.ts";
import { dailyOf, type Reading } from "../lib/health/score/change.ts";

const t = domain("health");

export interface Track extends Figure {
  days: readonly Reading[];
}

const newestFirst = <T extends { start_ms: number }>(list: readonly T[] | null): T[] =>
  [...(list ?? [])].sort((a, b) => b.start_ms - a.start_ms);

function trackOf(kind: Kind, readings: readonly Reading[], label: string, unit = TRACKED[kind].unit): Track | null {
  const { pick, digits } = TRACKED[kind];
  const days = dailyOf(readings, pick);
  const last = days.at(-1);
  return last ? { label, value: fixed(last.v, digits), unit, days } : null;
}

const untracked = (figure: Figure): Track => ({ ...figure, days: [] });

function muscle({ scans }: Results): Track | null {
  return trackOf("seca", scanReadings(newestFirst(scans), 0, C.smm), t("Skeletal muscle mass"));
}

function jump({ fd }: Results): Track | null {
  const list = fd ?? [];
  const code = KEY.cmj as string;
  const jumps = list.map((s, i) => ({ s, i, v: figureOf(s.trials[s.best], code) })).filter((x) => x.s.test === "cmj" && x.v !== null);
  const sound = jumps.find((x) => soundBest(x.s));
  if (sound) return trackOf("fd", jumpReadings(list, sound.i, code), t("Best jump"));
  const last = jumps[0];
  return last ? untracked({ label: t("Best jump"), value: fixed(last.v ?? 0, TRACKED.fd.digits), unit: TRACKED.fd.unit }) : null;
}

function grip({ dynamo }: Results): Track | null {
  const list = newestFirst(dynamo);
  const squeezes = list.filter((x) => x.movement === "grip" && x.mode === "force" && x.best !== null);
  const last = squeezes[0] ?? list.find((x) => x.mode !== null && x.best !== null);
  if (!last) return null;
  const { left, right } = handsOf(list, last);
  const top = [right, left, last].reduce((a, x) => ((x?.best ?? 0) > (a?.best ?? 0) ? x : a), undefined);
  if (!top || top.best === null) return null;
  const { side } = top;
  if (last.movement === "grip" && last.mode === "force" && (side === "left" || side === "right"))
    return trackOf("dynamo", handReadings(squeezes, side), side === "right" ? t("Right, best") : t("Left, best"));
  const label =
    last.movement !== "grip"
      ? movementName(last.movement)
      : side === "right"
        ? t("Right, best")
        : side === "left"
          ? t("Left, best")
          : t("Best");
  return untracked({ label, value: fixed(top.best, 0), unit: top.mode === "force" ? "N" : "°" });
}

function ride({ rides }: Results, rider: Rider | null | undefined): Track | null {
  if (rider === undefined) return null;
  const list = newestFirst(rides);
  if (rider)
    for (const r of list) {
      const track = trackOf("bike", vo2Readings(r, list, rider), TRACKED.bike.unit, "");
      if (track) return track;
    }
  const power = list.map((r) => r.values["x:bike/power_avg"]).find((v) => typeof v === "number");
  return typeof power === "number" ? untracked({ label: t("Average power"), value: fixed(power, 0), unit: "W" }) : null;
}

export const tracksOf = (results: Results, rider: Rider | null | undefined): Record<Kind, Track | null> => ({
  seca: muscle(results),
  dynamo: grip(results),
  fd: jump(results),
  bike: ride(results, rider),
});
