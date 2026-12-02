import { withSaid } from "@pol/ui/helpers";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, lazy, type ReactNode, Suspense } from "react";
import { GUIDE } from "../guide.ts";
import type { GuideFace } from "./guide.tsx";
import { Page } from "./page.tsx";
import { createUpgradeWords } from "./words.ts";

const LazyUpgradePage = lazy(async () => ({ default: (await import("./guide.tsx")).UpgradePage }));
function UpgradePage(props: Parameters<typeof import("./guide.tsx").UpgradePage>[0]): ReactNode {
  const onKeyPath = isKeyPath(props.usePanelInfo((i) => i.path));
  const title = onKeyPath ? props.words.kernel("登录") : props.words["pol-identity"]("升级你的身份");
  const back = onKeyPath
    ? { label: props.words.os("返回"), go: () => props.go("/receive") }
    : { label: props.words.os("返回桌面"), go: () => props.go("/") };
  const fallback = createElement(Page, { title, back, renderFactorySlot: props.renderFactorySlot }, createElement(PageSkeleton));
  return createElement(Suspense, { fallback }, createElement(LazyUpgradePage, props));
}

export const inject = ["slots", "layout", "model.upgrade"];

const KEY_PATH = "/upgrade/key";

const isKeyPath = (path: string): boolean => (path.length > 1 && path.endsWith("/") ? path.slice(0, -1) : path) === KEY_PATH;

export function apply(ctx: Context): void {
  const model = ctx["model.upgrade"];
  const actions = withSaid({ readKey: model.readKey, begin: model.begin, setName: model.setName }, GUIDE);
  const words = createUpgradeWords();
  const face = (): GuideFace => ({
    hooks: { guide: model.sources.guide },
    words,
    readKey: actions.readKey,
    begin: actions.begin,
    checkName: model.checkName,
    setName: actions.setName,
    enter: () => {
      const identity = ctx.get("uiIdentity") as { enter?(address?: string): void } | undefined;
      if (identity?.enter) identity.enter("/");
      else ctx.layout.go("/");
    },
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: GUIDE, locale: "pol-upgrade", inject: face }, UpgradePage));
  ctx.layout.page({
    key: GUIDE,
    exact: ["/upgrade", KEY_PATH],
    title: (path) => (isKeyPath(path) ? words.kernel("登录") : words["pol-identity"]("升级你的身份")),
    wide: true,
    draws: (at) => [{ key: GUIDE, sub: isKeyPath(at.path) ? "key" : "" }],
  });
}
