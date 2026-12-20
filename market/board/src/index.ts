import { declareTypes, type Grants } from "@pol/app-kit";
import { type BoardContext, boardModel } from "./model.ts";

export const name = "board";
export const inject = { required: ["city", "random"], optional: ["svc.workflow"] } as const;
export const grants: Grants = {};
export const types = declareTypes([]);

export function apply(ctx: BoardContext): void {
  ctx.provide("model.board", boardModel(ctx));
}
