import { bindCommands, withSaid } from "@pol/ui/helpers";
import type { Context } from "cordis";
import type { AgentModel } from "../model.ts";
import { type AgentFace, AgentPage, agentUiStore } from "./page.tsx";

export const inject = ["slots", "model.agent"];

export function apply(ctx: Context): void {
  const raw = ctx["model.agent"];
  const model: AgentModel = withSaid(raw, "agent");
  const cmds = bindCommands(raw.commands, "agent");
  const face = (): AgentFace => ({
    hooks: { agent: model.sources.state },
    refresh: model.refresh,
    open: async (job) => {
      await cmds.open({ job });
    },
    clearActive: model.clearActive,
    start: async (ask, options) => {
      const res = await cmds.start({ ask, ...(options?.sandbox !== undefined ? { sandbox: options.sandbox } : {}) });
      return res.ok ? res.data.job : undefined;
    },
    approve: async (callId, allow, input) => {
      await cmds.approve({ callId, allow, ...(input !== undefined ? { input } : {}) });
    },
    say: async (text) => {
      await cmds.say({ text });
    },
    stop: async () => {
      await cmds.stop({});
    },
  });
  const store = agentUiStore();
  ctx.slots.inject("main", () => ctx.slots.register({ name: "main", key: "agent", locale: "agent", store, inject: face }, AgentPage));
}
