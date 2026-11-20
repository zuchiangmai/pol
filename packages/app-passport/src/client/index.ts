// 护照's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry and its
// object layer's service, the model the plugin provides (model.passport). It
// registers the booklet in `main` under the plugin's name, app-passport,
// which is the name the shell's /passport page draws (the shell keeps 护照 as
// its own page: ui-layout addresses.ts). When the passport unloads, the model
// goes, this plugin stops, and the booklet with it. What touches the browser
// is in browser.ts, handed to the booklet with the model's sources and actions.

import type { Context } from "cordis";
import { type PassportFace, PassportPage } from "./booklet.tsx";
import { browser } from "./browser.ts";

export const inject = ["slots", "model.passport"];

export function apply(ctx: Context): void {
  const model = ctx["model.passport"];
  const face = (): PassportFace => ({
    ...browser,
    hooks: model.sources,
    code: model.code,
    claim: model.claim,
    ask: model.ask,
    take: model.take,
    turned: model.turned,
  });
  ctx.slots.inject("main", () =>
    ctx.slots.register({ name: "main", key: "app-passport", locale: "pol-passport", inject: face }, PassportPage),
  );
}
