import { type AppContext, derive, type Grants, PAGE_SERVICES } from "@pol/app-kit";
import { eventsOf, MARKS, OPTIONAL, PREF } from "./api.ts";

export { types } from "./types.ts";

export const name = "events";
export const inject = { required: [...PAGE_SERVICES, "pod", "data", "files", "keys"], optional: OPTIONAL } as const;
export const grants: Grants = {
  keys: { types: ["ev/event", "ev/edit", "ev/hosts", "ev/join", "ev/ok", "ev/seen", "ev/checkin", "ev/review", "ev/ticket", "form/entry"] },
  data: { read: [PREF, MARKS], write: [PREF, MARKS] },
  files: { write: ["image/*"] },
};

export function apply(ctx: AppContext<(typeof inject.required)[number], (typeof inject.optional)[number]>): void {
  const model = eventsOf(ctx);
  ctx.views.show("events", model);
  ctx.provide?.("domain.events", { events: derive([model.sources.events], (snap) => snap) });
}
