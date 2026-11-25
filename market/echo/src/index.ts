// Object layer of `@pol-market/echo`, running inside its SES compartment:
// folds in-city event attendance, cross-app backlinks (`live/*`, `tape/take`,
// `arc/*`, `site/page`, `post/note`), and outward mentions (`echo/seed`,
// `echo/mention`, `echo/judge`) into `model.echo`.

import { type AppContext, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { echoOf } from "./echo.ts";

export { types } from "./types.ts";

export const name = "echo";
export const inject = {
  required: [...PAGE_SERVICES, "data"],
  optional: ["svc.echo", "svc.link", "svc.ai"],
} as const;

export const grants: Grants = {
  keys: {
    types: ["echo/seed", "echo/mention", "echo/judge", "echo/cat", "echo/plan", "arc/item", "arc/hide"],
  },
  data: {
    read: ["echo/pref", "echo/note"],
    write: ["echo/pref", "echo/note"],
  },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>): void {
  ctx.views.show("echo", echoOf(ctx));
}
