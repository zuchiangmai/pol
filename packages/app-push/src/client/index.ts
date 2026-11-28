// 出品's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry, the layout,
// the words and the model its object layer provides (model.push). It
// registers the page under its key in `main` once the root has declared it,
// and its address, /push, with the layout. When 出品's row unloads, the model
// goes, this plugin stops, and both registrations with it.
//
// What touches the browser is here, not in a component (dsh's interface
// adapter; zumind 0160): reading the app file the person picked, and where
// the page is served, which an app's address starts with.

import { describe } from "@pol/locale/perm";
import { withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, lazy, type ReactNode, Suspense } from "react";
import type {} from "../model.ts";
import { pushStore } from "./draft.ts";
import { DOMAINS, type PushFace, type Say } from "./face.ts";

const LazyPushPage = lazy(async () => ({ default: (await import("./page.tsx")).PushPage }));
function PushPage(props: Parameters<typeof import("./page.tsx").PushPage>[0]): ReactNode {
  return createElement(Suspense, { fallback: null }, createElement(LazyPushPage, props));
}

export const inject = ["slots", "layout", "locale", "model.push"];

export function apply(ctx: Context): void {
  const model = ctx["model.push"];
  const words = Object.fromEntries(DOMAINS.map((d) => [d, ctx.locale.bind(d) as Say])) as PushFace["words"];
  const own = ctx.locale.bind("pol-push") as Say;
  // What an action throws is in source words; it reaches the page in the person's.
  const actions = withSaid({ publish: model.publish, release: model.release, withdraw: model.withdraw }, "pol-push");
  const face = (): PushFace => ({
    hooks: model.sources,
    words,
    describe,
    host: globalThis.location?.host ?? "",
    readFile: async (file) => model.inspect({ name: file.name, size: file.size, text: await file.text() }),
    ...actions,
  });
  ctx.layout.page({ key: "push", exact: ["/push"], title: () => own("出品"), wide: true });
  const store = pushStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "push", locale: "pol-push", store, inject: face }, PushPage));
}
