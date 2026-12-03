import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { EmbassyRolesPanel, type RoleFace, RolePage } from "./page.tsx";
import { roleStore } from "./store.ts";

export const inject = ["slots", "model.role"];

export function apply(ctx: Context): void {
  const model = ctx["model.role"];
  const acts = withSaid(
    {
      saveBadge: model.saveBadge,
      removeBadge: model.removeBadge,
      grantBadge: model.grantBadge,
      revokeBadge: model.revokeBadge,
      saveCohort: model.saveCohort,
      removeCohort: model.removeCohort,
    },
    "role",
  );
  const face: RoleFace = {
    hooks: { board: model.sources.board },
    saveBadge: acts.saveBadge,
    removeBadge: acts.removeBadge,
    grantBadge: acts.grantBadge,
    revokeBadge: acts.revokeBadge,
    saveCohort: acts.saveCohort,
    removeCohort: acts.removeCohort,
  };
  const store = roleStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "role", locale: "role", store, inject: () => face }, RolePage));
  ctx.slots.inject("embassy.roles", () =>
    ctx.slots.register({ name: "embassy.roles", id: "role", order: 0, locale: "role", inject: () => face }, EmbassyRolesPanel),
  );
}
