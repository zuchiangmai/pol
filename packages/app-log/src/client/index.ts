// 日志's interface plugin, as DeepSeek Harness writes one (its ui-slots
// README): a plain Cordis plugin that injects the slot registry, the layout
// and its object layer's service, the model the plugin provides (model.log).
// It registers the page in `main` under the plugin's name, app-log, and its
// addresses with the layout, under 设置's: /settings/log, and a record at
// /settings/log/<id>. When 日志 unloads, the model goes, this plugin stops,
// and the page and its addresses with it.
//
// What touches the browser is here, not in a component (dsh's interface
// adapter; zumind 0160): reading the file the person picked, and writing
// the file to download and the clipboard (browser.ts). A kind of record is
// said here too (kinds.ts).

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
  // What an action throws is in source words; it reaches the page in the person's.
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
  // Where the list and the page were scrolled to, for as long as the registration stands.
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
  // 日志's addresses, under 设置's: /settings/log, and a record at /settings/log/<id> (the page's `sub`). The tab says
  // 设置, as for the rest of 设置.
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
