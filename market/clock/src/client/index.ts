import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { copy, save, takeOnce } from "./browser.ts";
import { type ClockFace, ClockPage, clockUiStore } from "./page.tsx";

export const inject = ["slots", "model.clock"];

export function apply(ctx: Context): void {
  const model = ctx["model.clock"];
  const cmds = bindCommands(model.commands, "clock");
  ctx.effect(() => takeOnce(model.sources.log, (payloadJson, at) => cmds.record({ kind: "boot", at, payloadJson })), "clock.take");
  const face: ClockFace = {
    hooks: model.sources,
    probe: () => cmds.probe({}),
    clear: () => cmds.clear({}),
    exportJson: async () => {
      const res = await cmds.export({ format: "json" });
      return res.ok ? save(res.data.filename, res.data.content, res.data.mime) : undefined;
    },
    exportCsv: async () => {
      const res = await cmds.export({ format: "csv" });
      return res.ok ? save(res.data.filename, res.data.content, res.data.mime) : undefined;
    },
    copy,
  };
  const store = clockUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "clock", locale: "clock", store, inject: () => face }, ClockPage));
}
