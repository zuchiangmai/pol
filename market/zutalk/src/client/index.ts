import { backTo } from "@pol/app-kit";
import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { ZutalkModel } from "../model.ts";
import { type ZutalkFace, ZutalkPage } from "./page.tsx";
import { ZutalkTool, type ZutalkToolFace } from "./slot.tsx";
import { zutalkStore } from "./store.ts";

export const inject = ["slots", "model.zutalk"];

export function apply(ctx: Context): void {
  const model: ZutalkModel = ctx["model.zutalk"];
  const cmds = bindCommands(model.commands, "zutalk");
  const face = (): ZutalkFace => ({
    hooks: model.sources,
    grant: (to, cents, days) => cmds.grant({ to, cents, days }),
    revoke: (id) => cmds.revoke({ id }),
    refresh: () => cmds.refresh(),
    saveToArchive: (input) => cmds.saveToArchive(input),
    backTo,
  });
  const toolFace = (): ZutalkToolFace => ({ hooks: model.sources, onMac: () => /Mac/i.test(navigator.platform || navigator.userAgent) });
  const store = zutalkStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "zutalk", locale: "zutalk", store, inject: face }, ZutalkPage));
  ctx.slots.inject("events.toolbox", () =>
    ctx.slots.register({ name: "events.toolbox", id: "zutalk", order: 30, locale: "zutalk", inject: toolFace }, ZutalkTool),
  );
}
