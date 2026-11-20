// 睡眠's interface plugin, as DeepSeek Harness writes one: it injects the slot
// registry and the model the door provides for the app, and registers the
// app's page under its name in `main`. What touches the browser is here, not
// in a component (dsh's interface adapter; zumind 0160): reading an export
// file the person picked or dropped, in a worker on this device
// (importer.ts). The page is given it as the source `job` and the action
// `importFile`, beside the model's `mine` and `feed`, and draws.

import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { importerOf } from "./importer.ts";
import { type SleepFace, SleepPage } from "./page.tsx";

export const inject = ["slots", "model.sleep"];

export function apply(ctx: Context): void {
  const model = ctx["model.sleep"];
  const importer = importerOf(model);
  ctx.effect(() => importer.dispose, "sleep.import");
  // What an action throws is in source words; it reaches the page in the person's.
  const actions = withSaid(
    { importFile: importer.importFile, wipe: model.wipe, share: model.share, say: model.say, off: model.off },
    "sleep",
  );
  const face = (): SleepFace => ({
    hooks: { mine: model.sources.mine, feed: model.sources.feed, job: importer.job },
    importFile: actions.importFile,
    wipe: actions.wipe,
    share: actions.share,
    say: actions.say,
    off: actions.off,
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "sleep", locale: "sleep", inject: face }, SleepPage));
}
