import type { Grants } from "@pol/app-kit";
import { PAGE_SERVICES } from "@pol/app-kit";
import { type CardCtx, cardOf } from "./card.ts";

export { types } from "./types.ts";

export const name = "card";
export const inject = [...PAGE_SERVICES, "files"] as const;
export const grants: Grants = {
  keys: { types: ["site/card"] },
  files: { write: ["image/*"] },
};

export function apply(ctx: CardCtx): void {
  ctx.provide("model.card", cardOf(ctx));
}
