// 护照's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry, the layout
// and its object layer's services: the model the plugin provides
// (model.passport) and the passport itself (passport), which takes an
// invitation. It registers the booklet in `main` under the plugin's name,
// app-passport, and the booklet's addresses with the layout: /passport and
// what follows it (ui-layout addresses.ts passportAt). An invitation in the
// address (/passport/join/<city>#<code>) is handed to the passport once, while
// the page draws nothing; the address then is /passport, so going back does
// not hand it over again. When the passport unloads, the model goes, this
// plugin stops, and the booklet and its addresses with it. What touches the
// browser is in browser.ts, handed to the booklet with the model's sources and
// actions.

import { passportAt } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
import type {} from "@pol/ui-identity";
import type { PanelInfo } from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, lazy, type ReactNode, Suspense } from "react";
import type {} from "../index.ts";
import type { PassportFace } from "./booklet.tsx";
import { browser } from "./browser.ts";

const LazyPassportPage = lazy(async () => ({ default: (await import("./booklet.tsx")).PassportPage }));
function PassportPage(props: Parameters<typeof import("./booklet.tsx").PassportPage>[0]): ReactNode {
  return createElement(Suspense, { fallback: null }, createElement(LazyPassportPage, props));
}

export const inject = ["slots", "layout", "model.passport", "passport"];

/** The booklet's key in `main`, and its page's. */
const KEY = "app-passport";
/** What stands in `main` while an invitation in the address is handed to the passport: nothing. */
const HANDING = "app-passport.handing";

/** Whether the address carries an invitation for the passport to take. */
const inviting = (at: PanelInfo): boolean => passportAt({ pathname: at.path, hash: at.hash }).invite !== undefined;

/** While an invitation in the address is handed to the passport, the page waits: the booklet then turns to it. */
function Handing(): null {
  return null;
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

  // /passport and what follows it (/passport/visit/<city>, /passport/join/<city>#<code>), named 护照 in the words the
  // shell named it in before (passport), so their translations apply.
  const layout = ctx.layout;
  layout.page({
    key: KEY,
    exact: ["/passport"],
    prefixes: ["/passport/"],
    title: () => words.passport("护照"),
    wide: true,
    draws: (at) => [{ key: inviting(at) ? HANDING : KEY, sub: "" }],
  });

  // An invitation in the address is handed to the passport once: it holds it and turns to that city's page, and
  // signs nothing by itself. The address then is the passport's own, so going back does not hand it over again.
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
