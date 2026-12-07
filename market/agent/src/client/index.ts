import { withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { AgentModel } from "../model.ts";
import { type AgentFace, AgentPage, agentUiStore } from "./page.tsx";

export const inject = ["slots", "model.agent"];

export function apply(ctx: Context): void {
  const raw = ctx["model.agent"];
  const model: AgentModel = withSaid(raw, "agent");
  const face = (): AgentFace => ({
    hooks: { agent: model.sources.state },
    refresh: model.refresh,
    open: model.open,
    clearActive: model.clearActive,
    start: model.start,
    approve: model.approve,
    say: model.say,
    stop: model.stop,
  });
  const store = agentUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "agent", locale: "agent", store, inject: face }, AgentPage));
}
