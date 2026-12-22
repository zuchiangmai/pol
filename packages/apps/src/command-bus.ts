import type { PolLoader } from "@pol/boot";
import { type AppFacing, appSurface, type PreparedWorkerPlugin, SandboxError } from "@pol/boot/sandbox";
import type { AppCommandBus, AppCommandInvokeOptions, AppCommandSummary } from "@pol/contract/app";
import { isCityBoard, SHORT_NAME } from "@pol/contract/market";
import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CommandDescriptor,
  type CommandEnv,
  type CommandMap,
  type CommandSpec,
  commandDescriptorOf,
  commandDescriptorsOf,
  commandToolsJsonSchema,
  type IdempotencyEntry,
  type IdempotencyStore,
  isCommandMap,
  type MapFieldDescription,
} from "@pol/contract/outcome";
import { Cid, sha256, toHex, utf8, type Value, valueProblem } from "@pol/zu";
import type { Context } from "cordis";
import type { AppsService } from "./index.ts";

interface ResolvedCommands {
  readonly key: string;
  readonly app: string;
  readonly title: string;
  readonly summary: string;
  readonly icon?: string;
  readonly color?: string;
  readonly commands: CommandMap;
}

const SHIPPED_DEVICE_APP_MARKS: Readonly<Record<string, { readonly icon: string; readonly color: string }>> = {
  hall: { icon: "i-gear", color: "blue" },
  identity: { icon: "p-seal", color: "ink" },
  log: { icon: "p-stele", color: "ink" },
  notes: { icon: "p-stele", color: "ink" },
  passport: { icon: "p-passport", color: "blue" },
  push: { icon: "p-stoa", color: "clay" },
  services: { icon: "i-gear", color: "blue" },
  upgrade: { icon: "p-seal", color: "ink" },
  vault: { icon: "p-pithos", color: "clay" },
  workshop: { icon: "p-stoa", color: "clay" },
};

const VALID_ERROR_CODES: ReadonlySet<ActionErrorCode> = new Set([
  "invalid",
  "forbidden",
  "not_found",
  "conflict",
  "offline",
  "unavailable",
  "external_failed",
  "outcome_unknown",
  "needs_approval",
]);

const DEFAULT_NEXT_STEPS: Readonly<Record<ActionErrorCode, string>> = {
  invalid: "Fix the input arguments and retry.",
  forbidden: "Review permissions or sign in with a resident account and retry.",
  not_found: "Check the plugin or command name and retry.",
  conflict: "Refresh state and retry.",
  offline: "Reconnect to the city host and retry.",
  unavailable: "Inspect the plugin in Workshop and retry.",
  external_failed: "Check the external service and retry.",
  outcome_unknown: "Check state before retrying.",
  needs_approval: "Confirm the action on this device and retry.",
};

interface ClockMirror {
  now(): number;
}

const ignore = (): undefined => undefined;

function getUntyped<T>(ctx: Context, name: string): T | undefined {
  const getter: unknown = Reflect.get(ctx, "get");
  if (typeof getter !== "function") return undefined;
  return Reflect.apply(getter, ctx, [name, false]) as T | undefined;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Cid.isCid(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function modelCommandsOf(value: unknown): CommandMap | undefined {
  if (value === null || typeof value !== "object" || !("sources" in value) || !("commands" in value)) return undefined;
  const cmds = (value as { readonly commands?: unknown }).commands;
  return isCommandMap(cmds) ? cmds : undefined;
}

function toDrislCandidate(value: unknown): Value {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    value instanceof Uint8Array ||
    Cid.isCid(value)
  ) {
    return value;
  }
  if (Array.isArray(value)) return value.map((item) => toDrislCandidate(item));
  if (isPlainRecord(value)) {
    const out: Record<string, Value> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toDrislCandidate(v);
    }
    return out;
  }
  return null;
}

function extractFaultyField(problem: string): string | undefined {
  if (!problem.startsWith("input.")) return undefined;
  const rest = problem.slice("input.".length);
  const token = /^([^\s.[\]]+)/.exec(rest)?.[1];
  return token && token.length > 0 ? token : undefined;
}

function toMapField(raw: unknown): MapFieldDescription {
  if (isPlainRecord(raw) && raw.type === "map") {
    return JSON.parse(JSON.stringify(raw)) as MapFieldDescription;
  }
  return { type: "map" };
}

export function workerCommands(app: string, prepared: PreparedWorkerPlugin, retire: () => Promise<void>): CommandMap {
  const out: Record<string, CommandSpec> = {};
  for (const [name, desc] of Object.entries(prepared.commands())) {
    const retField = desc.ret !== undefined && isPlainRecord(desc.ret) && desc.ret.type === "map" ? toMapField(desc.ret) : undefined;
    out[name] = {
      doc: desc.doc,
      effect: desc.effect,
      args: toMapField(desc.args),
      ...(retField ? { ret: retField } : {}),
      ...(desc.errs && Object.keys(desc.errs).length > 0 ? { errs: { ...desc.errs } } : {}),
      ...(desc.confirm ? { confirm: true } : {}),
      run: async (args) => {
        try {
          return normalizeWorkerOutcome(await prepared.invokeCommand(name, args), app, name);
        } catch (err) {
          if (err instanceof SandboxError && /timed out|terminated/i.test(err.message)) await retire().catch(ignore);
          return normalizeExecutionError(err, app, name);
        }
      },
    };
  }
  return out;
}

function canonicalInputString(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? (Object.is(value, -0) ? "0" : JSON.stringify(value)) : "null";
  if (typeof value === "bigint") return `bigint:${JSON.stringify(value.toString())}`;
  if (value instanceof Uint8Array) return `bytes:${JSON.stringify(toHex(value))}`;
  if (Cid.isCid(value)) return `cid:${JSON.stringify(value.toString())}`;
  if (Array.isArray(value)) return `[${value.map((item) => canonicalInputString(item)).join(",")}]`;
  if (isPlainRecord(value)) {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalInputString(value[k])}`).join(",")}}`;
  }
  return "null";
}

function hashInput(input: Readonly<Record<string, unknown>>): string {
  return toHex(sha256(utf8(canonicalInputString(input))));
}

function createMemoryIdempotencyStore(): IdempotencyStore {
  const entries = new Map<string, IdempotencyEntry>();
  const keyOf = (app: string, command: string, key: string): string => `${app}\0${command}\0${key}`;
  return {
    get(app, command, key) {
      return entries.get(keyOf(app, command, key));
    },
    set(record) {
      const k = keyOf(record.app, record.command, record.key);
      if (entries.has(k)) return;
      entries.set(k, {
        requestHash: record.requestHash,
        outcome: record.outcome,
        createdAt: record.createdAt,
      });
    },
  };
}

function normalizeWorkerOutcome(raw: unknown, appLabel: string, cmdName: string): ActionOutcome<unknown> {
  if (isPlainRecord(raw) && typeof raw.ok === "boolean") {
    if (raw.ok) {
      return { ok: true, data: raw.data };
    }
    const rawErr = isPlainRecord(raw.error) ? raw.error : {};
    const rawCode =
      typeof rawErr.code === "string" && VALID_ERROR_CODES.has(rawErr.code as ActionErrorCode)
        ? (rawErr.code as ActionErrorCode)
        : "unavailable";
    const messageKey = typeof rawErr.messageKey === "string" && rawErr.messageKey !== "" ? rawErr.messageKey : "Something went wrong here.";
    const nextStep = typeof rawErr.nextStep === "string" && rawErr.nextStep !== "" ? rawErr.nextStep : DEFAULT_NEXT_STEPS[rawCode];
    const field = typeof rawErr.field === "string" && rawErr.field !== "" ? rawErr.field : undefined;
    return {
      ok: false,
      error: {
        code: rawCode,
        retryable: Boolean(rawErr.retryable),
        messageKey,
        nextStep,
        ...(field !== undefined ? { field } : {}),
      },
    };
  }
  if (raw === undefined) return { ok: true, data: { app: appLabel, command: cmdName } };
  return { ok: true, data: raw };
}

function normalizeExecutionError(err: unknown, appLabel: string, cmdName: string): ActionOutcome<never> {
  if (err instanceof SandboxError) {
    if (/timed out/i.test(err.message)) {
      return {
        ok: false,
        error: {
          code: "unavailable",
          retryable: false,
          messageKey: err.message,
          nextStep: `Inspect or disable "${appLabel}" in Workshop before retrying.`,
        },
      };
    }
    if (/not granted|may not/i.test(err.message)) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: err.message,
          nextStep: `Review granted permissions for "${appLabel}" in Workshop.`,
        },
      };
    }
    if (/arguments/i.test(err.message)) {
      return {
        ok: false,
        error: {
          code: "invalid",
          retryable: false,
          messageKey: err.message,
          nextStep: `Pass plain JSON/DRISL arguments matching "${appLabel}.${cmdName}".`,
        },
      };
    }
    return {
      ok: false,
      error: {
        code: "unavailable",
        retryable: false,
        messageKey: err.message,
        nextStep: `Inspect "${appLabel}" in Workshop and retry.`,
      },
    };
  }
  if (
    err instanceof Error &&
    (err.name === "KeyError" || err.name === "DataError" || /may not (?:sign|read|write|remove)/i.test(err.message))
  ) {
    return {
      ok: false,
      error: {
        code: "forbidden",
        retryable: false,
        messageKey: err.message,
        nextStep: `Review granted permissions for "${appLabel}" in Workshop.`,
      },
    };
  }
  const base: ActionError = actionErrorOf(err);
  return {
    ok: false,
    error: base.nextStep ? base : { ...base, nextStep: DEFAULT_NEXT_STEPS[base.code] },
  };
}

function inactiveApp(app: string): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "unavailable",
      retryable: false,
      messageKey: `App "${app}" changed before this command ran.`,
      nextStep: `Check describeApp("${app}") and try again.`,
    },
  };
}

export class DeviceCommandBus implements AppCommandBus, AppFacing {
  readonly [appSurface] = Object.freeze(["listApps", "describeApp", "invoke"] as const);

  private disposed = false;
  private readonly ctx: Context;
  private readonly apps: AppsService;
  private readonly idemStore = createMemoryIdempotencyStore();
  private readonly inFlightIdem = new Map<string, Promise<void>>();

  constructor(ctx: Context, apps: AppsService) {
    this.ctx = ctx;
    this.apps = apps;
  }

  dispose(): void {
    this.disposed = true;
  }

  private loader(): PolLoader | undefined {
    return getUntyped<PolLoader>(this.ctx, "loader");
  }

  private now(): number {
    return getUntyped<ClockMirror>(this.ctx, "clock")?.now() ?? Date.now();
  }

  private async resolveCommands(
    name: string,
    wake: boolean,
    installed = this.apps.resolveCommandApp(name),
  ): Promise<ResolvedCommands | undefined> {
    if (this.disposed || isCityBoard(name)) return;
    if (installed.kind === "ok") {
      const app = installed.app;
      if (!this.apps.modelOf(app.id)) await this.apps.activateTarget(app.id, { withClient: false });
      const current = this.apps.resolveCommandApp(name);
      if (current.kind !== "ok" || current.app.id !== app.id || current.app.listing !== app.listing) return;
      const commands = modelCommandsOf(this.apps.modelOf(app.id));
      if (!commands || !Object.keys(commands).length) return;
      const catalog = this.apps.catalog().listings.find((entry) => entry.id === app.id);
      const appKey = catalog?.name ?? name;
      const fallback = Object.hasOwn(SHIPPED_DEVICE_APP_MARKS, appKey) ? SHIPPED_DEVICE_APP_MARKS[appKey] : undefined;
      const icon = app.icon || catalog?.icon || fallback?.icon;
      const color = app.color || catalog?.color || fallback?.color;
      return {
        key: catalog?.name ?? app.id,
        app: appKey,
        title: app.title || app.name,
        summary: catalog?.summary ?? "",
        ...(icon ? { icon } : {}),
        ...(color ? { color } : {}),
        commands,
      };
    }
    if (installed.kind !== "not_found") return;
    const loader = this.loader();
    const row = loader?.store[`app-${name}`] ?? loader?.store[name];
    if (row?.options.disabled && loader && wake) {
      await loader.update(row.options.id, { disabled: false });
    } else if (row?.inertia) {
      await row.inertia.then(ignore, ignore);
    }
    let commands = modelCommandsOf(getUntyped(this.ctx, `model.${name}`));
    const catalog = this.apps.catalog().listings.find((entry) => entry.name === name || entry.id === name);
    let activatedIcon: string | undefined;
    let activatedColor: string | undefined;
    if (!commands) {
      const app = await this.apps.activateTarget(name, { withClient: false });
      if (!app) return;
      activatedIcon = app.icon;
      activatedColor = app.color;
      commands = modelCommandsOf(this.apps.modelOf(app.id));
    }
    if (!commands || !Object.keys(commands).length) return;
    const about = row && loader?.describe(row.options.name)?.about;
    const app = catalog?.name ?? name;
    const fallback = Object.hasOwn(SHIPPED_DEVICE_APP_MARKS, app) ? SHIPPED_DEVICE_APP_MARKS[app] : undefined;
    const icon = catalog?.icon || fallback?.icon || activatedIcon;
    const color = catalog?.color || fallback?.color || activatedColor;
    return {
      key: app,
      app,
      title: catalog?.title ?? about?.title ?? app,
      summary: catalog?.summary ?? about?.summary ?? "",
      ...(icon ? { icon } : {}),
      ...(color ? { color } : {}),
      commands,
    };
  }

  async listApps(): Promise<readonly AppCommandSummary[]> {
    if (this.disposed) return [];
    const names = new Set(this.apps.catalog().listings.map((listing) => listing.name));
    for (const { options } of this.loader()?.entries() ?? []) {
      if (options.disabled) continue;
      const name = /^(?:@pol\/app-|@pol-market\/)([^/]+)$/.exec(options.name)?.[1];
      if (name && SHORT_NAME.test(name)) names.add(name);
      else if (SHORT_NAME.test(options.id) && modelCommandsOf(getUntyped(this.ctx, `model.${options.id}`))) names.add(options.id);
    }
    for (const app of this.apps.list()) {
      if (!app.enabled || app.waiting) continue;
      if (this.apps.resolveCommandApp(app.id).kind !== "ok") continue;
      const byName = this.apps.resolveCommandApp(app.name);
      names.add(byName.kind === "ok" && byName.app.id === app.id ? app.name : app.id);
    }
    const listed: AppCommandSummary[] = [];
    for (const name of names) {
      const resolved = await this.resolveCommands(name, false);
      if (resolved) listed.push(this.describe(resolved));
    }
    return this.disposed ? [] : listed.sort((a, b) => a.app.localeCompare(b.app));
  }

  private describe({ app, title, summary, icon, color, commands }: ResolvedCommands): AppCommandSummary {
    return {
      app,
      title,
      summary,
      ...(icon ? { icon } : {}),
      ...(color ? { color } : {}),
      commands: commandDescriptorsOf(commands),
    };
  }

  async describeApp(app: string): Promise<AppCommandSummary | undefined> {
    const name = app.trim();
    if (!name || this.disposed) return;
    const resolved = await this.resolveCommands(name, true);
    return !this.disposed && resolved ? this.describe(resolved) : undefined;
  }

  async invoke(
    app: string,
    command: string,
    args?: Readonly<Record<string, unknown>>,
    options?: AppCommandInvokeOptions,
  ): Promise<ActionOutcome<unknown>> {
    const appName = app.trim();
    if (this.disposed) return inactiveApp(appName);
    const cmdName = command.trim();
    if (appName === "" || cmdName === "") {
      return {
        ok: false,
        error: {
          code: "invalid",
          retryable: false,
          messageKey: "Plugin name and command name are required.",
          nextStep: "Pass non-empty app and command names.",
        },
      };
    }

    const candidate: unknown = args === undefined ? {} : args;
    if (!isPlainRecord(candidate)) {
      return {
        ok: false,
        error: {
          code: "invalid",
          retryable: false,
          messageKey: "The content isn’t in the right format.",
          nextStep: "Pass an arguments object matching the command schema.",
        },
      };
    }

    const target = this.apps.resolveCommandApp(appName);
    if (target.kind === "disabled") {
      return {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: `App "${target.app.name}" is disabled.`,
          nextStep: `Enable "${target.app.name}" in Workshop first.`,
        },
      };
    }
    if (target.kind === "needs_approval") {
      return {
        ok: false,
        error: {
          code: "needs_approval",
          retryable: true,
          messageKey: `App "${target.app.name}" has unapproved permission changes waiting.`,
          nextStep: `Review and approve "${target.app.name}" permissions in Workshop.`,
        },
      };
    }
    if (target.kind === "ambiguous") {
      return {
        ok: false,
        error: {
          code: "conflict",
          retryable: false,
          messageKey: `Multiple third-party apps share the name "${appName}".`,
          nextStep: "Pass <publisher>/<name> or the 26-character app ID.",
        },
      };
    }
    const resolved = await this.resolveCommands(appName, true, target);
    if (resolved) {
      const spec = Object.hasOwn(resolved.commands, cmdName) ? resolved.commands[cmdName] : undefined;
      if (!spec) {
        return {
          ok: false,
          error: {
            code: "not_found",
            retryable: false,
            messageKey: `Unknown command "${appName}.${cmdName}".`,
            nextStep: `Inspect describeApp("${appName}") for valid command names.`,
          },
        };
      }
      return this.executeValidated(resolved.key, cmdName, commandDescriptorOf(spec), candidate, options, async (env) => {
        if (this.disposed) return inactiveApp(appName);
        if (target.kind === "ok") {
          const current = this.apps.resolveCommandApp(appName);
          if (
            current.kind !== "ok" ||
            current.app.id !== target.app.id ||
            modelCommandsOf(this.apps.modelOf(target.app.id))?.[cmdName] !== spec
          ) {
            return inactiveApp(appName);
          }
        }
        return spec.run(candidate, env);
      });
    }
    if (target.kind === "ok") {
      return {
        ok: false,
        error: {
          code: "unavailable",
          retryable: false,
          messageKey: `App "${target.app.name}" failed to expose commands.`,
          nextStep: `Inspect "${target.app.name}" in Workshop.`,
        },
      };
    }

    return {
      ok: false,
      error: {
        code: "not_found",
        retryable: false,
        messageKey: `Unknown app "${appName}".`,
        nextStep: "Check listApps() to see installed and enabled plugins.",
      },
    };
  }

  private async executeValidated(
    resolvedAppKey: string,
    cmdName: string,
    descriptor: CommandDescriptor,
    candidate: Record<string, unknown>,
    options: AppCommandInvokeOptions | undefined,
    runner: (env: CommandEnv) => Promise<ActionOutcome<unknown>>,
  ): Promise<ActionOutcome<unknown>> {
    const vp = valueProblem(descriptor.args, toDrislCandidate(candidate), "input");
    if (vp !== undefined) {
      const fieldName = extractFaultyField(vp);
      return {
        ok: false,
        error: {
          code: "invalid",
          ...(fieldName !== undefined ? { field: fieldName } : {}),
          retryable: false,
          messageKey: "The content isn’t in the right format.",
          nextStep:
            fieldName !== undefined
              ? `Pass a valid "${fieldName}" argument (${vp}).`
              : `Pass arguments matching the command schema (${vp}).`,
        },
      };
    }

    if (options?.dryRun === true) {
      const tool = commandToolsJsonSchema(resolvedAppKey, { [cmdName]: descriptor })[0];
      return {
        ok: true,
        data: {
          dryRun: true,
          app: resolvedAppKey,
          command: cmdName,
          effect: descriptor.effect,
          confirm: Boolean(descriptor.confirm),
          args: candidate,
          ...(tool ? { schema: tool } : {}),
        },
      };
    }

    if (descriptor.confirm && options?.confirmed !== true) {
      return {
        ok: false,
        error: {
          code: "needs_approval",
          retryable: true,
          messageKey: "Confirmation required before running this command.",
          nextStep: "Confirm the action on this device and retry with confirmed: true.",
        },
      };
    }

    const rawIdem = descriptor.effect === "write" ? options?.idempotencyKey?.trim() : undefined;
    const idemKey = rawIdem && rawIdem.length > 0 ? rawIdem : undefined;
    const env: CommandEnv = {
      app: resolvedAppKey,
      ...(idemKey ? { idempotencyKey: idemKey, idempotencyStore: this.idemStore } : {}),
      now: () => this.now(),
    };

    if (!idemKey) {
      try {
        return await runner(env);
      } catch (err) {
        return normalizeExecutionError(err, resolvedAppKey, cmdName);
      }
    }

    const flightKey = `${resolvedAppKey}\0${cmdName}\0${idemKey}`;
    while (this.inFlightIdem.has(flightKey)) {
      await this.inFlightIdem.get(flightKey);
    }
    let releaseFlight!: () => void;
    const gate = new Promise<void>((resolveGate) => {
      releaseFlight = resolveGate;
    });
    this.inFlightIdem.set(flightKey, gate);
    try {
      const requestHash = hashInput(candidate);
      const existing = await this.idemStore.get(resolvedAppKey, cmdName, idemKey);
      if (this.disposed) return inactiveApp(resolvedAppKey);
      if (existing) {
        if (existing.requestHash === requestHash) return existing.outcome;
        return {
          ok: false,
          error: {
            code: "conflict",
            retryable: false,
            messageKey: "Idempotency key already used with different input.",
            nextStep: "Reuse the original arguments for this idempotency key or generate a new idempotency key.",
          },
        };
      }
      let outcome: ActionOutcome<unknown>;
      try {
        outcome = await runner(env);
      } catch (err) {
        outcome = normalizeExecutionError(err, resolvedAppKey, cmdName);
      }
      if (outcome.ok) {
        await this.idemStore.set({
          app: resolvedAppKey,
          command: cmdName,
          key: idemKey,
          requestHash,
          outcome,
          createdAt: this.now(),
        });
      }
      return outcome;
    } finally {
      if (this.inFlightIdem.get(flightKey) === gate) this.inFlightIdem.delete(flightKey);
      releaseFlight();
    }
  }
}
