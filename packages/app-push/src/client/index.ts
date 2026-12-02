import { describe } from "@pol/locale/perm";
import { withSaid } from "@pol/ui/helpers";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, lazy, type ReactNode, Suspense } from "react";
import type {} from "../model.ts";
import { pushStore } from "./draft.ts";
import { DOMAINS, type PushFace, type Say } from "./face.ts";

const LazyPushPage = lazy(async () => ({ default: (await import("./page.tsx")).PushPage }));
function PushPage(props: Parameters<typeof import("./page.tsx").PushPage>[0]): ReactNode {
  const bar = props.renderFactorySlot("city.bar", {
    title: props.t("出品"),
    picture: { art: "stoa", ground: "kiln" },
    goBack: "/workshop",
  });
  const line = props.renderFactorySlot("city.line", {});
  const fallback = createElement("div", { className: "frame push-frame" }, bar, line, createElement(PageSkeleton));
  return createElement(Suspense, { fallback }, createElement(LazyPushPage, props));
}

export const inject = ["slots", "layout", "locale", "model.push"];

export function apply(ctx: Context): void {
  const model = ctx["model.push"];
  const words = Object.fromEntries(DOMAINS.map((d) => [d, ctx.locale.bind(d) as Say])) as PushFace["words"];
  const own = ctx.locale.bind("pol-push") as Say;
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
