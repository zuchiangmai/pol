import { withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import type {} from "../model.ts";
import { type TapeFace, TapePage } from "./page.tsx";
import { recorderOf, type Say } from "./recorder.ts";
import { tapeStore } from "./store.ts";

export const inject = ["slots", "layout", "locale", "model.tape"];

export function apply(ctx: Context): void {
  const model = ctx["model.tape"];
  const actions = withSaid(
    {
      begin: model.begin,
      part: model.part,
      mark: model.mark,
      transcribe: model.transcribe,
      heard: model.heard,
      photo: model.photo,
      end: model.end,
    },
    "tape",
  );
  const recorder = recorderOf({
    model: actions,
    desk: model.sources.desk,
    say: (text, bad) => {
      ctx.get("layout", false)?.toast(text, bad);
    },
    t: ctx.locale.bind("tape") as Say,
  });
  ctx.effect(() => recorder.dispose, "tape.recorder");
  const face = (): TapeFace => ({
    hooks: { desk: model.sources.desk, rec: recorder.rec, clock: recorder.clock, online: recorder.online },
    start: recorder.start,
    stop: recorder.stop,
    mark: recorder.mark,
    photo: recorder.photo,
    retry: recorder.retry,
  });
  const store = tapeStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "tape", locale: "tape", store, inject: face }, TapePage));
}
