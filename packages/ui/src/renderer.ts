// The row that puts DeepSeek Harness's renderer on the device's root
// (ARCHITECTURE.md "React 层"), as dsh's own `ui-renderer` row does: `ctx.slots`
// is dsh's slot registry for every plugin, and `ctx.uiRenderer` mounts what is
// registered under `root`. With it, the two things every page of pol needs of
// that registry: the scope a city leaves unbound (it has no session in dsh's
// sense, as in V0.2), and a line in the log for an entry that crashes. The
// words are another row's (locale.ts).

import type { Context } from "cordis";
import { renderer, type SlotScopeAdapter } from "./dsh.ts";
import { VERSION } from "./version.ts";

export const name = "ui-renderer";
export const inject: string[] = [];
export const about = { title: "渲染器", summary: "插槽注册表与 React 渲染器，照 DeepSeek Harness", version: VERSION };

// dsh's renderer wraps everything in its session scope. A city has no session in dsh's sense, so the scope is
// always unbound, as in V0.2 (sibian-os src/system/scope.js): slots work, and a session-scoped place gets nothing.
const ABSENT = Object.freeze({ key: undefined, hooks: {}, keyedHooks: {}, props: {} });
const UNBOUND: SlotScopeAdapter["current"] = { getSnapshot: () => ABSENT, subscribe: () => () => {} };

export function apply(ctx: Context): void {
  renderer.apply(ctx);
  // Not strictly: this plugin's own fiber is still starting, and a strict get answers only for a fiber that has started.
  const slots = ctx.get("slots", false);
  if (!slots) throw new Error("dsh's renderer did not provide slots");
  const log = ctx.logger("ui");
  slots.installScope("session", { current: UNBOUND, bindingSource: () => UNBOUND });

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
