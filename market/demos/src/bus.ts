import type { ActionOutcome, AppCommandSummary, AppContext, PAGE_SERVICES } from "@pol/app-kit";
import { recordPluginActionReceipt } from "./adopt.ts";
import type { RunPluginActionInput, RunPluginActionResult } from "./commands.ts";
import {
  DEFAULT_CITY_BOTS,
  DEFAULT_PERSONAL_BOTS,
  type DemosAttachment,
  type DemosDeliverable,
  type DemosReceipt,
  type DemosSnapshot,
  type DemosTaskDetail,
  isPlainRecord,
  previewDeliverable,
  SYSTEM_PLUGIN_APPS,
} from "./model.ts";

export type DemosCtx = AppContext<(typeof PAGE_SERVICES)[number] | "data" | "random", "svc.agent" | "svc.ai" | "commandBus">;

export function personalAiOptedIn(ctx: DemosCtx): boolean {
  try {
    const probe = ctx as DemosCtx & {
      services?: { list?: () => readonly { name: string; chosen?: string; active?: string }[] };
      get?: (
        name: string,
        required?: boolean,
      ) => { list?: () => readonly { name: string; chosen?: string; active?: string }[] } | undefined;
    };
    const table = probe.services ?? (typeof probe.get === "function" ? probe.get("services", false) : undefined);
    const row = table?.list?.().find((item) => item.name === "ai");
    return row?.chosen === "personal-ai" && row.active === "personal-ai";
  } catch {
    return false;
  }
}

export function isAgentStateUnconfigured(res: unknown): boolean {
  if (!isPlainRecord(res)) return false;
  if (res.configured === false) return true;
  return res.key === "missing" || res.key === "invalid" || res.key === "empty";
}

export function errorMessage(err: unknown): string {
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

export async function probePersonalAiViaBus(
  ctx: DemosCtx,
  fallback: boolean,
): Promise<{ readonly probed: boolean; readonly opted: boolean }> {
  if (personalAiOptedIn(ctx)) return { probed: false, opted: true };
  const bus = ctx.commandBus;
  if (!bus) return { probed: false, opted: fallback };
  try {
    const res = await bus.invoke("services", "list", { service: "ai" });
    if (!res.ok || !isPlainRecord(res.data)) return { probed: true, opted: false };
    const rows = res.data.rows;
    if (!Array.isArray(rows)) return { probed: true, opted: false };
    const opted = rows.some(
      (item) => isPlainRecord(item) && item.name === "ai" && item.chosen === "personal-ai" && item.active === "personal-ai",
    );
    return { probed: true, opted };
  } catch {
    return { probed: false, opted: false };
  }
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
  readonly snap: DemosSnapshot;
  readonly input: RunPluginActionInput;
  readonly resolveTargetTask: (jobId?: string) => DemosTaskDetail | undefined;
  readonly onLocalReceipt: (receipt: DemosReceipt) => void;
}): Promise<ActionOutcome<RunPluginActionResult>> {
  const { ctx, snap, input, resolveTargetTask, onLocalReceipt } = params;
  const targetApp = input.app.trim();
  if (targetApp === "demos") {
    return {
      ok: false,
      error: {
        code: "forbidden",
        field: "app",
        retryable: false,
        messageKey: "Demos cannot invoke its own commands via runAction.",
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
  const targetBot =
    snap.bots.find((b) => b.id === botId) ??
    DEFAULT_PERSONAL_BOTS.find((b) => b.id === botId) ??
    DEFAULT_CITY_BOTS.find((b) => b.id === botId) ??
    snap.activeBot;

  if (!targetBot.plugins.includes(targetApp)) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        field: "app",
        retryable: false,
        messageKey: `Plugin "${targetApp}" is not granted to ${targetBot.name}.`,
        nextStep: "Grant this plugin in Agent Settings before running its commands.",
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
        nextStep: "Open Demos inside a running Pol device profile.",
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
  const outcome = await bus.invoke(targetApp, input.command, parsedArgs, {
    confirmed: true,
    ...(dryRun ? { dryRun: true } : {}),
  });
  if (!outcome.ok) return outcome;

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
      scope: task?.scope ?? targetBot.scope,
      deliverableId,
      title: `${targetApp}.${input.command}`,
      targetKeys: [`${targetApp}.${input.command}`],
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
}
