import { bindCommands } from "@pol/ui/helpers";
import type { Context } from "cordis";
import { EmbassyRolesPanel, type RoleFace, RolePage } from "./page.tsx";
import { roleStore } from "./store.ts";

export const inject = ["slots", "model.role"];

export function apply(ctx: Context): void {
  const model = ctx["model.role"];
  const cmds = bindCommands(model.commands, "role");
  const face: RoleFace = {
    hooks: { board: model.sources.board },
    saveBadge: (input) => cmds.saveBadge(input),
    removeBadge: (slug) => cmds.removeBadge({ slug }),
    grantBadge: (input) => cmds.grantBadge(input),
    revokeBadge: (badge, subject) => cmds.revokeBadge({ badge, subject }),
    saveCohort: (input) => cmds.saveCohort(input),
    removeCohort: (slug) => cmds.removeCohort({ slug }),
  };
  const store = roleStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "role", locale: "role", store, inject: () => face }, RolePage));
  ctx.slots.inject("embassy.roles", () =>
    ctx.slots.register({ name: "embassy.roles", id: "role", order: 0, locale: "role", inject: () => face }, EmbassyRolesPanel),
  );
}
