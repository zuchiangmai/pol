import {
  type ActionOutcome,
  type CommandRunContext,
  defineCommands,
  type IdempotencyStore,
  paginateEventItems,
  refused,
  type Schema,
  s,
} from "@pol/app-kit";
import { description as agentDescription, CITY_NOTE_LIMITS } from "@pol/contract/svc/demos";
import { type BoardAction, type BoardSnapshot, description } from "@pol/contract/svc/workflow";
import { type FieldDescription, type Ret, retOf } from "@pol/zu";

type Result = { board: BoardSnapshot };
export type CitySkillListResult = Ret<typeof agentDescription, "skills-list">;
export type CitySkill = CitySkillListResult["skills"][number];
export type CityMemoryListResult = Ret<typeof agentDescription, "memory-list">;
export type CityMemory = CityMemoryListResult["memories"][number];
export type CityMemorySaveResult = Ret<typeof agentDescription, "memory-save">;
export type CityMemoryDeleteResult = Ret<typeof agentDescription, "memory-remove">;
export interface CityPass {
  readonly bot: string;
  readonly key: string;
  readonly who: string;
  readonly cap: string;
  readonly can: readonly string[];
  readonly end?: number | bigint;
  readonly active: boolean;
  readonly createdAt: number | bigint;
  readonly updatedAt: number | bigint;
}
export type CityPassListResult = { readonly passes: readonly CityPass[] };
export type CityPassGrantResult = { readonly pass: CityPass };
export type CityPassRevokeResult = Ret<typeof agentDescription, "devices-revoke">;

export interface CitySkillChangePayload {
  readonly slug: string;
  readonly revision: string;
  readonly action: "save" | "restore" | "delete";
  readonly name?: string | undefined;
  readonly summary?: string | undefined;
  readonly steps?: readonly string[] | undefined;
}

export interface CityMemorySavePayload {
  readonly id?: string | undefined;
  readonly expectedUpdatedAt?: number | undefined;
  readonly topic?: string | undefined;
  readonly text: string;
}

export interface CityMemoryDeletePayload {
  readonly id: string;
  readonly expectedUpdatedAt: number;
}

export interface CityPassGrantPayload {
  readonly bot: string;
  readonly can: readonly string[];
}

export interface CityPassRevokePayload {
  readonly bot: string;
}

export interface BoardAgentOps {
  listSkills(bot: string): Promise<ActionOutcome<CitySkillListResult>>;
  changeSkill(bot: string, payload: CitySkillChangePayload): Promise<ActionOutcome<CitySkillListResult>>;
  listMemories(bot: string): Promise<ActionOutcome<CityMemoryListResult>>;
  saveMemory(bot: string, payload: CityMemorySavePayload): Promise<ActionOutcome<CityMemorySaveResult>>;
  deleteMemory(bot: string, payload: CityMemoryDeletePayload): Promise<ActionOutcome<CityMemoryDeleteResult>>;
  listPasses(cityId: string, bot?: string): Promise<ActionOutcome<CityPassListResult>>;
  grantPass(payload: CityPassGrantPayload): Promise<ActionOutcome<CityPassGrantResult>>;
  revokePass(payload: CityPassRevokePayload): Promise<ActionOutcome<CityPassRevokeResult>>;
}

export interface BoardOps {
  readonly idempotencyStore?: IdempotencyStore | undefined;
  readonly now?: (() => number) | undefined;
  readonly agent?: BoardAgentOps | undefined;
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
    agentId: s.doc(s.text(200), "ID of the Replay agent"),
    reviewerId: s.doc(s.text(200), "ID of the slide-matching agent (same as agentId for single-agent rules)"),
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
const paged = (call: string) => {
  const base = retOf(agentDescription, call);
  const fields = base.fields as Readonly<Record<string, FieldDescription>> | undefined;
  return {
    ...base,
    type: "map" as const,
    fields: { ...fields, nextCursor: { type: "string" as const, doc: "Pass as cursor to read the next page" } },
  };
};
const pageArgs = {
  limit: s.optional(s.doc(s.int(), "Maximum number of entries to return")),
  cursor: s.optional(s.doc(s.string(256), "Exact nextCursor from the previous page")),
};
interface PageArgs {
  readonly limit?: number | undefined;
  readonly cursor?: string | undefined;
}
type Paged<R> = R & { readonly nextCursor?: string };

async function pageOf<K extends string, T, R extends { readonly [P in K]: readonly T[] }>(
  pending: Promise<ActionOutcome<R>>,
  field: K,
  keyOf: (item: T) => string,
  { limit, cursor }: PageArgs,
): Promise<ActionOutcome<Paged<R>>> {
  const res = await pending;
  if (!res.ok) return res;
  const page = paginateEventItems(res.data[field], limit, cursor, keyOf);
  return {
    ok: true,
    data: { ...res.data, [field]: page.items, ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}) },
  };
}

const CITY_PASS_RET_SHAPE: FieldDescription = {
  type: "map",
  req: ["bot", "key", "who", "cap", "can", "active", "createdAt", "updatedAt"],
  fields: {
    bot: { type: "string" },
    key: { type: "string" },
    who: { type: "string" },
    cap: { type: "string" },
    can: { type: "list", items: { type: "string" } },
    end: { type: "integer" },
    active: { type: "boolean" },
    createdAt: { type: "integer" },
    updatedAt: { type: "integer" },
  },
};
const skillListRet = { ...retOf(agentDescription, "skills-list"), type: "map" as const };
const skillPageRet = paged("skills-list");
const memoryPageRet = paged("memory-list");
const passPageRet = {
  type: "map" as const,
  req: ["passes"],
  fields: {
    passes: { type: "list" as const, items: CITY_PASS_RET_SHAPE },
    nextCursor: { type: "string" as const, doc: "Pass as cursor to read the next page" },
  },
};
const memorySaveRet = { ...retOf(agentDescription, "memory-save"), type: "map" as const };
const memoryDeleteRet = { ...retOf(agentDescription, "memory-remove"), type: "map" as const };
const passGrantRet = {
  type: "map" as const,
  req: ["pass"],
  fields: { pass: CITY_PASS_RET_SHAPE },
};
const passRevokeRet = { ...retOf(agentDescription, "devices-revoke"), type: "map" as const };
const unavailableAgent = () => Promise.resolve(refused("unavailable", "Agent service is unavailable."));

type CommandArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args: Schema<infer A> } ? A : never;
};
type CommandRetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...args: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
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
    updateAgent: write(
      "updateAgent",
      "Update a public agent's name and duty.",
      s.object({
        ...target,
        name: s.doc(s.text(140), "Public agent name"),
        duty: s.doc(s.text(1500), "Work this agent is responsible for"),
      }),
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
            monthlyMicros: s.doc(s.int(), "Monthly limit for this draft in millionths of a US dollar"),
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
    listSkills: {
      doc: "List saved and learned skills of an active city agent.",
      effect: "read" as const,
      args: s.object({ bot: s.doc(s.text(64), "City agent ID"), ...pageArgs }),
      ret: skillPageRet,
      run: ({ bot, ...page }: { bot: string } & PageArgs): Promise<ActionOutcome<Paged<CitySkillListResult>>> =>
        pageOf(ops.agent?.listSkills(bot) ?? unavailableAgent(), "skills", (skill: CitySkill) => skill.slug, page),
    },
    changeSkill: {
      doc: "Save, restore or delete a skill on a city agent.",
      effect: "write" as const,
      confirm: true as const,
      args: s.object({
        bot: s.doc(s.text(64), "City agent ID"),
        slug: s.doc(s.string(120), "Skill slug or empty for new"),
        revision: s.doc(s.string(128), "Current skill revision or empty for new"),
        action: s.doc(s.oneOf("save", "restore", "delete"), "Skill change action"),
        name: s.optional(s.doc(s.text(80), "Skill name")),
        summary: s.optional(s.doc(s.text(240), "When to use this skill")),
        steps: s.optional(s.doc(s.array(s.text(512), 8), "Skill steps")),
        confirmed: confirmation,
      }),
      ret: skillListRet,
      run: (input: {
        bot: string;
        slug: string;
        revision: string;
        action: "save" | "restore" | "delete";
        name?: string | undefined;
        summary?: string | undefined;
        steps?: readonly string[] | undefined;
        confirmed: boolean;
      }): Promise<ActionOutcome<CitySkillListResult>> => {
        if (!input.confirmed)
          return Promise.resolve(refused("needs_approval", "Review this change first.", "confirmed", "Confirm the change and try again."));
        return (
          ops.agent?.changeSkill(input.bot, {
            slug: input.slug,
            revision: input.revision,
            action: input.action,
            ...(input.name !== undefined ? { name: input.name } : {}),
            ...(input.summary !== undefined ? { summary: input.summary } : {}),
            ...(input.steps !== undefined ? { steps: input.steps } : {}),
          }) ?? unavailableAgent()
        );
      },
    },
    listMemories: {
      doc: "List reference notes for an active city agent.",
      effect: "read" as const,
      args: s.object({ bot: s.doc(s.text(64), "City agent ID"), ...pageArgs }),
      ret: memoryPageRet,
      run: ({ bot, ...page }: { bot: string } & PageArgs): Promise<ActionOutcome<Paged<CityMemoryListResult>>> =>
        pageOf(ops.agent?.listMemories(bot) ?? unavailableAgent(), "memories", (memory: CityMemory) => memory.id, page),
    },
    saveMemory: {
      doc: "Create or update a reference note for a city agent.",
      effect: "write" as const,
      args: s.object({
        bot: s.doc(s.text(64), "City agent ID"),
        id: s.optional(s.doc(s.text(128), "Existing reference note ID")),
        expectedUpdatedAt: s.optional(s.doc(s.int(), "Last updated timestamp for optimistic lock")),
        topic: s.optional(s.doc(s.text(CITY_NOTE_LIMITS.topic), "Reference note topic")),
        text: s.doc(s.text(CITY_NOTE_LIMITS.text), "Reference note text"),
      }),
      ret: memorySaveRet,
      run: (input: {
        bot: string;
        id?: string | undefined;
        expectedUpdatedAt?: number | undefined;
        topic?: string | undefined;
        text: string;
      }): Promise<ActionOutcome<CityMemorySaveResult>> =>
        ops.agent?.saveMemory(input.bot, {
          ...(input.id !== undefined ? { id: input.id } : {}),
          ...(input.expectedUpdatedAt !== undefined ? { expectedUpdatedAt: input.expectedUpdatedAt } : {}),
          ...(input.topic !== undefined ? { topic: input.topic } : {}),
          text: input.text,
        }) ?? unavailableAgent(),
    },
    deleteMemory: {
      doc: "Delete a reference note from a city agent.",
      effect: "write" as const,
      confirm: true as const,
      args: s.object({
        bot: s.doc(s.text(64), "City agent ID"),
        id: s.doc(s.text(128), "Reference note ID"),
        expectedUpdatedAt: s.doc(s.int(), "Last updated timestamp for optimistic lock"),
        confirmed: confirmation,
      }),
      ret: memoryDeleteRet,
      run: (input: {
        bot: string;
        id: string;
        expectedUpdatedAt: number;
        confirmed: boolean;
      }): Promise<ActionOutcome<CityMemoryDeleteResult>> => {
        if (!input.confirmed)
          return Promise.resolve(refused("needs_approval", "Review this change first.", "confirmed", "Confirm the change and try again."));
        return (
          ops.agent?.deleteMemory(input.bot, {
            id: input.id,
            expectedUpdatedAt: input.expectedUpdatedAt,
          }) ?? unavailableAgent()
        );
      },
    },
    listPasses: {
      doc: "List city-signed capability passes for city agents.",
      effect: "read" as const,
      args: s.object({
        cityId: s.doc(s.text(128), "DID of the current city"),
        bot: s.optional(s.doc(s.text(64), "Optional city agent ID filter")),
        ...pageArgs,
      }),
      ret: passPageRet,
      run: ({
        cityId,
        bot,
        ...page
      }: { cityId: string; bot?: string | undefined } & PageArgs): Promise<ActionOutcome<Paged<CityPassListResult>>> =>
        pageOf(ops.agent?.listPasses(cityId, bot) ?? unavailableAgent(), "passes", (pass: CityPass) => pass.key, page),
    },
    grantPass: {
      doc: "Grant or update a city-signed capability pass for a city agent.",
      effect: "write" as const,
      confirm: true as const,
      args: s.object({
        bot: s.doc(s.text(64), "City agent ID"),
        can: s.doc(s.array(s.text(128), 32), "Granted service call scopes"),
        confirmed: confirmation,
      }),
      ret: passGrantRet,
      run: (input: { bot: string; can: readonly string[]; confirmed: boolean }): Promise<ActionOutcome<CityPassGrantResult>> => {
        if (!input.confirmed)
          return Promise.resolve(refused("needs_approval", "Review this change first.", "confirmed", "Confirm the change and try again."));
        return ops.agent?.grantPass({ bot: input.bot, can: input.can }) ?? unavailableAgent();
      },
    },
    revokePass: {
      doc: "Revoke a city agent's capability pass.",
      effect: "write" as const,
      confirm: true as const,
      args: s.object({
        bot: s.doc(s.text(64), "City agent ID"),
        confirmed: confirmation,
      }),
      ret: passRevokeRet,
      run: (input: { bot: string; confirmed: boolean }): Promise<ActionOutcome<CityPassRevokeResult>> => {
        if (!input.confirmed)
          return Promise.resolve(refused("needs_approval", "Review this change first.", "confirmed", "Confirm the change and try again."));
        return ops.agent?.revokePass({ bot: input.bot }) ?? unavailableAgent();
      },
    },
  };
  return defineCommands<CommandArgsOf<typeof defs>, CommandRetOf<typeof defs>>(defs, {
    app: "board",
    ...(ops.idempotencyStore ? { idempotencyStore: ops.idempotencyStore } : {}),
    ...(ops.now ? { now: ops.now } : {}),
  });
}
export type BoardCommands = ReturnType<typeof boardCommands>;
