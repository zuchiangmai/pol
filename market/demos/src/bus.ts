import type { ActionErrorCode, ActionOutcome, AppCommandSummary, AppContext, PAGE_SERVICES } from "@pol/app-kit";
import { classifyServiceFailure, hashCommandInput, readInteraction, requiresSecretInput, ServiceClientError } from "@pol/app-kit";
import { recordPluginActionReceipt } from "./adopt.ts";
import type { RunPluginActionInput, RunPluginActionResult } from "./commands.ts";
import {
  cloudSetupIssue,
  type DemosAttachment,
  type DemosDeliverable,
  type DemosReceipt,
  type DemosSnapshot,
  type DemosTaskDetail,
  eventReceiptCode,
  hasPrivateValue,
  isMissingAiKeyText,
  isPlainRecord,
  pluginOutcome,
  previewDeliverable,
  resolveBotConnectedPlugins,
  resolveReceiptRoute,
  SYSTEM_PLUGIN_APPS,
} from "./model.ts";
import { type DemosOutboxMeta, reviewWrite, submitDeviceWrite, writeConflict } from "./outbox-sync.ts";

export type DemosCtx = AppContext<
  (typeof PAGE_SERVICES)[number] | "data" | "random" | "files",
  "svc.demos" | "svc.workflow" | "domain.services" | "commandBus" | "domain.events" | "domain.post"
>;

export function isPreWireOfflineError(err: unknown): boolean {
  if (err instanceof ServiceClientError && err.kind === "preflight_offline") return true;
  if (classifyServiceFailure(err).kind === "preflight_offline") return true;
  return (
    isPlainRecord(err) &&
    err.word === "offline" &&
    typeof err.detail === "string" &&
    err.detail.endsWith(": the host cannot be reached now")
  );
}

function isAnsweredHttpRefusal(err: unknown): boolean {
  if (!isPlainRecord(err) || typeof err.detail !== "string") return false;
  return /^(?:demos|agent|workflow)\/[\w-]+ answered \d{3}: /.test(err.detail);
}

export function isDefiniteHostRefusal(err: unknown): boolean {
  if (isPreWireOfflineError(err) || isAnsweredHttpRefusal(err)) return true;
  if (
    agentLimitMessage(err) !== undefined ||
    agentQueueFullMessage(err) !== undefined ||
    agentImMessage(err) !== undefined ||
    agentAttachmentMessage(err) !== undefined
  ) {
    return true;
  }
  const msg = errorMessage(err);
  if (cloudSetupIssue(msg) !== undefined || isMissingAiKeyText(msg)) return true;
  return classifyServiceFailure(err, { dispatched: true }).definiteRejection;
}

export function isLostReceiptError(err: unknown): boolean {
  if (isPreWireOfflineError(err) || isDefiniteHostRefusal(err)) return false;
  if (err instanceof TypeError) return true;
  if (!isPlainRecord(err)) return false;
  return (
    err.word === "timeout" ||
    err.word === "offline" ||
    err.word === "broken" ||
    err.kind === "transport_uncertain" ||
    err.status === 408 ||
    err.status === 425 ||
    err.status === 502 ||
    err.status === 504
  );
}

export function serviceActionOutcome(
  err: unknown,
  options?: {
    readonly dispatched?: boolean;
    readonly uncertain?: boolean;
    readonly messageOverride?: string;
  },
): Extract<ActionOutcome<never>, { readonly ok: false }> {
  if (isPreWireOfflineError(err)) {
    const msg = options?.messageOverride ?? errorMessage(err);
    return {
      ok: false,
      error: {
        code: "offline",
        retryable: true,
        messageKey: msg,
      },
    };
  }
  const limitMsg = agentLimitMessage(err);
  if (limitMsg) {
    return {
      ok: false,
      error: {
        code: "unavailable",
        retryable: false,
        messageKey: options?.messageOverride ?? limitMsg,
      },
    };
  }
  const queueMsg = agentQueueFullMessage(err);
  if (queueMsg) {
    return {
      ok: false,
      error: {
        code: "unavailable",
        retryable: true,
        messageKey: options?.messageOverride ?? queueMsg,
      },
    };
  }
  const msg = options?.messageOverride ?? errorMessage(err);
  if (cloudSetupIssue(msg) !== undefined || isMissingAiKeyText(msg)) {
    return {
      ok: false,
      error: {
        code: "external_failed",
        retryable: false,
        messageKey: msg,
      },
    };
  }
  if (isAnsweredHttpRefusal(err) && isPlainRecord(err) && (err.word === "busy" || err.word === "full")) {
    return {
      ok: false,
      error: {
        code: "unavailable",
        retryable: err.word === "busy",
        messageKey: msg,
      },
    };
  }
  const classified = classifyServiceFailure(err, {
    ...(options?.dispatched !== undefined ? { dispatched: options.dispatched } : {}),
  });
  if (options?.uncertain === true && classified.uncertainDelivery) {
    return {
      ok: false,
      error: {
        code: "outcome_unknown",
        retryable: true,
        messageKey: msg,
      },
    };
  }
  let code: ActionErrorCode;
  switch (classified.kind) {
    case "preflight_offline":
      code = "offline";
      break;
    case "auth_expired":
    case "forbidden":
      code = "forbidden";
      break;
    case "conflict":
      code = "conflict";
      break;
    case "not_found_service":
    case "not_found_object":
      code = "not_found";
      break;
    case "invalid":
      code = "invalid";
      break;
    case "rate_limited":
    case "unavailable":
    case "cancelled":
      code = "unavailable";
      break;
    case "transport_uncertain":
      code = options?.uncertain === false ? "external_failed" : "outcome_unknown";
      break;
  }
  return {
    ok: false,
    error: {
      code,
      retryable: classified.retryable,
      messageKey: msg,
    },
  };
}

export function signInRequiredOutcome(): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "forbidden",
      retryable: false,
      messageKey: "Sign in to use Assistant.",
    },
  };
}

export function coordinatorForbiddenOutcome(messageKey = "Only coordinators can use Assistant."): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "forbidden",
      retryable: false,
      messageKey,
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
  if (!isPlainRecord(err) || (err.service !== "demos" && err.service !== "agent") || err.word !== "full" || typeof err.detail !== "string")
    return;
  const match = /^(?:demos|agent)\/([\w-]+) answered 429: (.+)$/.exec(err.detail);
  if (match?.[1] === err.call && match?.[2] && limitMessages.has(match[2])) return match[2];
}

function agentQueueFullMessage(err: unknown): string | undefined {
  if (!isPlainRecord(err) || (err.service !== "demos" && err.service !== "agent") || err.word !== "busy" || typeof err.call !== "string")
    return;
  const message = "The assistant queue is full. Please try again later.";
  if (err.detail === `demos/${err.call} answered 503: ${message}` || err.detail === `agent/${err.call} answered 503: ${message}`)
    return message;
}

const imMessages = new Set([
  "This Telegram bot is already connected.",
  "Choose the city channel first.",
  "Messaging credentials are unavailable.",
  "Enter a valid Telegram bot username.",
  "Choose another Telegram bot username.",
  "Use a bot name of up to 64 characters.",
  "Disconnect the current Telegram bot first.",
  "Review the current connection first.",
  "Telegram requires a public HTTPS city URL.",
  "Enter a valid Telegram bot token.",
  "The Telegram bot must have a username.",
  "Telegram Managed Bots are not configured on this city.",
  "Connect a Telegram bot before refreshing the claim link.",
  "Messaging channel not found.",
  "Could not update messaging channel.",
  "Unsupported messaging platform.",
  "Mode must be token, managed, or reclaim.",
  'City messaging channels must use bot "city".',
]);

function agentImMessage(err: unknown): string | undefined {
  if (
    !isPlainRecord(err) ||
    (err.service !== "demos" && err.service !== "agent") ||
    typeof err.call !== "string" ||
    typeof err.detail !== "string"
  )
    return;
  if (!err.call.startsWith("im-")) return;
  const match = /^(?:demos|agent)\/([\w-]+) answered \d{3}: (.+)$/.exec(err.detail);
  if (match?.[1] === err.call && match[2] && imMessages.has(match[2])) return match[2];
}

const attachmentMessages = new Set([
  "Attachment is empty.",
  "Attachment exceeds the 10 MB limit.",
  "Attachment exceeds the 512 MB limit.",
  "Upload chunk exceeds the 10 MB limit.",
  "Attachment expired. Attach the file again.",
  "This host does not hold the attachment.",
  "Invalid attachment upload.",
]);

function agentAttachmentMessage(err: unknown): string | undefined {
  if (!isPlainRecord(err)) return undefined;
  if (typeof err.detail === "string") {
    const trimmed = err.detail.trim();
    if (attachmentMessages.has(trimmed)) return trimmed;
    const match = /^(?:demos|agent)\/([\w-]+) answered \d{3}: (.+)$/.exec(trimmed);
    if ((!err.call || match?.[1] === err.call) && match?.[2] && attachmentMessages.has(match[2])) return match[2];
  }
  if (typeof err.message === "string" && attachmentMessages.has(err.message.trim())) {
    return err.message.trim();
  }
  return undefined;
}

export function errorMessage(err: unknown): string {
  const refusal = agentLimitMessage(err) ?? agentQueueFullMessage(err) ?? agentImMessage(err) ?? agentAttachmentMessage(err);
  if (refusal) return refusal;
  if (isPlainRecord(err) && (err.service === "demos" || err.service === "agent") && err.word === "busy" && typeof err.detail === "string") {
    const reason = err.detail.replace(/^(?:demos|agent)\/[\w-]+ answered 503: /, "");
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

const MAX_SCHEMA_CACHE_ITEMS = 16;

interface CachedPluginSchemas {
  readonly pluginSchemas?: string;
  readonly updatedSummaries: readonly AppCommandSummary[];
}

const schemaCacheByBus = new WeakMap<NonNullable<DemosCtx["commandBus"]>, Map<string, CachedPluginSchemas>>();

export function invalidatePluginSchemaCache(bus: DemosCtx["commandBus"], cityDid?: string): void {
  if (!bus) return;
  const entries = schemaCacheByBus.get(bus);
  if (!entries) return;
  if (cityDid === undefined) {
    entries.clear();
    return;
  }
  const prefix = `${cityDid}\u0000`;
  for (const key of [...entries.keys()]) {
    if (key.startsWith(prefix)) entries.delete(key);
  }
}

export async function collectGrantedPluginSchemasFromBus(
  bus: DemosCtx["commandBus"],
  grantedPlugins: readonly string[],
  includeLocalContext: boolean,
  cityDid = "",
): Promise<{
  readonly pluginSchemas?: string;
  readonly contextAttachments: readonly DemosAttachment[];
  readonly updatedSummaries: readonly AppCommandSummary[];
}> {
  if (!bus || grantedPlugins.length === 0) {
    return { contextAttachments: [], updatedSummaries: [] };
  }

  const eligiblePlugins = [
    ...new Set(grantedPlugins.map((name) => name.trim()).filter((name) => name !== "" && !SYSTEM_PLUGIN_APPS.has(name))),
  ];
  if (eligiblePlugins.length === 0) {
    return { contextAttachments: [], updatedSummaries: [] };
  }

  const sortedAppsKey = [...eligiblePlugins].sort().join(",");
  const cacheKey = `${cityDid}\u0000${sortedAppsKey}`;
  if (!includeLocalContext) {
    const cached = schemaCacheByBus.get(bus)?.get(cacheKey);
    if (cached) {
      return {
        ...(cached.pluginSchemas !== undefined ? { pluginSchemas: cached.pluginSchemas } : {}),
        contextAttachments: [],
        updatedSummaries: cached.updatedSummaries,
      };
    }
  }

  const schemaMap: Record<string, unknown> = {};
  const contextAttachments: DemosAttachment[] = [];
  const updatedSummaries: AppCommandSummary[] = [];

  const described = await Promise.all(
    eligiblePlugins.map(async (pluginName) => [pluginName, await bus.describeApp(pluginName).catch(() => undefined)] as const),
  );

  for (const [pluginName, desc] of described) {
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
  let busCache = schemaCacheByBus.get(bus);
  if (!busCache) {
    busCache = new Map<string, CachedPluginSchemas>();
    schemaCacheByBus.set(bus, busCache);
  }
  if (busCache.size >= MAX_SCHEMA_CACHE_ITEMS && !busCache.has(cacheKey)) {
    const oldest = busCache.keys().next().value;
    if (oldest !== undefined) busCache.delete(oldest);
  }
  busCache.set(cacheKey, {
    ...(pluginSchemas !== undefined ? { pluginSchemas } : {}),
    updatedSummaries,
  });

  return {
    ...(pluginSchemas !== undefined ? { pluginSchemas } : {}),
    contextAttachments,
    updatedSummaries,
  };
}

export function isSecretPluginAction(app: string, command: string): boolean {
  return requiresSecretInput(app, command) || app === "box-env";
}

const SECRET_VALUE_KEYS = new Set(["key", "value", "values", "secret", "token", "apiKey", "password", "passphrase", "credential"]);

export function hasPrefilledSecretValue(args: Readonly<Record<string, unknown>>): boolean {
  return Object.entries(args).some(([k, v]) => {
    if (!SECRET_VALUE_KEYS.has(k)) return false;
    if (typeof v === "string") return v.trim() !== "";
    if (isPlainRecord(v)) return Object.values(v).some((entry) => typeof entry === "string" && entry.trim() !== "");
    return v !== undefined && v !== null;
  });
}

function redactSecretArgs(args: Readonly<Record<string, unknown>>): Readonly<Record<string, unknown>> {
  return Object.fromEntries(Object.entries(args).filter(([k]) => !SECRET_VALUE_KEYS.has(k) && !hasPrivateValue({ [k]: args[k] })));
}

export async function executeGrantedPluginAction(params: {
  readonly ctx: DemosCtx;
  readonly snapshot: () => DemosSnapshot;
  readonly input: RunPluginActionInput;
  readonly file?: Parameters<import("./interaction-loop.ts").CardBridge["upload"]>[1];
  readonly resolveTargetTask: (jobId?: string) => DemosTaskDetail | undefined;
  readonly onLocalReceipt: (receipt: DemosReceipt) => void;
  readonly outbox?: import("@pol/app-kit").ReliableOutbox<DemosOutboxMeta> | undefined;
}): Promise<ActionOutcome<RunPluginActionResult>> {
  const { ctx, input, resolveTargetTask, onLocalReceipt } = params;
  const snap = params.snapshot();
  if (!snap.me || !snap.city) {
    return signInRequiredOutcome();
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
  if (!(snap.canManageCity || snap.canUseAssistant === true) || (task && (task.scope !== "self" || task.owner !== snap.me))) {
    return coordinatorForbiddenOutcome();
  }

  const botId = task?.bot ?? snap.activeBot.id;
  const targetBot = snap.bots.find((b) => b.id === botId && b.scope === "self");
  if (!targetBot) return coordinatorForbiddenOutcome();

  const isBoxEnv = targetApp === "box-env";
  const isSecret = isSecretPluginAction(targetApp, input.command);
  const effectivePlugins = resolveBotConnectedPlugins(targetBot, snap.plugins, snap.disabledPlugins);
  if (!isBoxEnv && !effectivePlugins.includes(targetApp)) {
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
  if (!bus && !isBoxEnv) {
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
  if (preview?.kind === "plugin_actions" && new Set(preview.actions.map((entry) => entry.id)).size !== preview.actions.length)
    return writeConflict();
  const action =
    preview?.kind === "plugin_actions"
      ? preview.actions.find((entry) => (input.actionId ? entry.id === input.actionId : preview.actions.length === 1))
      : undefined;
  if (
    (input.actionId && !input.deliverableId) ||
    (input.deliverableId && (!action || action.app !== targetApp || action.command !== input.command))
  )
    return writeConflict();
  if (input.deliverableId) {
    if (action && (hasPrivateValue(action.args) || hasPrivateValue(action.choices) || (isSecret && hasPrefilledSecretValue(action.args)))) {
      return writeConflict();
    }
    if (!isSecret && hasPrivateValue(parsedArgs)) return writeConflict();
  }
  if (params.file) {
    if (!bus || !action || !proposal || dryRun || !explicitJobId) return writeConflict();
    const desc = await bus.describeApp(targetApp);
    const declared = readInteraction(desc?.commands[input.command]?.args);
    const field = declared && Object.entries(declared.fields).find(([, hint]) => hint.control === "file");
    if (!field || !field[1].typeField || !field[1].maxBytes || declared?.action !== "upload") return writeConflict();
    const { bytes, type, name } = params.file;
    if (!(bytes instanceof Uint8Array) || !bytes.length || bytes.length > field[1].maxBytes || !/^image\/(png|gif|jpeg|webp)$/.test(type))
      return writeConflict();
    parsedArgs[field[0]] = new Uint8Array(bytes);
    parsedArgs[field[1].typeField] = type;
    if (field[1].nameField) parsedArgs[field[1].nameField] = name;
  }
  const invoke = async (idempotencyKey?: string): Promise<ActionOutcome<RunPluginActionResult>> => {
    const live = ctx.city.source.getSnapshot();
    if (live.me !== snap.me || live.did !== snap.city) return signInRequiredOutcome();
    if (!live.holders.coordinator.includes(snap.me) && snap.canUseAssistant !== true) return coordinatorForbiddenOutcome();
    {
      const current = params.snapshot();
      const bot = current.bots.find((entry) => entry.id === targetBot.id);
      if (!bot || (!isBoxEnv && !resolveBotConnectedPlugins(bot, current.plugins, current.disabledPlugins).includes(targetApp)))
        return {
          ok: false,
          error: {
            code: "forbidden",
            field: "app",
            retryable: false,
            messageKey: `Plugin "${targetApp}" is not connected in Assistant.`,
          },
        };
    }
    if (proposal) {
      const latest = resolveTargetTask(task?.job);
      if (latest?.state !== "done" || latest.deliverables.find((item) => item.id === proposal.id)?.body !== proposal.body)
        return writeConflict();
    }
    let outcome: ActionOutcome<unknown>;
    const hasBoxEnvApp = isBoxEnv && bus ? (await bus.describeApp("box-env").catch(() => undefined)) !== undefined : false;
    if (isBoxEnv && !hasBoxEnvApp) {
      const envName =
        typeof parsedArgs.name === "string" ? parsedArgs.name.trim() : typeof parsedArgs.env === "string" ? parsedArgs.env.trim() : "";
      const secretVal =
        typeof parsedArgs.value === "string"
          ? parsedArgs.value
          : typeof parsedArgs.secret === "string"
            ? parsedArgs.secret
            : typeof parsedArgs.key === "string"
              ? parsedArgs.key
              : "";
      if (!/^[a-zA-Z_][a-zA-Z0-9_]{0,127}$/.test(envName) || !secretVal.trim()) {
        return {
          ok: false,
          error: {
            code: "invalid",
            field: "name",
            retryable: false,
            messageKey: "Pass a valid plugin name, command name, and JSON arguments object.",
          },
        };
      }
      if (!dryRun) {
        const storageKey = `box-env.${hashCommandInput({ city: snap.city, me: snap.me, bot: targetBot.id, name: envName })}`;
        await ctx.data.write("demos/connectors", storageKey, {
          kind: "box-env",
          bot: targetBot.id,
          name: envName,
          value: secretVal,
          updatedAt: ctx.clock.now(),
        });
      }
      outcome = { ok: true, data: { name: envName, saved: true } };
    } else if (bus) {
      outcome = await bus.invoke(targetApp, input.command, parsedArgs, {
        ...(idempotencyKey ? { idempotencyKey } : {}),
        confirmed: true,
        ...(dryRun ? { dryRun: true } : {}),
      });
    } else {
      return {
        ok: false,
        error: { code: "unavailable", retryable: false, messageKey: "Device command bus is unavailable." },
      };
    }
    if (!outcome.ok) {
      if (idempotencyKey && ["offline", "unavailable", "external_failed"].includes(outcome.error.code)) return reviewWrite();
      return outcome;
    }

    const deliverableId = input.deliverableId?.trim() || input.actionId?.trim() || `${targetApp}.${input.command}`;

    let receiptKey: string | undefined;
    if (!dryRun) {
      const eventCode =
        action && targetApp === "events" && input.command === "create" && isPlainRecord(outcome.data)
          ? eventReceiptCode(outcome.data.code)
          : undefined;
      let receiptRoute: string | undefined;
      if (action && !eventCode) {
        const desc = bus ? await bus.describeApp(targetApp).catch(() => undefined) : undefined;
        const decl = readInteraction(desc?.commands[input.command]?.args);
        receiptRoute = resolveReceiptRoute(decl?.receiptRoute, outcome.data, parsedArgs);
      }
      const thirdKey = eventCode ?? receiptRoute;
      receiptKey = await recordPluginActionReceipt({
        outcome: pluginOutcome(targetApp, input.command, outcome.data),
        data: ctx.data,
        city: live,
        now: ctx.clock.now(),
        job: task?.job ?? "direct",
        bot: targetBot.id,
        role: task?.role ?? targetBot.role,
        scope: task?.scope ?? snap.scope,
        deliverableId,
        title: `${targetApp}.${input.command}`,
        targetKeys: [`${targetApp}.${input.command}`, ...(action ? [action.id] : []), ...(thirdKey ? [thirdKey] : [])],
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
        resultJson: isSecret ? JSON.stringify({ saved: true }) : JSON.stringify(outcome.data ?? {}),
        ...(receiptKey ? { receiptKey } : {}),
        ...(dryRun ? { dryRun: true } : {}),
      },
    };
  };
  if (dryRun || !task || !proposal || !action) return invoke();
  return submitDeviceWrite<RunPluginActionResult>({
    data: ctx.data,
    outbox: params.outbox,
    cityDid: snap.city,
    me: snap.me,
    now: ctx.clock.now(),
    identity: { city: snap.city, me: snap.me, job: task.job, deliverable: proposal.id, action: action.id },
    content: {
      app: targetApp,
      command: input.command,
      parsedArgs: isSecret ? redactSecretArgs(parsedArgs) : parsedArgs,
      proposal: proposal.body,
    },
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
