import type { AppContext, Grants } from "@pol/app-kit";
import { PAGE_SERVICES } from "@pol/app-kit";
import { deskOf } from "./desk.ts";

export { types } from "./types.ts";

export const name = "tape";
export const inject = { required: [...PAGE_SERVICES, "files"], optional: ["svc.stt"] } as const;
export const grants: Grants = {
  keys: { types: ["tape/take", "arc/item", "arc/file"] },
  files: { write: ["audio/*", "image/*", "application/json"] },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>): void {
  ctx.views.show("tape", deskOf(ctx));
}
