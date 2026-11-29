import type { AppContext, Grants } from "@pol/app-kit";
import { Accounts, deskOf, Notes, Recent } from "./desk.ts";

export { types } from "./types.ts";

export const name = "health-desk";
export const inject = ["views", "clock", "data", "random"] as const;
export const grants: Grants = {
  data: { read: [Notes.type, Recent.type, Accounts.type], write: [Notes.type, Recent.type, Accounts.type] },
};

export function apply(ctx: AppContext<(typeof inject)[number]>): void {
  ctx.views.show("health-desk", deskOf(ctx));
}
