import { declareTypes, type Grants } from "@pol/app-kit";
import { type BoardContext, boardModel } from "./model.ts";

export const name = "board";
export const inject = {
  required: ["city", "random"],
  optional: ["svc.workflow", "svc.agent", "domain.services", "data", "clock"],
} as const;
export const grants: Grants = {
  data: {
    read: ["board/outbox", "board/idempotency"],
    write: ["board/outbox", "board/idempotency"],
  },
};
export const types = declareTypes([
  { type: "board/outbox", word: "City Board", reach: "device", growth: "state" },
  { type: "board/idempotency", word: "City Board", reach: "device", growth: "state" },
]);

export function apply(ctx: BoardContext): void {
  ctx.provide("model.board", boardModel(ctx));
}
