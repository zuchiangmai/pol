import { type ActionOutcome, type CommandRunContext, defineCommands, refused, type Schema, s } from "@pol/app-kit";
import { type BoardAction, type BoardSnapshot, description } from "@pol/contract/svc/workflow";
import { retOf } from "@pol/zu";

type Result = { board: BoardSnapshot };
export interface BoardOps {
  execute(action?: BoardAction, requestId?: string, cityId?: string): Promise<ActionOutcome<Result>>;
}
const target = { id: s.text(200), revision: s.int() };
const ref = s.object(target);
const confirmed = s.object({ ...target, confirmed: s.boolean() });
const reply = s.object({ ...target, text: s.text(2000) });
const rule = s.object({
  name: s.text(140),
  methodId: s.text(200),
  agentId: s.text(200),
  reviewerId: s.text(200),
  coordinator: s.text(128),
  backup: s.string(128),
  trigger: s.oneOf("daily", "event", "both"),
  time: s.text(5),
  timeZone: s.text(120),
  days: s.int(),
  budgetMicros: s.int(),
  monthlyMicros: s.int(),
  autoAttach: s.boolean(),
  requireReview: s.boolean(),
});
const ret = { ...retOf(description, "snapshot"), type: "map" as const };
export function boardCommands(ops: BoardOps) {
  function write<A extends Omit<BoardAction, "action">>(action: string, doc: string, args: Schema<A>, confirm = false) {
    return {
      doc,
      effect: "write" as const,
      args,
      ret,
      confirm: confirm ? (true as const) : undefined,
      run: (input: A, env?: CommandRunContext): Promise<ActionOutcome<Result>> => {
        if (confirm && "confirmed" in input && !input.confirmed)
          return Promise.resolve(refused("needs_approval", "Review this change first.", "confirmed", "Confirm the change and try again."));
        return ops.execute({ ...input, action }, env?.idempotencyKey);
      },
    };
  }
  return defineCommands(
    {
      snapshot: {
        doc: "Read current work, agents, rules, decisions and costs.",
        effect: "read",
        args: s.object({ cityId: s.text(128) }),
        ret,
        run: ({ cityId }) => ops.execute(undefined, undefined, cityId),
      },
      consent: write(
        "consent",
        "Allow this primary assistant to answer city work questions.",
        s.object({ id: s.string(200), enabled: s.boolean() }),
        true,
      ),
      share: write(
        "share",
        "Share a reviewed method with the city.",
        s.object({ name: s.text(140), steps: s.text(4000), checks: s.text(2000), exception: s.text(2000), confirmed: s.boolean() }),
        true,
      ),
      addAgent: write("addAgent", "Create a public agent with a defined duty.", s.object({ name: s.text(140), duty: s.text(1500) })),
      pauseAgent: write("pauseAgent", "Pause work assigned to an agent.", ref),
      resumeAgent: write("resumeAgent", "Resume work assigned to a paused agent.", ref, true),
      revokeAgent: write("revokeAgent", "Revoke an agent's authorization to run.", confirmed, true),
      save: write(
        "save",
        "Create a rule or revise an existing rule.",
        s.object({ id: s.optional(target.id), revision: s.optional(target.revision), rule }),
      ),
      preview: write("preview", "Test the draft on current public materials without writing.", ref),
      grant: write("grant", "Approve new permissions and spending limits for this tested draft.", confirmed, true),
      grantRollback: write("grantRollback", "Approve restoring higher permissions or spending for the previous version.", confirmed, true),
      enable: write("enable", "Activate a reviewed version and its spending limits.", confirmed, true),
      pause: write("pause", "Pause work from this rule.", ref),
      resume: write("resume", "Resume a paused rule after checking authorization.", confirmed, true),
      revoke: write("revoke", "Revoke authorization for a rule.", confirmed, true),
      rollback: write("rollback", "Restore a previous rule version.", confirmed, true),
      run: write("run", "Run the rule on one public source.", s.object({ ...target, materialId: s.text(300) }), true),
      reply: write("reply", "Send a reply to this work group.", reply),
      takeover: write("takeover", "Take responsibility for a pending decision.", ref),
      transfer: write("transfer", "Transfer this question to another coordinator.", s.object({ ...target, coordinator: s.text(128) })),
      approve: write(
        "approve",
        "Approve this specific task revision.",
        s.object({ ...target, confirmed: s.boolean(), text: s.optional(s.string(4000)) }),
        true,
      ),
      return: write("return", "Return this work with a reason.", reply),
      defer: write("defer", "Skip this task without changing the source.", ref),
      stop: write("stop", "Stop a running task.", ref, true),
      retry: write("retry", "Retry a reconciled task.", ref, true),
    },
    { app: "board", idempotencyStore: { get: () => undefined, set: () => {} } },
  );
}
export type BoardCommands = ReturnType<typeof boardCommands>;
