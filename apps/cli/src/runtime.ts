import {
  chmodSync,
  closeSync,
  constants,
  existsSync,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { DatabaseSync } from "node:sqlite";
import type { CommandProgressEvent, CommandRunContext } from "@pol/app-kit";
import type { AppStatus } from "@pol/apps";
import { type App, boot, type Layer, type ModuleTable, type Patch, type Profile } from "@pol/boot";
import { inspectBundleInWorker, SandboxError, type WorkerCommandDescriptor } from "@pol/boot/sandbox";
import { readCityLocal } from "@pol/contract/city";
import { codeCid, marketOf, SHORT_NAME, type ShippedEntry } from "@pol/contract/market";
import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CommandDescriptor,
  type CommandDescriptorMap,
  type CommandEnv,
  type CommandMap,
  type CommandSpec,
  commandDescriptorsOf,
  commandToolsJsonSchema,
  type IdempotencyEntry,
  type IdempotencyStore,
  isCommandMap,
  type MapFieldDescription,
} from "@pol/contract/outcome";
import type { RecordQuery } from "@pol/contract/records";
import { deviceModules as kernelModules } from "@pol/device/modules";
import type { UpgradeService } from "@pol/upgrade/device";
import { Cid, deriveInitialVault, sha256, submitOperation, toHex, utf8, type Value, valueProblem } from "@pol/zu";
import { type AppSchemaEntry, loadAllAppSchemas } from "./catalog.ts";
import { cliDeviceLayer, mcpLayer } from "./cli-layers.ts";
import type { ProfileName } from "./profiles.ts";

export function defaultDataDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const xdg = env.XDG_DATA_HOME?.trim();
  const base = xdg && xdg !== "" ? xdg : join(homedir(), ".local", "share");
  return join(base, "pol");
}

const BUILTIN_MODELS: Readonly<Record<string, { readonly model: string; readonly rowId: string }>> = {
  identity: { model: "model.identity", rowId: "app-identity" },
  notes: { model: "model.notes", rowId: "app-notes" },
  passport: { model: "model.passport", rowId: "app-passport" },
  hall: { model: "model.hall", rowId: "app-hall" },
  workshop: { model: "model.workshop", rowId: "app-workshop" },
  push: { model: "model.push", rowId: "app-push" },
  services: { model: "model.services", rowId: "app-services" },
  vault: { model: "model.vault", rowId: "app-vault" },
  log: { model: "model.log", rowId: "app-log" },
  upgrade: { model: "model.upgrade", rowId: "upgrade" },
};

const CITY_CONFIGURED_ROWS = ["app-passport", "app-workshop", "app-push"] as const;

interface RuntimeOptions {
  readonly profile: Extract<ProfileName, "cli" | "mcp">;
  readonly dir?: string;
  readonly city?: string;
  readonly local?: boolean;
  readonly target?: string;
  readonly confirmPolicy?: "prompt" | "deny" | "approve";
  readonly patches?: readonly Layer[];
  readonly syncTimeoutMs?: number;
}

export interface DispatchEnvOptions {
  readonly idempotencyKey?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly emit?: ((event: CommandProgressEvent) => void) | undefined;
}

export interface RuntimeSyncResult {
  readonly settled: boolean;
  readonly offline: boolean;
}

export interface RuntimeFlushResult {
  readonly pending: number;
  readonly flushed: boolean;
  readonly offline: boolean;
}

export interface CommandRuntime {
  readonly app: App;
  readonly dataDir: string;
  readonly cityDid: string;
  readonly local: boolean;
  commandsOf(appName: string): Promise<CommandMap | undefined>;
  dispatchEnv(appName: string, idempotencyKeyOrOptions?: string | DispatchEnvOptions): CommandRunContext;
  catchUp(): Promise<number>;
  settleReads(options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<RuntimeSyncResult>;
  flushOutbox(options?: { readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<RuntimeFlushResult>;
  schemas(): Promise<readonly AppSchemaEntry[]>;
  dispose(options?: { readonly flush?: boolean }): Promise<void>;
}

function findMarketDistDir(startDir: string = import.meta.dirname): string | undefined {
  let dir = resolve(startDir);
  for (let i = 0; i < 6; i++) {
    const candidate = join(dir, "market", "dist");
    if (existsSync(join(candidate, "index.json"))) return candidate;
    const parent = dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  const cwdCandidate = join(process.cwd(), "market", "dist");
  if (existsSync(join(cwdCandidate, "index.json"))) return cwdCandidate;
  return undefined;
}

function readShippedEntries(marketDistDir: string | undefined): ShippedEntry[] {
  if (!marketDistDir) return [];
  const indexPath = join(marketDistDir, "index.json");
  if (!existsSync(indexPath)) return [];
  try {
    const raw: unknown = JSON.parse(readFileSync(indexPath, "utf8"));
    return Array.isArray(raw) ? (raw as ShippedEntry[]) : [];
  } catch {
    return [];
  }
}

function buildCliModules(marketDistDir: string | undefined): ModuleTable {
  const table: Record<string, () => Promise<unknown>> = {
    ...kernelModules,
    "@pol/boot/log": () => import("@pol/boot/log"),
    "@pol/device/node-storage": async () => (await import("@pol/device/node-storage")).NodeStorageService,
    "@pol/apps": async () => (await import("@pol/apps")).AppsService,
    "@pol/garden/device": () => import("@pol/garden/device"),
    "@pol/names": async () => (await import("@pol/names")).NameService,
    "@pol/places": async () => (await import("@pol/places")).PlacesService,
    "@pol/pod": async () => (await import("@pol/pod")).PodService,
    "@pol/app-hall": () => import("@pol/app-hall"),
    "@pol/app-identity": () => import("@pol/app-identity"),
    "@pol/app-log": () => import("@pol/app-log"),
    "@pol/app-notes": () => import("@pol/app-notes"),
    "@pol/app-passport": () => import("@pol/app-passport"),
    "@pol/app-push": () => import("@pol/app-push"),
    "@pol/app-services": () => import("@pol/app-services"),
    "@pol/app-vault": () => import("@pol/app-vault"),
    "@pol/app-workshop": () => import("@pol/app-workshop"),
    "@pol/upgrade/device": () => import("@pol/upgrade/device"),
    "@pol-market/agent": () => import("@pol-market/agent"),
    "@pol-market/archive": () => import("@pol-market/archive"),
    "@pol-market/bulletin": () => import("@pol-market/bulletin"),
    "@pol-market/card": () => import("@pol-market/card"),
    "@pol-market/clock": () => import("@pol-market/clock"),
    "@pol-market/curate": () => import("@pol-market/curate"),
    "@pol-market/echo": () => import("@pol-market/echo"),
    "@pol-market/embassy": () => import("@pol-market/embassy"),
    "@pol-market/events": () => import("@pol-market/events"),
    "@pol-market/garden": () => import("@pol-market/garden"),
    "@pol-market/live": () => import("@pol-market/live"),
    "@pol-market/local": () => import("@pol-market/local"),
    "@pol-market/plaza": () => import("@pol-market/plaza"),
    "@pol-market/poap": () => import("@pol-market/poap"),
    "@pol-market/podcast": () => import("@pol-market/podcast"),
    "@pol-market/podcast-r2": () => import("@pol-market/podcast-r2"),
    "@pol-market/post": () => import("@pol-market/post"),
    "@pol-market/role": () => import("@pol-market/role"),
    "@pol-market/sola": () => import("@pol-market/sola"),
    "@pol-market/spaces": () => import("@pol-market/spaces"),
    "@pol-market/who": () => import("@pol-market/who"),
    "@pol-market/zutalk": () => import("@pol-market/zutalk"),
  };
  if (marketDistDir) {
    const entries = readShippedEntries(marketDistDir);
    for (const entry of entries) {
      const modKey = `@pol-market/${entry.name}`;
      if (!SHORT_NAME.test(entry.name) || Object.hasOwn(table, modKey) || entry.name === "health" || entry.name.startsWith("health-")) {
        continue;
      }
      const file = join(marketDistDir, `${entry.name}.js`);
      if (!existsSync(file)) continue;
      table[modKey] = async () => {
        const { loadCompiledMarketBundle } = await import("./market-bundle.ts");
        return loadCompiledMarketBundle(entry.name, file);
      };
    }
  }
  return table;
}

function readSavedCity(dataDir: string): { readonly did: string; readonly label: string; readonly origin?: string } | undefined {
  const file = join(dataDir, "cli-city.json");
  const st = lstatSync(file, { throwIfNoEntry: false });
  if (!st || st.isSymbolicLink() || !st.isFile()) return undefined;
  try {
    const raw = JSON.parse(readFileSync(file, "utf8")) as { did?: unknown; label?: unknown; origin?: unknown };
    if (typeof raw.did !== "string" || raw.did === "") return undefined;
    return {
      did: raw.did,
      label: typeof raw.label === "string" && raw.label !== "" ? raw.label : raw.did,
      ...(typeof raw.origin === "string" && raw.origin !== "" ? { origin: raw.origin } : {}),
    };
  } catch {
    return undefined;
  }
}

async function resolveCityOption(
  rawCity: string | undefined,
  dataDir: string,
  local: boolean,
): Promise<{ readonly did: string; readonly label: string; readonly origin?: string }> {
  const candidate = rawCity?.trim() || process.env.POL_CITY?.trim() || "";
  if (candidate === "") {
    return readSavedCity(dataDir) ?? { did: "", label: "Polis" };
  }
  if (candidate.startsWith("did:")) {
    return { did: candidate, label: candidate };
  }
  if (candidate.startsWith("http://") || candidate.startsWith("https://")) {
    const origin = new URL(candidate).origin;
    if (!local) {
      try {
        const res = await fetch(`${origin}/.well-known/pol-city`, { signal: AbortSignal.timeout(3_000) });
        if (res.ok) {
          const info = (await res.json()) as { did?: unknown; name?: unknown };
          if (typeof info.did === "string" && info.did !== "") {
            return {
              did: info.did,
              label: typeof info.name === "string" && info.name !== "" ? info.name : origin,
              origin,
            };
          }
        }
      } catch {}
    }
    const saved = readSavedCity(dataDir);
    if (saved && saved.origin === origin) return saved;
    return { did: "", label: origin, origin };
  }
  return { did: candidate, label: candidate };
}

function modelCommandsOf(value: unknown): CommandMap | undefined {
  if (value === null || typeof value !== "object" || !("sources" in value) || !("commands" in value)) return undefined;
  const cmds = (value as { readonly commands?: unknown }).commands;
  return isCommandMap(cmds) ? cmds : undefined;
}

const CLI_APPS_FILE = "cli-apps.json";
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
  not_found: "Check the ID or command name and retry.",
  conflict: "Refresh state and retry.",
  offline: "Reconnect to the city host and retry.",
  unavailable: "Inspect the app in Workshop and retry.",
  external_failed: "Check the external service and retry.",
  outcome_unknown: "Check state before retrying.",
  needs_approval: "Approve the pending action or permission update and retry.",
};
const INSPECTED_COMMANDS_CACHE = new Map<string, CommandDescriptorMap>();

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Cid.isCid(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isRegularFile(path: string): boolean {
  const st = lstatSync(path, { throwIfNoEntry: false });
  return Boolean(st && !st.isSymbolicLink() && st.isFile());
}

function writePrivateTextFile(path: string, content: string): void {
  const dir = dirname(path);
  const dirSt = lstatSync(dir, { throwIfNoEntry: false });
  if (!dirSt) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
  } else if (dirSt.isSymbolicLink() || !dirSt.isDirectory()) {
    return;
  }
  const existing = lstatSync(path, { throwIfNoEntry: false });
  if (existing?.isSymbolicLink()) return;
  const noFollow = typeof constants.O_NOFOLLOW === "number" ? constants.O_NOFOLLOW : 0;
  const fd = openSync(path, constants.O_CREAT | constants.O_TRUNC | constants.O_WRONLY | noFollow, 0o600);
  try {
    fchmodSync(fd, 0o600);
    writeFileSync(fd, content, "utf8");
  } finally {
    closeSync(fd);
  }
  chmodSync(path, 0o600);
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

function hashWorkerInput(input: Readonly<Record<string, unknown>>): string {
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

function isFinalizedWorkerOutcome(outcome: ActionOutcome<unknown>): boolean {
  return outcome.ok;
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

async function inspectStaticWorkerDescriptors(code: string): Promise<CommandDescriptorMap> {
  if (code === "") return {};
  const cacheKey = codeCid(code);
  const cached = INSPECTED_COMMANDS_CACHE.get(cacheKey);
  if (cached) return cached;
  try {
    const inspected = await inspectBundleInWorker(code);
    const converted = inspected.commands ? workerDescriptorsToCommandDescriptors(inspected.commands) : {};
    INSPECTED_COMMANDS_CACHE.set(cacheKey, converted);
    return converted;
  } catch {
    return {};
  }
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

function normalizeWorkerError(err: unknown, appLabel: string, cmdName: string): ActionOutcome<never> {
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

function buildBlockedCommandMap(descriptors: CommandDescriptorMap, error: ActionError): CommandMap {
  const makeBlockedSpec = (desc?: CommandDescriptor): CommandSpec =>
    Object.freeze({
      doc: desc?.doc ?? error.messageKey,
      effect: desc?.effect ?? "read",
      args: desc?.args ?? { type: "map" as const },
      ...(desc?.ret ? { ret: desc.ret } : {}),
      ...(desc?.errs ? { errs: desc.errs } : {}),
      ...(desc?.confirm ? { confirm: true } : {}),
      run: async (): Promise<ActionOutcome<never>> => ({ ok: false, error }),
    });

  const target: Record<string, CommandSpec> = {};
  for (const [cmdName, desc] of Object.entries(descriptors)) {
    target[cmdName] = makeBlockedSpec(desc);
  }
  const fallback = makeBlockedSpec();
  return new Proxy(target, {
    get(obj, prop, receiver) {
      if (typeof prop === "string" && Object.hasOwn(obj, prop)) {
        return Reflect.get(obj, prop, receiver);
      }
      if (typeof prop === "string" && /^[a-z][a-zA-Z0-9-]{0,31}$/.test(prop)) {
        return fallback;
      }
      return Reflect.get(obj, prop, receiver);
    },
  });
}

function buildScopedProfile(profileName: Extract<ProfileName, "cli" | "mcp">, excluded: ReadonlySet<string>): Profile {
  const filteredPatches = cliDeviceLayer.patches.filter((patch) => {
    if (patch.op === "insert") return !excluded.has(patch.row.id);
    return !excluded.has(patch.id);
  });
  const baseLayer: Layer = {
    source: "pol-cli-base",
    patches: [{ op: "insert", row: { id: "log", name: "@pol/boot/log", config: { level: 0 } } }],
  };
  const scopedLayer: Layer = {
    source: cliDeviceLayer.source,
    patches: filteredPatches,
  };
  const layers: Layer[] = profileName === "mcp" ? [baseLayer, scopedLayer, mcpLayer] : [baseLayer, scopedLayer];
  return { name: profileName, kind: "device", layers };
}

export async function startCommandRuntime(options: RuntimeOptions): Promise<CommandRuntime> {
  const dataDir = resolve(options.dir && options.dir.trim() !== "" ? options.dir.trim() : defaultDataDir());
  const local = options.local === true;
  const target = options.target?.trim() ?? "";
  const marketDistDir = findMarketDistDir();
  const cityInfo = await resolveCityOption(options.city, dataDir, local);
  const hasKeyring = existsSync(join(dataDir, "keys-pol-keys.sqlite"));
  const isMcp = options.profile === "mcp";

  const excluded = new Set<string>();
  if (local) {
    excluded.add("sync");
    excluded.add("host");
  }
  if (!isMcp && target !== "") {
    const isSystemTarget = Object.hasOwn(BUILTIN_MODELS, target);
    const needsMarketServices = !isSystemTarget && target !== "bulletin";
    const needsIdentity = target === "identity" || hasKeyring;
    const needsPassport = target === "passport" || target === "hall";
    for (const [appName, meta] of Object.entries(BUILTIN_MODELS)) {
      if (appName === "identity") {
        if (!needsIdentity) excluded.add(meta.rowId);
      } else if (appName === "passport") {
        if (!needsPassport) excluded.add(meta.rowId);
      } else if (target !== appName) {
        excluded.add(meta.rowId);
      }
    }
    if (!(target === "vault" || target === "hall" || needsMarketServices)) excluded.add("pod");
    if (!(target === "vault" || target === "hall" || target === "upgrade" || needsMarketServices)) excluded.add("data");
    if (!(target === "vault" || target === "hall" || target === "identity" || needsMarketServices)) excluded.add("files");
    if (!(target === "hall" || target === "passport" || target === "vault" || target === "workshop" || needsMarketServices)) {
      excluded.add("places");
    }
    if (!(target === "hall" || target === "passport" || target === "vault" || target === "identity" || needsMarketServices)) {
      excluded.add("garden");
    }
    if (!needsMarketServices) excluded.add("names");
  }

  const patches: Patch[] = [
    { op: "config", id: "node-storage", config: { dir: dataDir } },
    { op: "config", id: "city", config: { city: cityInfo.did, label: cityInfo.label } },
    { op: "config", id: "apps", config: { key: "", target: "", lazy: true, shipped: readShippedEntries(marketDistDir) } },
  ];
  if (!excluded.has("garden")) {
    patches.push({
      op: "config",
      id: "garden",
      config: {
        city: cityInfo.did,
        label: cityInfo.label,
        ...(cityInfo.origin !== undefined ? { origin: cityInfo.origin } : {}),
      },
    });
  }
  for (const rowId of CITY_CONFIGURED_ROWS) {
    if (!excluded.has(rowId)) {
      patches.push({ op: "config", id: rowId, config: { city: cityInfo.did, label: cityInfo.label } });
    }
  }
  if (!local && cityInfo.did !== "" && !excluded.has("places")) {
    patches.push({ op: "config", id: "places", config: { home: cityInfo.did, current: cityInfo.did } });
  }
  if (!excluded.has("sync")) {
    patches.push({ op: "config", id: "sync", config: { city: excluded.has("places") ? "" : cityInfo.did } });
  }
  if (cityInfo.origin !== undefined) {
    if (!excluded.has("link")) patches.push({ op: "config", id: "link", config: { origin: cityInfo.origin } });
    if (!excluded.has("host")) patches.push({ op: "config", id: "host", config: { origin: cityInfo.origin } });
  }
  if (options.confirmPolicy !== undefined && !excluded.has("confirm")) {
    patches.push({ op: "config", id: "confirm", config: { policy: options.confirmPolicy } });
  }

  const runtimeOverlay: Layer = { source: "pol-cli-runtime", patches };
  const modules = buildCliModules(marketDistDir);
  const app = await boot(buildScopedProfile(options.profile, excluded), [runtimeOverlay, ...(options.patches ?? [])], { modules });

  if (!app.ctx.get("views", false)) {
    app.ctx.provide("views", {
      register: () => () => undefined,
      fill: () => () => undefined,
      refresh: () => undefined,
    });
  }

  if (local) {
    app.ctx.on("link/fetch", () => Promise.reject(new Error("offline (--local mode)")));
  }

  const cliAppsPath = join(dataDir, CLI_APPS_FILE);
  const appsService = app.ctx.get("apps");
  if (appsService && isRegularFile(cliAppsPath)) {
    try {
      appsService.hydrateRoster(readFileSync(cliAppsPath, "utf8"));
    } catch {}
  }

  const persistCliApps = (): void => {
    const currentApps = app.ctx.get("apps");
    if (!currentApps) return;
    const hasThirdParty = currentApps.installedThirdPartyApps().length > 0;
    const hasChoices = Object.keys(currentApps.choices()).length > 0;
    if (!hasThirdParty && !hasChoices && !isRegularFile(cliAppsPath)) return;
    try {
      writePrivateTextFile(cliAppsPath, currentApps.serializeRoster());
    } catch {}
  };

  let resolvedCityDid = cityInfo.did;
  if (resolvedCityDid === "" && existsSync(join(dataDir, "records-pol-records.sqlite"))) {
    const store = app.ctx.get("store");
    if (store && typeof store.localQuery === "function") {
      const roles = await store.localQuery({ type: "city/role", limit: 1 }).catch(() => []);
      const found = roles[0]?.header.to;
      if (typeof found === "string" && found !== "") {
        resolvedCityDid = found;
        await app.loader.update("city", { config: { city: found, label: found } });
        for (const rowId of ["garden", ...CITY_CONFIGURED_ROWS] as const) {
          if (app.loader.store[rowId]) {
            await app.loader.update(rowId, { config: { city: found, label: found } });
          }
        }
      }
    }
  }
  if (resolvedCityDid === "" && appsService) {
    const fromRoster = appsService.installedThirdPartyApps().find((a) => a.city !== "")?.city;
    if (fromRoster) resolvedCityDid = fromRoster;
  }

  if (resolvedCityDid !== "") {
    const city = app.ctx.get("city");
    if (city) {
      await city.refresh().catch(() => undefined);
    }
  }

  const activated = new Map<string, CommandMap>();
  const lastKnownDescriptors = new Map<string, CommandDescriptorMap>();
  const resolvedHandles = new Map<string, string>();
  const fallbackIdemStore = createMemoryIdempotencyStore();
  const inFlightIdem = new Map<string, Promise<void>>();
  const listingSummaries = new Map<string, string>();

  app.ctx.on("apps/changed", () => {
    activated.clear();
    persistCliApps();
  });
  app.ctx.on("apps/chosen", () => {
    activated.clear();
    persistCliApps();
  });

  const syncLocalMarketplaceApps = async (): Promise<void> => {
    const currentApps = app.ctx.get("apps");
    const store = app.ctx.get("store");
    if (!currentApps || !store || typeof store.localQuery !== "function") return;
    let targetCity = resolvedCityDid;
    if (targetCity === "") {
      const listingSample = await store.localQuery({ type: "app/listing", limit: 1 }).catch(() => []);
      const candidateCity = listingSample[0]?.header.to;
      if (typeof candidateCity === "string" && candidateCity !== "") {
        targetCity = candidateCity;
        resolvedCityDid = candidateCity;
      }
    }
    if (targetCity === "") return;
    const appRecords = await store.localQuery({ to: targetCity, type: "app/*" }).catch(() => []);
    if (appRecords.length === 0) return;
    const cityView = await readCityLocal(store, targetCity).catch(() => undefined);
    if (!cityView) return;
    const market = marketOf(targetCity, appRecords, cityView.state);
    for (const listing of market.listings) {
      if (listing.summary !== "") listingSummaries.set(listing.id, listing.summary);
    }
    for (const installed of currentApps.installedThirdPartyApps()) {
      if (
        installed.city === targetCity &&
        installed.enabled &&
        (market.takenDown.has(installed.id) || market.withdrawn.has(installed.id))
      ) {
        await currentApps.setEnabled(installed.id, false, false);
      }
    }
    const safeUpdates = [];
    for (const listing of market.listings) {
      if (listing.publisher === "pol") continue;
      const existing = currentApps.installed(listing.id);
      if (!existing || existing.listing === listing.cid) continue;
      const held = currentApps.holdUpdate(listing);
      if (!held) safeUpdates.push(listing);
    }
    if (safeUpdates.length > 0) {
      await currentApps.follow(safeUpdates);
    }
    const chosen = currentApps.choices();
    const pendingThirdParty = market.listings.filter(
      (l) =>
        l.publisher !== "pol" &&
        !currentApps.installed(l.id) &&
        (market.defaults.has(l.id) || chosen[l.id]?.on === true) &&
        chosen[l.id]?.on !== false,
    );
    if (pendingThirdParty.length > 0) {
      await currentApps.applyDefaults(targetCity, pendingThirdParty, market.defaults);
    }
  };

  if (existsSync(join(dataDir, "records-pol-records.sqlite"))) {
    await syncLocalMarketplaceApps();
  }

  const warmHandleIfNeeded = async (ref: string): Promise<void> => {
    const trimmed = ref.trim();
    if (!trimmed.startsWith("@") || !trimmed.includes("/")) return;
    const slash = trimmed.indexOf("/");
    const handle = trimmed.slice(1, slash).trim().toLowerCase();
    if (handle === "" || resolvedHandles.has(handle)) return;
    const fromNames = app.ctx.get("names")?.didOfHandle(handle);
    if (fromNames) {
      resolvedHandles.set(handle, fromNames);
      return;
    }
    const store = app.ctx.get("store");
    if (store && typeof store.localQuery === "function") {
      const records = await store
        .localQuery({ ...(resolvedCityDid !== "" ? { to: resolvedCityDid } : {}), type: "garden/name", key: handle })
        .catch(() => []);
      const valid = [...records].filter((r) => r.body !== undefined).sort((a, b) => Number(a.header.at) - Number(b.header.at));
      const holder = valid[0]?.header.by;
      if (typeof holder === "string" && holder !== "") {
        resolvedHandles.set(handle, holder);
        return;
      }
    }
    if (!local) {
      const found = await app.ctx
        .get("garden")
        ?.find(handle)
        .catch(() => undefined);
      if (found) resolvedHandles.set(handle, found);
    }
  };

  const handleResolver = (handle: string): string | undefined => resolvedHandles.get(handle) ?? app.ctx.get("names")?.didOfHandle(handle);

  const wrapWorkerCommands = (workerApp: AppStatus, descriptors: CommandDescriptorMap): CommandMap => {
    lastKnownDescriptors.set(workerApp.id, descriptors);
    const out: Record<string, CommandSpec> = {};
    for (const [cmdName, desc] of Object.entries(descriptors)) {
      const spec: CommandSpec = Object.freeze({
        doc: desc.doc,
        effect: desc.effect,
        args: desc.args,
        ...(desc.ret ? { ret: desc.ret } : {}),
        ...(desc.errs ? { errs: desc.errs } : {}),
        ...(desc.confirm ? { confirm: true } : {}),
        async run(rawArgs: Record<string, unknown>, env?: CommandEnv): Promise<ActionOutcome<unknown>> {
          const candidate: unknown = rawArgs === undefined ? {} : rawArgs;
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
          const vp = valueProblem(desc.args, toDrislCandidate(candidate), "input");
          if (vp !== undefined) {
            const field = extractFaultyField(vp);
            return {
              ok: false,
              error: {
                code: "invalid",
                ...(field !== undefined ? { field } : {}),
                retryable: false,
                messageKey: "The content isn’t in the right format.",
                nextStep:
                  field !== undefined ? `Pass a valid "${field}" argument (${vp}).` : `Pass arguments matching the command schema (${vp}).`,
              },
            };
          }

          const executeOnce = async (): Promise<ActionOutcome<unknown>> => {
            const currentApps = app.ctx.get("apps");
            if (!currentApps) return missingAppOutcome(workerApp.name);
            let mounted = currentApps.workerCommandsOf(workerApp.id, handleResolver);
            if (!mounted) {
              const status = await currentApps.activateTarget(workerApp.id, {
                withClient: false,
                city: resolvedCityDid,
                handleResolver,
              });
              if (!status || status.error !== undefined) {
                return {
                  ok: false,
                  error: {
                    code: "unavailable",
                    retryable: false,
                    messageKey: status?.error ?? `App "${workerApp.name}" failed to start.`,
                    nextStep: `Inspect "${workerApp.name}" in Workshop.`,
                  },
                };
              }
              mounted = currentApps.workerCommandsOf(workerApp.id, handleResolver);
            }
            if (!mounted) return missingAppOutcome(workerApp.name);
            try {
              const raw = await mounted.invokeCommand(cmdName, candidate);
              return normalizeWorkerOutcome(raw, workerApp.name, cmdName);
            } catch (err) {
              if (err instanceof SandboxError && /timed out|terminated/i.test(err.message)) {
                activated.clear();
                await currentApps.unmountWorker(workerApp.id).catch(() => undefined);
              }
              return normalizeWorkerError(err, workerApp.name, cmdName);
            }
          };

          const rawKey = desc.effect === "write" ? env?.idempotencyKey?.trim() : undefined;
          const idemKey = rawKey && rawKey.length > 0 ? rawKey : undefined;
          if (!idemKey) {
            return executeOnce();
          }
          const idemStore = env?.idempotencyStore ?? app.ctx.get("nodeStorage")?.idempotencyStore() ?? fallbackIdemStore;
          const idemAppKey = workerApp.id;
          const flightKey = `${idemAppKey}\0${cmdName}\0${idemKey}`;
          while (inFlightIdem.has(flightKey)) {
            await inFlightIdem.get(flightKey);
          }
          let releaseFlight!: () => void;
          const gate = new Promise<void>((resolveGate) => {
            releaseFlight = resolveGate;
          });
          inFlightIdem.set(flightKey, gate);
          try {
            const requestHash = hashWorkerInput(candidate);
            const existing = await idemStore.get(idemAppKey, cmdName, idemKey);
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
            const outcome = await executeOnce();
            if (isFinalizedWorkerOutcome(outcome)) {
              const createdAt = (env?.now ?? (() => Date.now()))();
              await idemStore.set({
                app: idemAppKey,
                command: cmdName,
                key: idemKey,
                requestHash,
                outcome,
                createdAt,
              });
            }
            return outcome;
          } finally {
            if (inFlightIdem.get(flightKey) === gate) inFlightIdem.delete(flightKey);
            releaseFlight();
          }
        },
      });
      out[cmdName] = spec;
    }
    return Object.freeze(out);
  };

  const ensureUpgradeModel = async (): Promise<void> => {
    if (app.ctx.get("model.upgrade")) return;
    const upgrade = app.ctx.get("upgrade") as UpgradeService | undefined;
    if (!upgrade) return;
    const store = app.ctx.get("store");
    const directory = store?.directory ?? "https://plc.zuzalu.ink";
    upgrade.model({
      city: resolvedCityDid,
      submit: async (did, op) => {
        if (local) throw new Error("offline (--local mode)");
        await submitOperation(directory, did, op);
      },
      isCurrentKey: async (did, pub) => {
        if (local || !store) return false;
        return store.resolver.isCurrentKey(did, pub);
      },
      async keep(held) {
        const identity = app.ctx.get("identity") as
          | {
              keysStore?(): { save(item: unknown): Promise<void> };
              commands?: { readonly unlock?: { run(args: { readonly did?: string }): Promise<unknown> } };
            }
          | undefined;
        const vault = held.rotation !== undefined ? await deriveInitialVault(held.did, held.rotation.secret) : undefined;
        const nextHeld = { ...held, ...(vault !== undefined ? { vault } : {}) };
        if (identity?.keysStore) {
          await identity.keysStore().save(nextHeld);
          await identity.commands?.unlock?.run({ did: held.did });
        } else {
          const { keysHere } = await import("@pol/app-identity");
          await keysHere(app.ctx.bail("identity/keyring")).save(nextHeld);
        }
      },
      olds: async () => [],
      readOld: async () => [],
    });
    await app.loader.await();
  };

  const ensureCommands = async (appName: string): Promise<CommandMap | undefined> => {
    const cached = activated.get(appName);
    if (cached) return cached;
    const builtin = BUILTIN_MODELS[appName];
    if (builtin) {
      const entry = app.loader.store[builtin.rowId];
      if (entry?.options.disabled === true) {
        await app.loader.update(builtin.rowId, { disabled: false });
        await app.loader.await();
      }
      if (appName === "upgrade") {
        await ensureUpgradeModel();
      }
      const cmds = modelCommandsOf(app.ctx.get(builtin.model));
      if (cmds) activated.set(appName, cmds);
      return cmds;
    }
    const existing = modelCommandsOf(app.ctx.get(`model.${appName}`));
    if (existing) {
      activated.set(appName, existing);
      return existing;
    }
    const apps = app.ctx.get("apps");
    if (!apps) return undefined;
    await warmHandleIfNeeded(appName);
    if (existsSync(join(dataDir, "records-pol-records.sqlite"))) {
      await syncLocalMarketplaceApps();
    }
    const status = await apps.activateTarget(appName, { withClient: false, city: resolvedCityDid, handleResolver });
    if (status && status.publisher === "pol") {
      if (status.error !== undefined) return undefined;
      const cmds = modelCommandsOf(app.ctx.get(`model.${status.name}`));
      if (cmds) activated.set(appName, cmds);
      return cmds;
    }
    const tpRes = apps.resolveThirdPartyApp(appName, handleResolver);
    if (tpRes.kind === "disabled") {
      const descriptors = lastKnownDescriptors.get(tpRes.app.id) ?? (await inspectStaticWorkerDescriptors(tpRes.app.code));
      return buildBlockedCommandMap(descriptors, {
        code: "forbidden",
        retryable: false,
        messageKey: `App "${tpRes.app.name}" is disabled.`,
        nextStep: `Run "pol workshop enable --app ${tpRes.app.id}" to enable it first.`,
      });
    }
    if (tpRes.kind === "needs_approval") {
      const descriptors = lastKnownDescriptors.get(tpRes.app.id) ?? (await inspectStaticWorkerDescriptors(tpRes.app.code));
      return buildBlockedCommandMap(descriptors, {
        code: "needs_approval",
        retryable: false,
        messageKey: `App "${tpRes.app.name}" has unapproved permission changes waiting (${tpRes.app.waiting?.version ?? "update"}).`,
        nextStep: `Run "pol workshop update --app ${tpRes.app.id}" after reviewing requested permissions.`,
      });
    }
    if (tpRes.kind === "ambiguous") {
      return buildBlockedCommandMap(
        {},
        {
          code: "conflict",
          retryable: false,
          messageKey: `Multiple third-party apps share the name "${appName}".`,
          nextStep: "Specify <publisher>/<name>, @<handle>/<name>, or the full 26-character app ID.",
        },
      );
    }
    if (!status || status.error !== undefined) return undefined;
    const mounted = apps.workerCommandsOf(status.id, handleResolver);
    if (!mounted) return undefined;
    const descriptors = workerDescriptorsToCommandDescriptors(mounted.commands());
    if (Object.keys(descriptors).length === 0) return undefined;
    const wrapped = wrapWorkerCommands(status, descriptors);
    activated.set(appName, wrapped);
    return wrapped;
  };

  const hasRemoteHost =
    !local &&
    (cityInfo.origin !== undefined ||
      (options.patches?.some((layer) => layer.patches.some((patch) => patch.op === "config" && patch.id === "link")) ?? false));
  const defaultSyncTimeoutMs = options.syncTimeoutMs ?? 3_500;

  if (target !== "") {
    await ensureCommands(target);
  }

  const catchUp = async (): Promise<number> => {
    const store = app.ctx.get("store");
    const caughtUp = store && typeof store.catchUpExternal === "function" ? await store.catchUpExternal().catch(() => 0) : 0;
    const identity = app.ctx.get("identity") as { readonly syncFromDisk?: () => Promise<void> } | undefined;
    await identity?.syncFromDisk?.().catch(() => undefined);
    if (caughtUp > 0) {
      if (resolvedCityDid !== "") {
        await app.ctx
          .get("city")
          ?.refresh()
          .catch(() => undefined);
      }
      await app.ctx
        .get("projections")
        ?.drainPendingFolds?.()
        .catch(() => undefined);
    }
    return caughtUp;
  };

  const settleReads = async (settleOptions?: {
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  }): Promise<RuntimeSyncResult> => {
    if (local || !hasRemoteHost) return { settled: true, offline: false };
    const sync = app.ctx.get("sync");
    if (!sync || typeof sync.settleReads !== "function") return { settled: true, offline: false };
    const queries: RecordQuery[] = [];
    const projections = app.ctx.get("projections");
    if (projections && typeof projections.registeredReads === "function") {
      for (const q of projections.registeredReads()) queries.push(q);
    }
    if (resolvedCityDid !== "") {
      queries.push({ to: resolvedCityDid, type: "city/*" });
    }
    const result = await sync
      .settleReads({
        queries,
        timeoutMs: settleOptions?.timeoutMs ?? defaultSyncTimeoutMs,
        ...(settleOptions?.signal !== undefined ? { signal: settleOptions.signal } : {}),
      })
      .catch(() => ({ settled: false, offline: true }));
    if (resolvedCityDid !== "") {
      await app.ctx
        .get("city")
        ?.refresh()
        .catch(() => undefined);
    }
    await projections?.drainPendingFolds?.().catch(() => undefined);
    return result;
  };

  const flushOutbox = async (flushOptions?: {
    readonly timeoutMs?: number;
    readonly signal?: AbortSignal;
  }): Promise<RuntimeFlushResult> => {
    if (local || !hasRemoteHost) {
      const pending = app.ctx.get("store")?.pending().length ?? 0;
      return { pending, flushed: pending === 0, offline: local };
    }
    const sync = app.ctx.get("sync");
    if (!sync || typeof sync.flushOutbox !== "function") {
      const pending = app.ctx.get("store")?.pending().length ?? 0;
      return { pending, flushed: pending === 0, offline: false };
    }
    return sync
      .flushOutbox({
        timeoutMs: flushOptions?.timeoutMs ?? defaultSyncTimeoutMs,
        ...(flushOptions?.signal !== undefined ? { signal: flushOptions.signal } : {}),
      })
      .catch(() => {
        const pending = app.ctx.get("store")?.pending().length ?? 0;
        return { pending, flushed: pending === 0, offline: true };
      });
  };

  return {
    app,
    dataDir,
    cityDid: resolvedCityDid,
    local,
    commandsOf: ensureCommands,
    dispatchEnv(appName: string, idempotencyKeyOrOptions?: string | DispatchEnvOptions): CommandRunContext {
      const opts: DispatchEnvOptions =
        typeof idempotencyKeyOrOptions === "string" ? { idempotencyKey: idempotencyKeyOrOptions } : (idempotencyKeyOrOptions ?? {});
      const trimmed = opts.idempotencyKey?.trim();
      const hasKey = trimmed !== undefined && trimmed !== "";
      const idempotencyStore = hasKey ? app.ctx.get("nodeStorage")?.idempotencyStore() : undefined;
      const clock = app.ctx.get("clock");
      return {
        app: appName,
        ...(hasKey ? { idempotencyKey: trimmed } : {}),
        ...(idempotencyStore ? { idempotencyStore } : {}),
        ...(clock ? { now: () => clock.now() } : {}),
        ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
        ...(opts.emit !== undefined ? { emit: opts.emit } : {}),
      };
    },
    catchUp,
    settleReads,
    flushOutbox,
    async schemas(): Promise<readonly AppSchemaEntry[]> {
      const base = await loadAllAppSchemas();
      const currentApps = app.ctx.get("apps");
      if (!currentApps) return base;
      if (existsSync(join(dataDir, "records-pol-records.sqlite"))) {
        await syncLocalMarketplaceApps();
      }
      const thirdParty = currentApps
        .installedThirdPartyApps()
        .filter((item) => item.enabled !== false && item.waiting === undefined && item.code !== "");
      if (thirdParty.length === 0) return base;
      const dynamicEntries: AppSchemaEntry[] = [];
      const firstPartyNames = new Set(base.map((entry) => entry.app));
      for (const tp of thirdParty) {
        const sameNameCount = thirdParty.filter((x) => x.name === tp.name).length;
        const exposedApp =
          !firstPartyNames.has(tp.name) && !currentApps.isReservedAppName(tp.name) && sameNameCount === 1 ? tp.name : tp.id;
        let descriptors: CommandDescriptorMap = {};
        const alreadyMounted = currentApps.workerCommandsOf(tp.id, handleResolver);
        if (alreadyMounted) {
          descriptors = workerDescriptorsToCommandDescriptors(alreadyMounted.commands());
        } else {
          descriptors = await inspectStaticWorkerDescriptors(tp.code);
          if (Object.keys(descriptors).length === 0 && tp.code.includes("commands")) {
            const activatedStatus = await currentApps.activateTarget(tp.id, {
              withClient: false,
              city: resolvedCityDid,
              handleResolver,
            });
            if (activatedStatus && activatedStatus.error === undefined) {
              const mounted = currentApps.workerCommandsOf(tp.id, handleResolver);
              if (mounted) descriptors = workerDescriptorsToCommandDescriptors(mounted.commands());
            }
          }
        }
        if (Object.keys(descriptors).length === 0) continue;
        lastKnownDescriptors.set(tp.id, descriptors);
        dynamicEntries.push({
          app: exposedApp,
          group: "market",
          title: tp.title,
          summary: listingSummaries.get(tp.id) ?? `${tp.title} (${tp.version})`,
          commands: descriptors,
          tools: commandToolsJsonSchema(exposedApp, descriptors),
        });
      }
      return dynamicEntries.length > 0 ? [...base, ...dynamicEntries] : base;
    },
    async dispose(disposeOptions?: { readonly flush?: boolean }): Promise<void> {
      if (disposeOptions?.flush !== false) {
        if (!local && hasRemoteHost) {
          await flushOutbox().catch(() => undefined);
        }
        await app.ctx
          .get("projections")
          ?.flushSnapshots?.()
          .catch(() => undefined);
        await app.ctx
          .get("nodeStorage")
          ?.flush()
          .catch(() => undefined);
      }
      await app.dispose();
    },
  };
}

export function missingCommandOutcome(appName: string, command: string): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "not_found",
      retryable: false,
      messageKey: `Unknown command "${appName}.${command}".`,
      nextStep: `Run "pol ${appName} --help" to list available commands for ${appName}.`,
    },
  };
}

export function missingAppOutcome(appName: string): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "not_found",
      retryable: false,
      messageKey: `Unknown app "${appName}".`,
      nextStep: 'Run "pol --list" to see available apps.',
    },
  };
}

export function hasMarketplaceStateOnDisk(dataDir: string): boolean {
  const cliAppsPath = join(dataDir, CLI_APPS_FILE);
  if (isRegularFile(cliAppsPath)) {
    try {
      const parsed = JSON.parse(readFileSync(cliAppsPath, "utf8")) as { apps?: unknown };
      if (
        Array.isArray(parsed.apps) &&
        parsed.apps.some((entry) => isPlainRecord(entry) && typeof entry.publisher === "string" && entry.publisher !== "pol")
      ) {
        return true;
      }
    } catch {}
  }
  const recordsDbPath = join(dataDir, "records-pol-records.sqlite");
  if (!isRegularFile(recordsDbPath)) return false;
  let db: DatabaseSync | undefined;
  try {
    db = new DatabaseSync(recordsDbPath, { readOnly: true });
    const row = db.prepare("SELECT 1 AS ok FROM records WHERE type = 'app/listing' LIMIT 1").get();
    return row !== undefined;
  } catch {
    return false;
  } finally {
    try {
      db?.close();
    } catch {}
  }
}

export async function loadInstalledAppSchema(
  appName: string,
  options: { readonly dir?: string; readonly city?: string; readonly local?: boolean } = {},
): Promise<AppSchemaEntry | undefined> {
  const trimmed = appName.trim();
  if (trimmed === "") return undefined;
  const dataDir = resolve(options.dir && options.dir.trim() !== "" ? options.dir.trim() : defaultDataDir());
  if (!hasMarketplaceStateOnDisk(dataDir)) return undefined;
  const runtime = await startCommandRuntime({
    profile: "cli",
    dir: dataDir,
    ...(options.city !== undefined ? { city: options.city } : {}),
    local: options.local ?? true,
    confirmPolicy: "deny",
  });
  try {
    const cmds = await runtime.commandsOf(trimmed);
    if (!cmds) return undefined;
    const apps = runtime.app.ctx.get("apps");
    const tpRes = apps?.resolveThirdPartyApp(trimmed);
    const metaApp = tpRes && "app" in tpRes && tpRes.app ? tpRes.app : undefined;
    const descriptors = commandDescriptorsOf(cmds);
    const isBlocked = tpRes?.kind === "disabled" || tpRes?.kind === "needs_approval" || tpRes?.kind === "ambiguous";
    const resolvedDescriptors: CommandDescriptorMap =
      isBlocked && Object.keys(descriptors).length === 0
        ? new Proxy(descriptors, {
            get(obj, prop, receiver) {
              if (typeof prop === "string" && !Object.hasOwn(obj, prop) && /^[a-z][a-zA-Z0-9-]{0,31}$/.test(prop)) {
                return { doc: "Blocked command.", effect: "read", args: { type: "map" } } satisfies CommandDescriptor;
              }
              return Reflect.get(obj, prop, receiver);
            },
          })
        : descriptors;
    return {
      app: trimmed,
      group: "market",
      title: metaApp?.title ?? trimmed,
      summary: metaApp ? `${metaApp.title} (${metaApp.version})` : trimmed,
      commands: resolvedDescriptors,
      tools: commandToolsJsonSchema(trimmed, descriptors),
    };
  } finally {
    await runtime.dispose({ flush: false });
  }
}
