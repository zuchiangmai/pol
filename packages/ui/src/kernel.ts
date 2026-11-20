// The interface kernel (ARCHITECTURE.md "React 层"): DeepSeek Harness's
// renderer applied on the device's root, so `ctx.slots` is dsh's slot
// registry for every plugin and `ctx.uiRenderer` mounts what is registered
// under `root`. With it, what every page of pol needs of that registry: the
// scope a city leaves unbound (it has no session in dsh's sense, as in
// V0.2), the person's words as dsh's locale face, and a line in the log for
// an entry that crashes.

import { createSnapshotStore } from "@deepseek-ai/dsh-client-store";
import type { Context } from "cordis";
import { type Registry, renderer, type UiRenderer } from "./dsh.ts";
import { bootL10n } from "./v02/l10n/load.js";
import { domain } from "./v02/lib/i18n.js";
import { VERSION } from "./version.ts";

declare module "cordis" {
  interface Context {
    slots: Registry;
    uiRenderer: UiRenderer;
  }
}

export const name = "ui-kernel";
export const inject: string[] = [];
export const about = { title: "界面内核", summary: "插槽注册表与渲染器，照 DeepSeek Harness", version: VERSION };

/** The event V0.2's i18n.js sends when the words in use change: the packs arrived, or another language was picked. */
const WORDS = "sibian:l10n";
// dsh's renderer wraps everything in its session scope. A city has no session in dsh's sense, so the scope is
// always unbound, as in V0.2 (sibian-os src/system/scope.js): slots work, and a session-scoped place gets nothing.
const ABSENT = Object.freeze({ key: undefined, hooks: {}, keyedHooks: {}, props: {} });
const UNBOUND = { getSnapshot: () => ABSENT, subscribe: () => () => {} };

export function apply(ctx: Context): void {
  renderer.apply(ctx);
  // Not strictly: this plugin's own fiber is still starting, and a strict get answers only for a fiber that has started.
  const slots = ctx.get("slots", false) as Registry;
  const log = ctx.logger("ui");
  slots.installScope("session", { current: UNBOUND, bindingSource: () => UNBOUND });

  // The person's words: V0.2's language packs, by domain. An entry registered with `locale: "<domain>"` gets that
  // domain's `t`; when the packs arrive or the person picks another language, it gets a new one.
  const words = createSnapshotStore({ revision: 0 }, { flush: "sync" });
  const reworded = (): void => words.set({ revision: words.getSnapshot().revision + 1 });
  ctx.effect(() => {
    globalThis.addEventListener?.(WORDS, reworded);
    return () => globalThis.removeEventListener?.(WORDS, reworded);
  }, "ui.words");
  slots.installLocale({ getSnapshot: words.getSnapshot, subscribe: words.subscribe, bind: domain });
  bootL10n().catch((err: unknown) => log.warn(err));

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
