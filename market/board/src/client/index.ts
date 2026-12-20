import { cell } from "@pol/app-kit";
import { bindCommands, defineStore } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type {} from "../model.ts";
import { BoardPage, type Face } from "./page.tsx";

export const inject = ["slots", "model.board"];

export function apply(ctx: Context): void {
  const model = ctx["model.board"];
  const commands = bindCommands(model.commands, "board");
  const foreground = cell(document.visibilityState !== "hidden");
  ctx.effect(() => {
    const watch = () => foreground.set(document.visibilityState !== "hidden");
    document.addEventListener("visibilitychange", watch);
    return () => document.removeEventListener("visibilitychange", watch);
  }, "board.visibility");
  const store = defineStore({
    init: () => ({ tab: "inbox" }),
    actions: {
      selectTab(state, tab: string) {
        state.tab = tab;
      },
    },
  });
  const face: Face = { hooks: { ...model.sources, foreground }, commands };
  ctx.on("link/state", (state) => {
    if (state !== "up") model.disconnect();
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "board", locale: "board", store, inject: () => face }, BoardPage));
}
