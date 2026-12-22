import { type ActionOutcome, type CommandRunContext, defineCommands, type IdempotencyStore, refused, type Schema, s } from "@pol/app-kit";
import { type BoardAction, type BoardSnapshot, description } from "@pol/contract/svc/workflow";
import { retOf } from "@pol/zu";

type Result = { board: BoardSnapshot };
export interface BoardOps {
  readonly idempotencyStore?: IdempotencyStore | undefined;
  readonly now?: (() => number) | undefined;
  execute(action?: BoardAction, requestId?: string, cityId?: string): Promise<ActionOutcome<Result>>;
}
const target = {
  id: s.doc(s.text(200), "Agent, service, rule or task ID from the board"),
  revision: s.doc(s.int(), "Current revision of the selected agent, service, rule or task"),
};
const ref = s.object(target);
const confirmation = s.doc(s.boolean(), "Confirm the reviewed change");
const confirmed = s.object({ ...target, confirmed: confirmation });
const reply = s.object({ ...target, text: s.doc(s.text(2000), "Work group reply or reason for returning this task") });
const coordinator = s.doc(s.text(128), "DID of the coordinator to receive this work");
const rule = s.doc(
  s.object({
    name: s.doc(s.text(140), "Rule name"),
    methodId: s.doc(s.text(200), "ID of the shared method to follow"),
    agentId: s.doc(s.text(200), "ID of the agent that checks materials"),
    reviewerId: s.doc(s.text(200), "ID of a different agent that matches slides"),
    coordinator,
    backup: s.doc(s.string(128), "DID of a different coordinator, or an empty string for no backup"),
    trigger: s.doc(s.oneOf("daily", "event", "both"), "Run daily, on material changes, or both"),
    time: s.doc(s.text(5), "Daily start time in 24-hour HH:mm format"),
    timeZone: s.doc(s.text(120), "IANA time zone for the daily start time"),
    days: s.doc(s.int(), "Number of days of public materials to check, from 1 to 30"),
    budgetMicros: s.doc(s.int(), "Limit per task in millionths of a US dollar"),
    monthlyMicros: s.doc(s.int(), "Monthly limit for this rule in millionths of a US dollar"),
    autoAttach: s.doc(s.boolean(), "Attach slides automatically for a unique verified match"),
    requireReview: s.doc(s.boolean(), "Require human review before delivery"),
  }),
  "Draft rule including agents, schedule, spending limits and review requirements",
);
const ret = { ...retOf(description, "snapshot"), type: "map" as const };
type CommandArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args: Schema<infer A> } ? A : never;
};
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
  const defs = {
    snapshot: {
      doc: "Read current work, agents, services, rules, decisions and costs.",
      effect: "read" as const,
      args: s.object({ cityId: s.doc(s.text(128), "DID of the current city") }),
      ret,
      run: ({ cityId }: { cityId: string }): Promise<ActionOutcome<Result>> => ops.execute(undefined, undefined, cityId),
    },
    consent: write(
      "consent",
      "Allow this primary assistant to answer city work questions.",
      s.object({
        id: s.doc(s.string(200), "Current main assistant ID"),
        enabled: s.doc(s.boolean(), "Allow replies to public work questions"),
      }),
      true,
    ),
    share: write(
      "share",
      "Share a reviewed method with the city.",
      s.object({
        name: s.doc(s.text(140), "Shared method name"),
        steps: s.doc(s.text(4000), "Steps to follow and their scope"),
        checks: s.doc(s.text(2000), "How to verify the result"),
        exception: s.doc(s.text(2000), "When to stop and ask a coordinator"),
        confirmed: confirmation,
      }),
      true,
    ),
    addAgent: write(
      "addAgent",
      "Create a public agent with a defined duty.",
      s.object({ name: s.doc(s.text(140), "Public agent name"), duty: s.doc(s.text(1500), "Work this agent is responsible for") }),
    ),
    pauseAgent: write("pauseAgent", "Pause work assigned to an agent.", ref),
    resumeAgent: write("resumeAgent", "Resume work assigned to a paused agent.", ref, true),
    revokeAgent: write("revokeAgent", "Revoke an agent's authorization to run.", confirmed, true),
    saveService: write(
      "saveService",
      "Save a city service draft without starting work.",
      s.object({
        ...target,
        service: s.doc(
          s.object({
            agentId: s.doc(s.text(200), "Active city agent ID"),
            budgetMicros: s.doc(s.int(), "Limit per task in millionths of a US dollar"),
            monthlyMicros: s.doc(s.int(), "Monthly limit in millionths of a US dollar"),
          }),
          "Active city agent and per-task and monthly spending limits for this draft",
        ),
      }),
    ),
    enableService: write("enableService", "Approve the reviewed city service and spending limits.", confirmed, true),
    pauseService: write("pauseService", "Pause the current city service.", ref),
    resumeService: write("resumeService", "Resume the reviewed city service.", confirmed, true),
    revokeService: write("revokeService", "Revoke permission for this city service.", confirmed, true),
    cancelServiceTask: write("cancelServiceTask", "Stop this city service task for everyone.", confirmed, true),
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
    run: write(
      "run",
      "Run the rule on one public source.",
      s.object({ ...target, materialId: s.doc(s.text(300), "Public material ID from the board") }),
      true,
    ),
    reply: write("reply", "Send a reply to this work group.", reply),
    takeover: write("takeover", "Take responsibility for a pending decision.", ref),
    transfer: write("transfer", "Transfer this question to another coordinator.", s.object({ ...target, coordinator })),
    approve: write(
      "approve",
      "Approve this specific task revision.",
      s.object({ ...target, confirmed: confirmation, text: s.optional(s.doc(s.string(4000), "Notes to keep with the approval")) }),
      true,
    ),
    return: write("return", "Return this work with a reason.", reply),
    defer: write("defer", "Stop this task without changing the source.", ref),
    stop: write("stop", "Stop a running task.", ref, true),
    retry: write("retry", "Retry a reconciled task.", ref, true),
  };
  return defineCommands<CommandArgsOf<typeof defs>, Record<keyof typeof defs, Result>>(defs, {
    app: "board",
    ...(ops.idempotencyStore ? { idempotencyStore: ops.idempotencyStore } : {}),
    ...(ops.now ? { now: ops.now } : {}),
  });
}
export type BoardCommands = ReturnType<typeof boardCommands>;
