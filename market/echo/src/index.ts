import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { echoOf } from "./echo.ts";

export { types } from "./types.ts";

export const name = "echo";
export const inject = {
  required: [...PAGE_SERVICES, "data"],
  optional: ["svc.echo", "svc.link", "svc.ai", "domain.events", "domain.card", "domain.who"],
} as const;

export const grants: Grants = {
  keys: {
    types: ["echo/watch", "echo/identity", "echo/seed", "echo/mention", "echo/judge", "echo/cat", "echo/plan", "arc/item", "arc/hide"],
  },
  data: {
    read: ["echo/pref", "echo/note"],
    write: ["echo/pref", "echo/note"],
  },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>): void {
  const model = echoOf(ctx);
  ctx.provide("model.echo", model);
  ctx.provide("domain.echo", { graph: model.domainGraph });
}
