// 录制's interface plugin, as DeepSeek Harness writes one: it injects the slot
// registry, the layout, the words and the model the door provides for the
// app (packages/device views.ts show), and registers the app's page under its
// name in `main`. What touches the browser is here, not in a component (dsh's
// interface adapter; zumind 0160): the microphone and the recorder, the meter,
// the screen kept on, the camera's photo made small, whether the browser is
// online, and the clock the page's timer reads (recorder.ts). The page is
// given them as the sources `rec`, `clock` and `online` and the recorder's
// actions, beside the model's `desk`, and draws. When the app unloads, the
// model goes, this plugin stops, a take still running is ended and kept, and
// the registration goes with it.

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
  // What an action throws is in source words (app-kit refusal); it reaches the page in the person's.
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
      // A take ended as the plugin goes is kept all the same; its line is said only while the page's layout is there.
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
