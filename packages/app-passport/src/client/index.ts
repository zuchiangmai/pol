import { passportAt } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
import type { EntryProps } from "@pol/ui";
import type {} from "@pol/ui-identity";
import { PageSkeleton } from "@pol/ui-kit/page-state";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, lazy, type ReactNode, Suspense } from "react";
import type {} from "../index.ts";
import type { PassportFace } from "./booklet.tsx";
import { browser } from "./browser.ts";

const LazyPassportPage = lazy(async () => ({ default: (await import("./booklet.tsx")).PassportPage }));
function PassportShellFallback(props: Pick<EntryProps<"main", object>, "renderFactorySlot">): ReactNode {
  const title = domain("passport")("护照");
  const bar = props.renderFactorySlot("city.bar", { title, picture: { app: { icon: "p-passport", color: "blue" } }, named: false });
  const line = props.renderFactorySlot("city.line", {});
  return createElement("div", { className: "ppf" }, bar, line, createElement(PageSkeleton, { label: title }));
}
function PassportPage(props: Parameters<typeof import("./booklet.tsx").PassportPage>[0]): ReactNode {
  return createElement(Suspense, { fallback: createElement(PassportShellFallback, props) }, createElement(LazyPassportPage, props));
}

export const inject = ["slots", "layout", "model.passport", "passport"];

const KEY = "app-passport";
const HANDING = "app-passport.handing";

const inviting = (at: PanelInfo): boolean => passportAt({ pathname: at.path, hash: at.hash }).invite !== undefined;

function Handing(props: EntryProps<"main", object>): ReactNode {
  return createElement(PassportShellFallback, props);
}

export function apply(ctx: Context): void {
  const model = ctx["model.passport"];
  const words = {
    passport: domain("passport"),
    os: domain("os"),
    kernel: domain("kernel"),
  };
  const face = (): PassportFace => ({
    ...browser,
    hooks: model.sources,
    words,
    code: model.code,
    claim: model.claim,
    ask: model.ask,
    take: model.take,
    turned: model.turned,
    giveCode: (code) => ctx.get("uiIdentity")?.giveCode(code) ?? false,
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: KEY, locale: "pol-passport", inject: face }, PassportPage));
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: HANDING }, Handing));

  const layout = ctx.layout;
  layout.page({
    key: KEY,
    exact: ["/passport"],
    prefixes: ["/passport/"],
    title: () => words.passport("护照"),
    wide: true,
    draws: (at) => [{ key: inviting(at) ? HANDING : KEY, sub: "" }],
  });

  let handing = false;
  const hand = (): void => {
    const at = layout.panelInfo.getSnapshot();
    if (handing || at.activePanelId !== KEY || !inviting(at)) return;
    handing = true;
    void ctx.passport
      .joinWith(`${at.path}${at.hash}`)
      .catch((err: unknown) => ctx.logger("passport").warn(err))
      .finally(() => {
        handing = false;
        layout.go("/passport", { replace: true });
      });
  };
  ctx.effect(() => layout.panelInfo.subscribe(hand), "passport.handing");
  hand();
}
