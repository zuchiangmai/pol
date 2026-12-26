import { domain } from "@pol/locale/words";
import type { Kind } from "../devices/device-names.ts";
import { movementName } from "../devices/dynamo/dynamo-movements.ts";
import { bestOf, figureOf, KEY } from "../devices/forcedecks/fd-model.ts";
import { C, numOf } from "../devices/seca/seca-model.ts";
import { type Figure, fixed, handsOf, type Results } from "../devices/visit/outcome.ts";

const t = domain("health");

const newest = <T extends { start_ms: number }>(list: readonly T[] | null, fits: (x: T) => boolean): T | undefined =>
  (list ?? []).filter(fits).reduce<T | undefined>((a, x) => (a && a.start_ms >= x.start_ms ? a : x), undefined);

function muscle({ scans }: Results): Figure | null {
  const v = numOf(
    newest(scans, (s) => numOf(s, C.smm) !== null),
    C.smm,
  );
  return v === null ? null : { label: t("Skeletal muscle mass"), value: fixed(v, 1), unit: "kg" };
}

function jump({ fd }: Results): Figure | null {
  const trials = (fd ?? []).flatMap((s) => s.trials);
  const last = newest(trials, (x) => !!KEY[x.test]);
  const code = last && KEY[last.test];
  if (!last || !code) return null;
  const mine = trials.filter((x) => x.uid === last.uid && x.test === last.test);
  const v = figureOf(mine[bestOf(mine, last.test)], code);
  return v === null ? null : { label: t("Best jump"), value: fixed(v, 1), unit: "cm" };
}

function grip({ dynamo }: Results): Figure | null {
  const last =
    newest(dynamo, (x) => x.movement === "grip" && x.mode === "force" && x.best !== null) ??
    newest(dynamo, (x) => x.mode !== null && x.best !== null);
  if (!last || !dynamo) return null;
  const { left, right } = handsOf(dynamo, last);
  const top = [right, left, last].reduce((a, x) => ((x?.best ?? 0) > (a?.best ?? 0) ? x : a), undefined);
  if (!top || top.best === null) return null;
  const label =
    last.movement !== "grip"
      ? movementName(last.movement)
      : top.side === "right"
        ? t("Right, best")
        : top.side === "left"
          ? t("Left, best")
          : t("Best");
  return { label, value: fixed(top.best, 0), unit: top.mode === "force" ? "N" : "°" };
}

function ride({ rides }: Results, vo2: number | null | undefined): Figure | null {
  if (vo2 === undefined) return null;
  if (vo2 !== null) return { label: t("Recent VO2 max, estimated"), value: fixed(vo2, 0), unit: "mL/kg/min" };
  const power = newest(rides, (r) => typeof r.values["x:bike/power_avg"] === "number")?.values["x:bike/power_avg"];
  return typeof power === "number" ? { label: t("Average power"), value: fixed(power, 0), unit: "W" } : null;
}

export const headlinesOf = (results: Results, vo2: number | null | undefined): Record<Kind, Figure | null> => ({
  seca: muscle(results),
  dynamo: grip(results),
  fd: jump(results),
  bike: ride(results, vo2),
});
