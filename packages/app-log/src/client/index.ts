import { decodedRest } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
import { withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import { createElement, lazy, type ReactNode, Suspense } from "react";
import type {} from "../model.ts";
import { copy, save } from "./browser.ts";
import { type LogFace, logStore } from "./face.ts";
import { kindOf } from "./kinds.ts";

const LazyLogPage = lazy(async () => ({ default: (await import("./page.tsx")).LogPage }));
function LogPage(props: Parameters<typeof import("./page.tsx").LogPage>[0]): ReactNode {
  return createElement(Suspense, { fallback: null }, createElement(LazyLogPage, props));
}

export const inject = ["slots", "layout", "model.log"];

export function apply(ctx: Context): void {
  const model = ctx["model.log"];
  const actions = withSaid(
    {
      json: model.json,
      check: model.check,
      exportText: model.exportText,
      importText: model.importText,
      give: model.give,
      take: model.take,
    },
    "log",
  );
  const scrolled = { list: 0, frame: 0 };
  const face = (): LogFace => ({
    hooks: model.sources,
    kindOf,
    scrolled,
    json: actions.json,
    check: actions.check,
    give: actions.give,
    take: actions.take,
    importText: actions.importText,
    importFile: async (file) => actions.importText(await file.text()),
    exportFile: async (kind, name) => save(name, await actions.exportText(kind)),
    copy,
  });
  const store = logStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "app-log", locale: "log", store, inject: face }, LogPage));
  const kiln = domain("kiln");
  ctx.layout.page({
    key: "app-log",
    exact: ["/settings/log"],
    prefixes: ["/settings/log/"],
    title: () => kiln("设置"),
    wide: true,
    draws: (at) => [{ key: "app-log", sub: decodedRest(at.rest) }],
  });
}
