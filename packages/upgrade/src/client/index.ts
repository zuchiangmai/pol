// @pol/upgrade/client: the upgrade's interface plugin, as DeepSeek Harness
// writes one (its ui-slots README): a plain Cordis plugin that injects the slot
// registry and the guide the device row provides (model.upgrade, ../guide.ts).
// It registers the guide's page in `main` under the row's name, upgrade, which
// the shell's /upgrade and /upgrade/key draw (packages/ui pages). The guide is
// provided once the shell asks the row for its steps; when the row unloads the
// model goes, this plugin stops, and the page with it.

import { cell } from "@pol/app-kit/source";
import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { GUIDE } from "../guide.ts";
import { type GuideFace, UpgradePage } from "./guide.tsx";

export const inject = ["slots", "model.upgrade"];

export function apply(ctx: Context): void {
  const model = ctx["model.upgrade"];
  // What an action throws is in source words; it reaches the page in the person's.
  const actions = withSaid({ readKey: model.readKey, begin: model.begin, setName: model.setName }, GUIDE);
  // The words' revision: the page is drawn afresh in new words (UpgradePage).
  const words = cell(0);
  ctx.on("locale/change", (revision) => words.set(revision));
  const face = (): GuideFace => ({
    hooks: { guide: model.sources.guide, words },
    readKey: actions.readKey,
    begin: actions.begin,
    setName: actions.setName,
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: GUIDE, inject: face }, UpgradePage));
}
