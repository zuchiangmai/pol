import type { ActionOutcome, AppCommandSummary, AppContext, PAGE_SERVICES } from "@pol/app-kit";
import { recordPluginActionReceipt } from "./adopt.ts";
import type { RunPluginActionInput, RunPluginActionResult } from "./commands.ts";
import {
  cloudSetupIssue,
  DEFAULT_CITY_BOTS,
  type DemosAttachment,
  type DemosDeliverable,
  type DemosReceipt,
  type DemosSnapshot,
  type DemosTaskDetail,
  isPlainRecord,
  previewDeliverable,
  resolveBotConnectedPlugins,
  SYSTEM_PLUGIN_APPS,
} from "./model.ts";
import { reviewWrite, runDeviceWrite, writeConflict } from "./operations.ts";

export type DemosCtx = AppContext<(typeof PAGE_SERVICES)[number] | "data" | "random", "svc.agent" | "commandBus" | "domain.events">;

export function coordinatorForbiddenOutcome(): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "forbidden",
      retryable: false,
      messageKey: "Only coordinators can use Assistant.",
    },
  };
}

export function isAgentStateUnconfigured(res: unknown): boolean {
  if (!isPlainRecord(res)) return false;
  if (res.configured === false) return true;
  return res.key === "missing" || res.key === "invalid" || res.key === "empty";
}

const limitMessages = new Set([
  "Your daily assistant access is paused. Contact a coordinator.",
  "Daily assistant access is paused city-wide. Contact a coordinator.",
  "Your daily assistant limit has been reached. Try again after midnight UTC.",
  "The city-wide daily assistant limit has been reached. Try again after midnight UTC.",
  "Your monthly AI budget is paused. Contact a coordinator to restore access.",
  "Your monthly AI budget has funds set aside for unconfirmed usage. Try again later.",
  "Your monthly AI budget has funds reserved for other requests. Wait for them to finish, then try again.",
  "Your monthly AI budget is used up. Try again next month (UTC) or ask a coordinator for more funds.",
  "The city's own monthly AI budget is paused. Contact a coordinator to restore access.",
  "The city's own monthly AI budget has funds set aside for unconfirmed usage. Try again later.",
  "The city's own monthly AI budget has funds reserved for other requests. Wait for them to finish, then try again.",
  "The city's own monthly AI budget is used up. Try again next month (UTC) or ask a coordinator for more funds.",
  "The city-wide monthly AI budget is paused. Contact a coordinator to restore access.",
  "The city-wide monthly AI budget has funds set aside for unconfirmed usage. Try again later.",
  "The city-wide monthly AI budget has funds reserved for other requests. Wait for them to finish, then try again.",
  "The city-wide monthly AI budget is used up. Try again next month (UTC) or ask a coordinator for more funds.",
  "The estimate exceeds your remaining monthly AI budget. Ask for a smaller part or contact a coordinator.",
  "The estimate exceeds the city's remaining AI budget. Ask for a smaller part or contact a coordinator.",
  "The estimate exceeds the remaining city-wide AI budget. Ask for a smaller part or contact a coordinator.",
]);

export function agentLimitMessage(err: unknown): string | undefined {
  if (!isPlainRecord(err) || err.service !== "agent" || err.word !== "full" || typeof err.detail !== "string") return;
  const match = /^agent\/([\w-]+) answered 429: (.+)$/.exec(err.detail);
  if (match?.[1] === err.call && match?.[2] && limitMessages.has(match[2])) return match[2];
}

export function agentQueueFullMessage(err: unknown): string | undefined {
  if (!isPlainRecord(err) || err.service !== "agent" || err.word !== "busy" || typeof err.call !== "string") return;
  const message = "The assistant queue is full. Please try again later.";
  if (err.detail === `agent/${err.call} answered 503: ${message}`) return message;
}

export function errorMessage(err: unknown): string {
  const refusal = agentLimitMessage(err) ?? agentQueueFullMessage(err);
  if (refusal) return refusal;
  if (isPlainRecord(err) && err.service === "agent" && err.word === "busy" && typeof err.detail === "string") {
    const reason = err.detail.replace(/^agent\/\w+ answered 503: /, "");
    if (cloudSetupIssue(reason)) return reason;
  }
  return err instanceof Error ? err.message : String(err);
}

function selectReadCommandForContext(commands: AppCommandSummary["commands"]): string | undefined {
  for (const preferred of ["list", "today", "status", "show"]) {
    const desc = commands[preferred];
    if (desc && desc.effect === "read" && (!desc.args.req || desc.args.req.length === 0)) {
      return preferred;
    }
  }
  for (const [cmdName, desc] of Object.entries(commands)) {
    if (desc.effect === "read" && (!desc.args.req || desc.args.req.length === 0)) {
      return cmdName;
    }
  }
  return undefined;
}

export async function fetchMissingDeliverablePluginSummaries(
  bus: DemosCtx["commandBus"],
  existingPlugins: readonly AppCommandSummary[],
  deliverables: readonly DemosDeliverable[],
): Promise<readonly AppCommandSummary[]> {
  if (!bus || deliverables.length === 0) return [];
  const have = new Set(existingPlugins.map((p) => p.app));
  const missing = new Set<string>();
  for (const deliv of deliverables) {
    if (deliv.kind !== "plugin_actions") continue;
    const preview = previewDeliverable(deliv);
    if (preview.kind !== "plugin_actions") continue;
    for (const act of preview.actions) {
      if (!have.has(act.app) && !SYSTEM_PLUGIN_APPS.has(act.app)) missing.add(act.app);
    }
  }
  if (missing.size === 0) return [];
  const fetched: AppCommandSummary[] = [];
  for (const appName of missing) {
    const desc = await bus.describeApp(appName).catch(() => undefined);
    if (desc) fetched.push(desc);
  }
  return fetched;
}

export async function collectGrantedPluginSchemasFromBus(
  bus: DemosCtx["commandBus"],
  grantedPlugins: readonly string[],
  includeLocalContext: boolean,
): Promise<{
  readonly pluginSchemas?: string;
  readonly contextAttachments: readonly DemosAttachment[];
  readonly updatedSummaries: readonly AppCommandSummary[];
}> {
  if (!bus || grantedPlugins.length === 0) {
    return { contextAttachments: [], updatedSummaries: [] };
  }

  const schemaMap: Record<string, unknown> = {};
  const contextAttachments: DemosAttachment[] = [];
  const updatedSummaries: AppCommandSummary[] = [];

  for (const pluginName of grantedPlugins) {
    if (SYSTEM_PLUGIN_APPS.has(pluginName)) continue;
    const desc = await bus.describeApp(pluginName).catch(() => undefined);
    if (!desc) continue;
    updatedSummaries.push(desc);
    schemaMap[pluginName] = desc.commands;
    if (includeLocalContext) {
      const readCmd = selectReadCommandForContext(desc.commands);
      if (readCmd) {
        const readDesc = desc.commands[readCmd];
        const readArgs = readDesc?.args.fields?.limit !== undefined ? { limit: 10 } : {};
        const outcome = await bus.invoke(pluginName, readCmd, readArgs).catch(() => undefined);
        if (outcome?.ok) {
          contextAttachments.push({
            name: `local-${pluginName}-${readCmd}.json`,
            mime: "application/json",
            text: JSON.stringify(outcome.data ?? {}, null, 2).slice(0, 80_000),
          });
        }
      }
    }
  }

  const pluginSchemas = Object.keys(schemaMap).length > 0 ? JSON.stringify(schemaMap) : undefined;
  return {
    ...(pluginSchemas !== undefined ? { pluginSchemas } : {}),
    contextAttachments,
    updatedSummaries,
  };
}

export async function executeGrantedPluginAction(params: {
  readonly ctx: DemosCtx;
  readonly snapshot: () => DemosSnapshot;
  readonly input: RunPluginActionInput;
  readonly resolveTargetTask: (jobId?: string) => DemosTaskDetail | undefined;
  readonly onLocalReceipt: (receipt: DemosReceipt) => void;
}): Promise<ActionOutcome<RunPluginActionResult>> {
  const { ctx, input, resolveTargetTask, onLocalReceipt } = params;
  const snap = params.snapshot();
  if (!snap.canManageCity || !snap.city) {
    return coordinatorForbiddenOutcome();
  }
  const targetApp = input.app.trim();
  if (targetApp === "demos") {
    return {
      ok: false,
      error: {
        code: "forbidden",
        field: "app",
        retryable: false,
        messageKey: "Assistant cannot invoke its own commands via runAction.",
      },
    };
  }

  const explicitJobId = input.job?.trim();
  const task = resolveTargetTask(explicitJobId);
  if (explicitJobId !== undefined && explicitJobId !== "" && !task) {
    return {
      ok: false,
      error: {
        code: "not_found",
        field: "job",
        retryable: false,
        messageKey: "No task matches that job identifier.",
      },
    };
  }

  const botId = task?.bot ?? snap.activeBot.id;
  const targetBot = snap.bots.find((b) => b.id === botId) ?? DEFAULT_CITY_BOTS.find((b) => b.id === botId) ?? snap.activeBot;

  const effectivePlugins = resolveBotConnectedPlugins(targetBot, snap.plugins, snap.disabledPlugins);
  if (!effectivePlugins.includes(targetApp)) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        field: "app",
        retryable: false,
        messageKey: `Plugin "${targetApp}" is not connected in Assistant.`,
        nextStep: "Enable this plugin in Connect Apps before running its commands.",
      },
    };
  }

  const bus = ctx.commandBus;
  if (!bus) {
    return {
      ok: false,
      error: {
        code: "unavailable",
        retryable: false,
        messageKey: "Device command bus is unavailable.",
        nextStep: "Open Assistant inside a running Pol device profile.",
      },
    };
  }

  let parsedArgs: Record<string, unknown> = {};
  if (input.argsJson !== undefined && input.argsJson.trim() !== "") {
    try {
      const raw: unknown = JSON.parse(input.argsJson);
      if (!isPlainRecord(raw)) {
        return {
          ok: false,
          error: {
            code: "invalid",
            field: "argsJson",
            retryable: false,
            messageKey: "Action arguments must be a valid JSON object.",
          },
        };
      }
      parsedArgs = raw;
    } catch {
      return {
        ok: false,
        error: {
          code: "invalid",
          field: "argsJson",
          retryable: false,
          messageKey: "Action arguments must be a valid JSON object.",
        },
      };
    }
  }

  const dryRun = input.dryRun === true;
  const proposal = input.deliverableId ? task?.deliverables.find((item) => item.id === input.deliverableId) : undefined;
  const preview = proposal ? previewDeliverable(proposal) : undefined;
  const action =
    preview?.kind === "plugin_actions"
      ? preview.actions.find((entry) => (input.actionId ? entry.id === input.actionId : preview.actions.length === 1))
      : undefined;
  if (
    (input.actionId && !input.deliverableId) ||
    (input.deliverableId && (!action || action.app !== targetApp || action.command !== input.command))
  )
    return writeConflict();
  const invoke = async (idempotencyKey?: string): Promise<ActionOutcome<RunPluginActionResult>> => {
    const live = ctx.city.source.getSnapshot();
    if (live.me !== snap.me || live.did !== snap.city || !live.holders.coordinator.includes(snap.me)) return coordinatorForbiddenOutcome();
    if (proposal) {
      const latest = resolveTargetTask(task?.job);
      const current = params.snapshot();
      const bot = current.bots.find((entry) => entry.id === targetBot.id);
      if (!bot || !resolveBotConnectedPlugins(bot, current.plugins, current.disabledPlugins).includes(targetApp))
        return coordinatorForbiddenOutcome();
      if (latest?.state !== "done" || latest.deliverables.find((item) => item.id === proposal.id)?.body !== proposal.body)
        return writeConflict();
    }
    const outcome = await bus.invoke(targetApp, input.command, parsedArgs, {
      ...(idempotencyKey ? { idempotencyKey } : {}),
      confirmed: true,
      ...(dryRun ? { dryRun: true } : {}),
    });
    if (!outcome.ok) {
      if (idempotencyKey && ["offline", "unavailable", "external_failed"].includes(outcome.error.code)) return reviewWrite();
      return outcome;
    }

    const deliverableId = input.deliverableId?.trim() || input.actionId?.trim() || `${targetApp}.${input.command}`;

    let receiptKey: string | undefined;
    if (!dryRun) {
      receiptKey = await recordPluginActionReceipt({
        data: ctx.data,
        city: ctx.city.source.getSnapshot(),
        now: ctx.clock.now(),
        job: task?.job ?? "direct",
        bot: targetBot.id,
        role: task?.role ?? targetBot.role,
        scope: "city",
        deliverableId,
        title: `${targetApp}.${input.command}`,
        targetKeys: [`${targetApp}.${input.command}`, ...(action ? [action.id] : [])],
        onLocalReceipt,
      });
    }

    return {
      ok: true,
      data: {
        executed: !dryRun,
        app: targetApp,
        command: input.command,
        ...(input.deliverableId ? { deliverableId: input.deliverableId } : {}),
        ...(input.actionId ? { actionId: input.actionId } : {}),
        resultJson: JSON.stringify(outcome.data ?? {}),
        ...(receiptKey ? { receiptKey } : {}),
        ...(dryRun ? { dryRun: true } : {}),
      },
    };
  };
  if (dryRun || !task || !proposal || !action) return invoke();
  return runDeviceWrite<RunPluginActionResult>({
    data: ctx.data,
    now: ctx.clock.now(),
    identity: { city: snap.city, me: snap.me, job: task.job, deliverable: proposal.id, action: action.id },
    content: { app: targetApp, command: input.command, parsedArgs, proposal: proposal.body },
    keys: (value) => (value.receiptKey ? [value.receiptKey] : []),
    replay: ([receiptKey]) =>
      receiptKey
        ? {
            ok: true,
            data: {
              executed: true,
              app: targetApp,
              command: input.command,
              deliverableId: proposal.id,
              actionId: action.id,
              receiptKey,
              resultJson: JSON.stringify({ receiptKey }),
            },
          }
        : reviewWrite(),
    run: ({ key, recovering }) => (recovering ? Promise.resolve(reviewWrite()) : invoke(key)),
  });
}
