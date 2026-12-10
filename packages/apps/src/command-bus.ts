import type { PolLoader } from "@pol/boot";
import { type AppFacing, appSurface, SandboxError, type WorkerCommandDescriptor } from "@pol/boot/sandbox";
import type { AppCommandBus, AppCommandInvokeOptions, AppCommandSummary } from "@pol/contract/app";
import { SHORT_NAME } from "@pol/contract/market";
import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CommandDescriptor,
  type CommandDescriptorMap,
  type CommandEnv,
  type CommandMap,
  commandDescriptorsOf,
  commandToolsJsonSchema,
  type IdempotencyEntry,
  type IdempotencyStore,
  isCommandMap,
  type MapFieldDescription,
} from "@pol/contract/outcome";
import { Cid, sha256, toHex, utf8, type Value, valueProblem } from "@pol/zu";
import type { Context } from "cordis";
import type { AppStatus, AppsService } from "./index.ts";

const SYSTEM_COMMAND_APPS: readonly string[] = [
  "hall",
  "identity",
  "log",
  "notes",
  "passport",
  "push",
  "services",
  "upgrade",
  "vault",
  "workshop",
];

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

function workerDescriptorsToCommandDescriptors(raw: Readonly<Record<string, WorkerCommandDescriptor>>): CommandDescriptorMap {
  const out: Record<string, CommandDescriptor> = {};
  for (const [name, desc] of Object.entries(raw)) {
    const retField = desc.ret !== undefined && isPlainRecord(desc.ret) && desc.ret.type === "map" ? toMapField(desc.ret) : undefined;
    out[name] = {
      doc: desc.doc,
      effect: desc.effect,
      args: toMapField(desc.args),
      ...(retField ? { ret: retField } : {}),
      ...(desc.errs && Object.keys(desc.errs).length > 0 ? { errs: { ...desc.errs } } : {}),
      ...(desc.confirm ? { confirm: true } : {}),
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

export class DeviceCommandBus implements AppCommandBus, AppFacing {
  readonly [appSurface] = Object.freeze(["listApps", "describeApp", "invoke"] as const);

  private readonly ctx: Context;
  private readonly apps: AppsService;
  private readonly idemStore = createMemoryIdempotencyStore();
  private readonly inFlightIdem = new Map<string, Promise<void>>();

  constructor(ctx: Context, apps: AppsService) {
    this.ctx = ctx;
    this.apps = apps;
  }

  private loader(): PolLoader | undefined {
    return getUntyped<PolLoader>(this.ctx, "loader");
  }

  private now(): number {
    return getUntyped<ClockMirror>(this.ctx, "clock")?.now() ?? Date.now();
  }

  private metaForFirstParty(appName: string): { readonly title: string; readonly summary: string } {
    const catalogListing = this.apps.catalog().listings.find((l) => l.name === appName);
    if (catalogListing) {
      return { title: catalogListing.title, summary: catalogListing.summary };
    }
    const installed = this.apps.list().find((a) => a.publisher === "pol" && a.name === appName);
    if (installed) {
      return { title: installed.title, summary: "" };
    }
    const loader = this.loader();
    const row = loader?.store[`app-${appName}`] ?? loader?.store[appName];
    if (row && loader) {
      const said = loader.describe(row.options.name);
      return {
        title: said?.about?.title ?? appName,
        summary: said?.about?.summary ?? "",
      };
    }
    return { title: appName, summary: "" };
  }

  private isDisabledFirstParty(appName: string): boolean {
    return this.apps.list().some((a) => a.publisher === "pol" && (a.name === appName || a.id === appName) && a.enabled === false);
  }

  private async awaitLoaderSettled(): Promise<void> {
    const loader = this.loader();
    if (!loader) return;
    for (let pass = 0; pass < 4; pass++) {
      let waited = false;
      for (const entry of loader.entries()) {
        if (entry.inertia) {
          waited = true;
          await entry.inertia.then(ignore, ignore);
        }
      }
      if (!waited) break;
    }
  }

  private async resolveFirstPartyCommands(
    appName: string,
    wakeDisabledSystemRow: boolean,
  ): Promise<{ readonly name: string; readonly commands: CommandMap } | undefined> {
    if (this.isDisabledFirstParty(appName)) return undefined;

    const existing = modelCommandsOf(getUntyped(this.ctx, `model.${appName}`));
    if (existing && Object.keys(existing).length > 0) {
      return { name: appName, commands: existing };
    }

    const loader = this.loader();
    const rowId = loader?.store[`app-${appName}`] ? `app-${appName}` : loader?.store[appName] ? appName : undefined;
    if (loader && rowId !== undefined) {
      const entry = loader.store[rowId];
      if (entry?.options.disabled === true && wakeDisabledSystemRow) {
        await loader.update(rowId, { disabled: false });
        await this.awaitLoaderSettled();
      } else if (entry?.inertia) {
        await entry.inertia.then(ignore, ignore);
      }
      const cmds = modelCommandsOf(getUntyped(this.ctx, `model.${appName}`));
      if (cmds && Object.keys(cmds).length > 0) {
        return { name: appName, commands: cmds };
      }
    }

    const status = await this.apps.activateTarget(appName, { withClient: false });
    if (status && status.publisher === "pol" && status.error === undefined) {
      const cmds = modelCommandsOf(getUntyped(this.ctx, `model.${status.name}`));
      if (cmds && Object.keys(cmds).length > 0) {
        return { name: status.name, commands: cmds };
      }
    }
    return undefined;
  }

  private async resolveThirdPartyWorker(appStatus: AppStatus): Promise<CommandDescriptorMap | undefined> {
    let mounted = this.apps.workerCommandsOf(appStatus.id);
    if (!mounted) {
      const status = await this.apps.activateTarget(appStatus.id, { withClient: false });
      if (!status || status.error !== undefined) return undefined;
      mounted = this.apps.workerCommandsOf(appStatus.id);
    }
    if (!mounted) return undefined;
    const descriptors = workerDescriptorsToCommandDescriptors(mounted.commands());
    return Object.keys(descriptors).length > 0 ? descriptors : undefined;
  }

  async listApps(): Promise<readonly AppCommandSummary[]> {
    const byApp = new Map<string, AppCommandSummary>();
    const installedList = this.apps.list();
    const disabledPol = new Set(installedList.filter((a) => a.publisher === "pol" && a.enabled === false).map((a) => a.name));

    const firstPartyCandidates = new Set<string>();
    const loader = this.loader();
    for (const sysName of SYSTEM_COMMAND_APPS) {
      if (modelCommandsOf(getUntyped(this.ctx, `model.${sysName}`))) {
        firstPartyCandidates.add(sysName);
        continue;
      }
      const row = loader?.store[`app-${sysName}`] ?? loader?.store[sysName];
      if (row && row.options.disabled !== true) {
        firstPartyCandidates.add(sysName);
      }
    }

    for (const installed of installedList) {
      if (installed.publisher === "pol" && installed.enabled !== false) {
        firstPartyCandidates.add(installed.name);
      }
    }
    for (const listing of this.apps.catalog().listings) {
      if (!disabledPol.has(listing.name)) {
        firstPartyCandidates.add(listing.name);
      }
    }
    if (loader) {
      for (const entry of Object.values(loader.store)) {
        const modName = entry.options.name;
        if (modName.startsWith("@pol-market/") && !modName.endsWith("/client")) {
          const short = modName.slice("@pol-market/".length);
          if (SHORT_NAME.test(short) && !disabledPol.has(short)) {
            firstPartyCandidates.add(short);
          }
        }
      }
    }

    for (const name of firstPartyCandidates) {
      const resolved = await this.resolveFirstPartyCommands(name, false);
      if (!resolved) continue;
      const meta = this.metaForFirstParty(resolved.name);
      byApp.set(resolved.name, {
        app: resolved.name,
        title: meta.title,
        summary: meta.summary,
        commands: commandDescriptorsOf(resolved.commands),
      });
    }

    const thirdParty = this.apps.installedThirdPartyApps().filter((a) => a.enabled !== false && a.waiting === undefined);
    const shortCounts = new Map<string, number>();
    for (const tp of thirdParty) {
      shortCounts.set(tp.name, (shortCounts.get(tp.name) ?? 0) + 1);
    }

    for (const tp of thirdParty) {
      const descriptors = await this.resolveThirdPartyWorker(tp);
      if (!descriptors) continue;
      const useShort = !this.apps.isReservedAppName(tp.name) && (shortCounts.get(tp.name) ?? 0) === 1;
      const key = useShort ? tp.name : tp.id;
      byApp.set(key, {
        app: key,
        title: tp.title || tp.name,
        summary: "",
        commands: descriptors,
      });
    }

    return [...byApp.values()].sort((a, b) => a.app.localeCompare(b.app));
  }

  async describeApp(app: string): Promise<AppCommandSummary | undefined> {
    const trimmed = app.trim();
    if (trimmed === "") return undefined;

    const firstParty = await this.resolveFirstPartyCommands(trimmed, true);
    if (firstParty) {
      const meta = this.metaForFirstParty(firstParty.name);
      return {
        app: firstParty.name,
        title: meta.title,
        summary: meta.summary,
        commands: commandDescriptorsOf(firstParty.commands),
      };
    }

    const tp = this.apps.resolveThirdPartyApp(trimmed);
    if (tp.kind !== "ok") return undefined;
    const descriptors = await this.resolveThirdPartyWorker(tp.app);
    if (!descriptors) return undefined;
    return {
      app: trimmed,
      title: tp.app.title || tp.app.name,
      summary: "",
      commands: descriptors,
    };
  }

  async invoke(
    app: string,
    command: string,
    args?: Readonly<Record<string, unknown>>,
    options?: AppCommandInvokeOptions,
  ): Promise<ActionOutcome<unknown>> {
    const appName = app.trim();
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

    if (this.isDisabledFirstParty(appName)) {
      return {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: `App "${appName}" is disabled.`,
          nextStep: `Enable "${appName}" in Workshop before running commands.`,
        },
      };
    }

    const firstParty = await this.resolveFirstPartyCommands(appName, true);
    if (firstParty) {
      const spec = Object.hasOwn(firstParty.commands, cmdName) ? firstParty.commands[cmdName] : undefined;
      if (!spec) {
        return {
          ok: false,
          error: {
            code: "not_found",
            retryable: false,
            messageKey: `Unknown command "${firstParty.name}.${cmdName}".`,
            nextStep: `Inspect describeApp("${firstParty.name}") for valid command names.`,
          },
        };
      }
      return this.executeValidated(
        firstParty.name,
        cmdName,
        commandDescriptorsOf({ [cmdName]: spec })[cmdName] as CommandDescriptor,
        candidate,
        options,
        (env) => spec.run(candidate, env),
      );
    }

    const tp = this.apps.resolveThirdPartyApp(appName);
    if (tp.kind === "disabled") {
      return {
        ok: false,
        error: {
          code: "forbidden",
          retryable: false,
          messageKey: `App "${tp.app.name}" is disabled.`,
          nextStep: `Enable "${tp.app.name}" in Workshop first.`,
        },
      };
    }
    if (tp.kind === "needs_approval") {
      return {
        ok: false,
        error: {
          code: "needs_approval",
          retryable: true,
          messageKey: `App "${tp.app.name}" has unapproved permission changes waiting.`,
          nextStep: `Review and approve "${tp.app.name}" permissions in Workshop.`,
        },
      };
    }
    if (tp.kind === "ambiguous") {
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
    if (tp.kind === "ok") {
      const descriptors = await this.resolveThirdPartyWorker(tp.app);
      if (!descriptors) {
        return {
          ok: false,
          error: {
            code: "unavailable",
            retryable: false,
            messageKey: `App "${tp.app.name}" failed to expose commands.`,
            nextStep: `Inspect "${tp.app.name}" in Workshop.`,
          },
        };
      }
      const descriptor = Object.hasOwn(descriptors, cmdName) ? descriptors[cmdName] : undefined;
      if (!descriptor) {
        return {
          ok: false,
          error: {
            code: "not_found",
            retryable: false,
            messageKey: `Unknown command "${tp.app.name}.${cmdName}".`,
            nextStep: `Inspect describeApp("${appName}") for valid command names.`,
          },
        };
      }
      return this.executeValidated(tp.app.id, cmdName, descriptor, candidate, options, async () => {
        const mounted = this.apps.workerCommandsOf(tp.app.id);
        if (!mounted) {
          return {
            ok: false,
            error: {
              code: "unavailable",
              retryable: false,
              messageKey: `App "${tp.app.name}" is not mounted.`,
              nextStep: `Inspect "${tp.app.name}" in Workshop.`,
            },
          };
        }
        try {
          const raw = await mounted.invokeCommand(cmdName, candidate);
          return normalizeWorkerOutcome(raw, tp.app.name, cmdName);
        } catch (err) {
          if (err instanceof SandboxError && /timed out|terminated/i.test(err.message)) {
            await this.apps.unmountWorker(tp.app.id).catch(ignore);
          }
          return normalizeExecutionError(err, tp.app.name, cmdName);
        }
      });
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
