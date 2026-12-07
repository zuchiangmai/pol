import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { boardOf } from "./board.ts";
import { solaCommands } from "./commands.ts";
import { layerOf, OPTIONAL } from "./layer.ts";
import type { SolaModel } from "./model.ts";
import { SIGNS } from "./records.ts";

export { types } from "./types.ts";

export const name = "sola";
export const inject = { required: PAGE_SERVICES, optional: OPTIONAL } as const;
export const grants: Grants = { keys: { types: [...SIGNS] } };

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], (typeof OPTIONAL)[number]>;

export function apply(ctx: Ctx): void {
  const { layer, readLayer, refresh, ...acts } = layerOf(ctx);
  const { board, load, readBoard, save, choose } = boardOf(ctx);
  const commands = solaCommands({
    readLayer,
    readBoard,
    ...acts,
    save,
    choose,
  });
  const model: SolaModel = {
    sources: { layer, board },
    commands,
    ...acts,
    save,
    choose,
    async refresh() {
      await Promise.all([refresh(), load()]);
    },
  };
  ctx.provide("model.sola", model);
}
