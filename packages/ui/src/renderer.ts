// The row that puts DeepSeek Harness's renderer on the device's root
// (ARCHITECTURE.md "Page layer"), as dsh's own `ui-renderer` row does: `ctx.slots`
// is dsh's slot registry for every plugin, and `ctx.uiRenderer` mounts what is
// registered under `root` (the layout's frame, packages/client/ui-layout); the
// page mounts it once it has started (apps/web main.ts). With it, a line in
// the log for an entry that crashes. The words are another row's (locale.ts),
// and so is the session scope (ui-city: the city the page shows).

import type { Context } from "cordis";
import { renderer } from "./dsh.ts";
import { VERSION } from "./version.ts";

export const name = "ui-renderer";
export const inject: string[] = [];
export const about = { title: "渲染器", summary: "插槽注册表与 React 渲染器，照 DeepSeek Harness", version: VERSION };

export function apply(ctx: Context): void {
  renderer.apply(ctx);
  // Not strictly: this plugin's own fiber is still starting, and a strict get answers only for a fiber that has started.
  const slots = ctx.get("slots", false);
  if (!slots) throw new Error("dsh's renderer did not provide slots");
  const log = ctx.logger("ui");

  // An entry that throws while drawing is taken out by its own error boundary; what it threw is kept here.
  ctx.effect(
    () =>
      slots.onEntryError((key, registration, error, info) => {
        const who = registration.registrant ?? "an entry";
        log.warn(
          `${who} in ${key} failed${info.abdicated ? " and was taken out" : ""}: ${error instanceof Error ? error.message : String(error)}`,
        );
      }),
    "ui.entry-errors",
  );
}
