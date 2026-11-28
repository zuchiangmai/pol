// 水钟's interface plugin: injects `slots` and `model.clock`, wires browser
// measurement, probing, download, and clipboard adapters in `apply`, and
// registers `ClockPage` into `main`.

import { cell } from "@pol/app-kit";
import type { CityService } from "@pol/device";
import type { Context } from "cordis";
import { copy, csvOf, probeOnce, save, stamp, takeOnce } from "./measure.ts";
import { type ClockFace, ClockPage, clockUiStore } from "./page.tsx";

export const inject = ["slots", "model.clock"];

export function apply(ctx: Context): void {
  const model = ctx["model.clock"];
  const probing = cell(false);
  ctx.effect(() => takeOnce(model), "clock.take");
  const face: ClockFace = {
    hooks: { log: model.sources.log, probing },
    async probe() {
      if (probing.getSnapshot()) return;
      probing.set(true);
      try {
        await model.add({ ...(await probeOnce((ctx.get("city") as CityService | undefined)?.now().did ?? "")) });
      } finally {
        probing.set(false);
      }
    },
    clear: () => model.clear(),
    exportJson: () =>
      save(`sibian-clock-${stamp()}.json`, `${JSON.stringify(model.sources.log.getSnapshot(), null, 2)}\n`, "application/json"),
    exportCsv: () => save(`sibian-clock-${stamp()}.csv`, csvOf(model.sources.log.getSnapshot()), "text/csv;charset=utf-8"),
    copy,
  };
  const store = clockUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "clock", locale: "clock", store, inject: () => face }, ClockPage));
}
