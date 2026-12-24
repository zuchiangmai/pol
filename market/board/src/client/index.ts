import { bindCommands, defineStore } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type {} from "../model.ts";
import { BoardPage, type Face } from "./page.tsx";

export const inject = ["slots", "model.board"];

export function apply(ctx: Context): void {
  const model = ctx["model.board"];
  const commands = bindCommands(model.commands, "board");
  const store = defineStore({
    init: () => ({ tab: "agents" }),
    actions: {
      selectTab(state, tab: string) {
        state.tab = tab;
      },
    },
  });
  const face: Face = { hooks: model.sources, commands };
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "board", locale: "board", store, inject: () => face }, BoardPage));
}
