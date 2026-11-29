import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { ZutalkModel } from "../model.ts";
import { type ZutalkFace, ZutalkPage } from "./page.tsx";
import { type EventRecordFace, EventRecordSlot } from "./slot.tsx";
import { zutalkStore } from "./store.ts";

export const inject = ["slots", "model.zutalk"];

export function apply(ctx: Context): void {
  const model: ZutalkModel = ctx["model.zutalk"];
  const actions = withSaid({ grant: model.grant, revoke: model.revoke }, "zutalk");
  const face = (): ZutalkFace => ({ hooks: model.sources, grant: actions.grant, revoke: actions.revoke });
  const recordFace = (): EventRecordFace => ({ hooks: model.sources });
  const store = zutalkStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "zutalk", locale: "zutalk", store, inject: face }, ZutalkPage));
  ctx.slots.inject("events.record", () =>
    ctx.slots.register({ name: "events.record", id: "zutalk", order: 10, locale: "zutalk", inject: recordFace }, EventRecordSlot),
  );
}
