// 健康's page, drawn as the views that came with pol were before they were
// rewritten after DeepSeek Harness (zumind 0160). Only 健康 is drawn this way:
// the owner said on 2026-11-20 that 健康 is not to be touched for now
// (「健康（1.6 萬行），先不動」), so its view (../views/health), the api its
// app hands (@pol/app-kit views/health) and what the shell gives it stay as
// they were, and are gathered here. When 健康 is rewritten as an app with an
// interface plugin of its own, this folder goes whole, with ../views/health,
// ../views/types.ts and what ../v02 keeps for it.
//
// 健康's app shows its api as the view "health" (ctx.views.show). This puts
// the view's page into `main` under the app's name, in V0.2's box
// (.ui-root.v02, the base styles it is drawn with), drawn afresh when the
// words change, as V0.2 drew it; it comes out when the app unloads. The view
// is given `os` (types.ts): who the person is, moving to an address, saying a
// line; and its api, whose refusals are said in the person's words.

import { cell } from "@pol/app-kit/source";
import { type KeyService, type NameService, shortName, type ViewService } from "@pol/device";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, Fragment, type ReactNode } from "react";
import type { SourceHook } from "../dsh.ts";
import { withSaid } from "../said/index.ts";
import type { ViewComponent, ViewOs, ViewProps, Views } from "./types.ts";

// 健康's view says where its code is (../views/health/index.ts). It is reached by the bundler's glob, not an import
// the compiler follows: 健康 is checked under the looser settings V0.2's code came with (packages/ui tsconfig.json),
// and this file under the repository's strict ones.
const folders = import.meta.glob<Views>("../views/health/index.ts", { eager: true, import: "views" });
const views: Views = Object.values(folders)[0] ?? {};

/** The name 健康's app shows its view under. */
const HEALTH = "health";

/** The view's page in V0.2's box, drawn afresh when the words change (V0.2's views take their words when drawn). */
function inV02Box(View: ViewComponent): ViewComponent {
  return function V02Page(props: ViewProps<never>): ReactNode {
    const words = (props as unknown as { readonly useWords: SourceHook<number> }).useWords((n) => n);
    return createElement("div", { className: "ui-root v02" }, createElement(Fragment, { key: words }, createElement(View, props)));
  };
}

/** dsh's registry as this page meets it: under a key known only at run time, with V0.2's props. */
interface Registry {
  register(options: { readonly name: "main"; readonly key: string; readonly inject: () => object }, component: ViewComponent): () => void;
  inject(slot: "main", callback: () => () => void): () => void;
}

/** Draws 健康's page while its app shows its view, for as long as `ctx`'s plugin (the React layer) stays loaded. */
export function showHealth(ctx: Context): void {
  const registry = ctx.slots as unknown as Registry;
  const door = ctx.views as ViewService;
  const layout = ctx.layout;
  const words = cell(0);
  ctx.on("locale/change", (revision) => words.set(revision));
  const nameOf = (did: string): string => (ctx.get("names") as NameService | undefined)?.of(did) ?? shortName(did);
  const os = (): ViewOs => ({
    me: () => {
      const did = (ctx.get("keys") as KeyService | undefined)?.did() ?? "";
      return { id: did, name: did === "" ? "" : nameOf(did) };
    },
    toast: (text, bad = false) => layout.toast(text, bad),
    // An address nothing answers to is an app that is not installed, and leads to the workshop (ctx.layout addressOf).
    go: (path) => layout.go(layout.addressOf(path)),
  });

  // What is drawn now: the app that shows the view and the api it showed, and how to take it out.
  let drawn: { readonly plugin: string; readonly api: object; readonly off: () => void } | undefined;
  const sync = (): void => {
    // Only a row of pol's own tree or an app pol published hands anything to the page (packages/device views.ts show).
    const shown = door.shown().find((s) => s.view === HEALTH);
    if (drawn && shown?.plugin === drawn.plugin && shown.api === drawn.api) return;
    drawn?.off();
    drawn = undefined;
    if (!shown) return;
    const face = { os: os(), api: withSaid(shown.api, shown.plugin), hooks: { words } };
    let registered: (() => void) | undefined;
    let gone = false;
    views[HEALTH]?.load().then(
      (component) => {
        if (gone) return;
        registered = registry.inject("main", () =>
          registry.register({ name: "main", key: shown.plugin, inject: () => face }, inV02Box(component)),
        );
      },
      (err: unknown) => ctx.logger("ui").warn(err),
    );
    drawn = {
      plugin: shown.plugin,
      api: shown.api,
      off: () => {
        gone = true;
        registered?.();
      },
    };
  };
  sync();
  door.watch(sync);
  ctx.effect(() => () => drawn?.off(), "ui.health");
}
