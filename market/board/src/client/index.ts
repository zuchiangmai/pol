import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type {} from "../index.ts";
import { BoardPage, type Face } from "./page.tsx";

export const inject = ["slots", "model.board"];

export function apply(ctx: Context): void {
  const model = ctx["model.board"];
  const commands = bindCommands(model.commands, "board");
  const face: Face = { hooks: model.sources, commands };
  ctx.on("link/state", (state) => {
    if (state !== "up") model.disconnect();
  });
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "board", locale: "board", inject: () => face }, BoardPage));
}
