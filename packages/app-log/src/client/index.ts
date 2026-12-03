import { decodedRest } from "@pol/contract/routes";
import { domain } from "@pol/locale/words";
import { withSaid } from "@pol/ui/helpers";
import type {} from "@pol/ui-layout";
import type { Context } from "cordis";
import type {} from "../model.ts";
import { copy, save } from "./browser.ts";
import { type LogFace, logStore } from "./face.ts";
import { kindOf } from "./kinds.ts";

export const inject = ["slots", "layout", "model.log"];

export async function apply(ctx: Context): Promise<void> {
  const { LogPage } = await import("./page.tsx");
  if (!ctx.fiber.uid) return;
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
  const tVault = domain("pol-vault");
  ctx.layout.page({
    key: "app-log",
    exact: ["/settings/log"],
    prefixes: ["/settings/log/"],
    title: () => tVault("签名记录"),
    wide: true,
    draws: (at) => [{ key: "app-log", sub: decodedRest(at.rest) }],
  });
}
