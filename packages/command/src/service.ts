import {
  chmodSync,
  closeSync,
  constants,
  fchmodSync,
  lstatSync,
  mkdirSync,
  openSync,
  readFileSync,
  unwatchFile,
  watchFile,
  writeFileSync,
} from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import {
  articleReceipt,
  articleTarget,
  type CommandProgressEvent,
  type CommandRunContext,
  editionProgress,
  isRecapReceipt,
  verifyEditions,
} from "@pol/app-kit";
import type { AppStatus, AppsService } from "@pol/apps";
import type { PolLoader } from "@pol/boot";
import { field, fields } from "@pol/boot/config";
import { appSurface, inspectBundleInWorker, type WorkerCommandDescriptor } from "@pol/boot/sandbox";
import { readCityLocal } from "@pol/contract/city";
import { decodeHeld } from "@pol/contract/identity";
import { boardAccess, codeCid, isCityBoard, marketOf } from "@pol/contract/market";
import {
  type ActionError,
  type ActionOutcome,
  actionErrorOf,
  type CommandDescriptor,
  type CommandDescriptorMap,
  type CommandEnv,
  type CommandMap,
  type CommandSpec,
  commandDescriptorOf,
  commandDescriptorsOf,
  type IdempotencyEntry,
  type IdempotencyStore,
  isCommandMap,
  type MapFieldDescription,
} from "@pol/contract/outcome";
import type { RecordQuery } from "@pol/contract/records";
import type {} from "@pol/device";
import type {} from "@pol/device/node-storage";
import { Cid, decode, sha256, toHex, utf8, type Value, valueProblem } from "@pol/zu";
import { type Context, Service } from "cordis";
import { buildToolSchemas } from "./args.ts";
import { settingsMetadata } from "./catalog-format.ts";
import type { CliToolEntry } from "./cli-tools.ts";
import { cliAppsFile } from "./config-store.ts";
import { hasMarketplaceStateOnDisk, isRegularFile, localCity, type ResolvedCityInfo, readSavedCity } from "./disk-discovery.ts";
import type { ScopedPass } from "./pass.ts";
import type { AppSchemaEntry, CommandCatalog } from "./types.ts";

export { hasMarketplaceStateOnDisk, type ResolvedCityInfo, readSavedCity };

declare module "cordis" {
  interface Context {
    commands: CommandService;
    commandCatalog: CommandCatalog;
  }
}

interface IdentityMirror {
  readonly syncFromDisk?: () => Promise<void>;
}

interface NamesMirror {
  readonly didOfHandle?: (handle: string) => string | undefined;
}

interface GardenMirror {
  readonly find?: (handle: string) => Promise<string | undefined>;
}

export interface CommandServiceConfig {
  readonly dir: string;
  readonly city: string;
  readonly origin?: string;
  readonly local: boolean;
  readonly target: string;
  readonly syncTimeoutMs: number;
}

/** Options passed to `CommandService.dispatchEnv` for idempotency, cancellation, pass credentials, and progress streaming. */
export interface DispatchEnvOptions {
  readonly idempotencyKey?: string | undefined;
  readonly signal?: AbortSignal | undefined;
  readonly emit?: ((event: CommandProgressEvent) => void) | undefined;
  readonly pass?: ScopedPass | undefined;
}

/** Outcome of `CommandService.settleReads`. */
export interface RuntimeSyncResult {
  readonly settled: boolean;
  readonly offline: boolean;
}

/** Outcome of `CommandService.flushOutbox`. */
export interface RuntimeFlushResult {
  readonly pending: number;
  readonly flushed: boolean;
  readonly offline: boolean;
}

const CITY_CONFIGURED_ROWS = ["app-passport", "app-workshop", "app-push"] as const;
const INSPECTED_COMMANDS_CACHE = new Map<string, CommandDescriptorMap>();

/** Resolves the default XDG data directory for `pol`. */
export function defaultDataDir(env: Readonly<Record<string, string | undefined>> = process.env): string {
  const xdg = env.XDG_DATA_HOME?.trim();
  const base = xdg && xdg !== "" ? xdg : join(homedir(), ".local", "share");
  return join(base, "pol");
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value) || Cid.isCid(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function rosterStamp(path: string) {
  const stat = lstatSync(path, { throwIfNoEntry: false, bigint: true });
  return stat?.isFile() ? `${stat.ino}:${stat.mtimeNs}:${stat.size}` : "";
}

function equalBytes(a: Uint8Array | undefined, b: Uint8Array | undefined): boolean {
  if (a === b) return true;
  if (!a || !b || a.length !== b.length) return false;
  for (let i = 0; i < a.length; i++) {
    if (a[i] !== b[i]) return false;
  }
  return true;
}

function decodeCurrentDid(raw: Uint8Array | undefined): string | undefined {
  if (!raw) return undefined;
  try {
    const value = decode(raw);
    return typeof value === "string" && value !== "" ? value : undefined;
  } catch {
    return undefined;
  }
}

/** Resolves `--city`, `POL_CITY`, or `cli-city.json` into a `{ did, label, origin }` descriptor. */
export async function resolveCityOption(
  rawCity: string | undefined,
  dataDir: string,
  local: boolean,
  options: { readonly useEnv?: boolean } = {},
): Promise<ResolvedCityInfo> {
  const envCity = options.useEnv === false ? "" : (process.env.POL_CITY?.trim() ?? "");
  const candidate = rawCity?.trim() || envCity || "";
  if (!local && (candidate.startsWith("http://") || candidate.startsWith("https://"))) {
    const origin = new URL(candidate).origin;
    try {
      const res = await fetch(`${origin}/.well-known/pol-city`, {
        signal: AbortSignal.timeout(3_000),
        redirect: "error",
        credentials: "omit",
      });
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
  return localCity(candidate, dataDir);
}

function schemaOfCliTool(entry: CliToolEntry): AppSchemaEntry | undefined {
  if (!entry.commands || Object.keys(entry.commands).length === 0) return undefined;
  const commands = commandDescriptorsOf(entry.commands);
  return {
    app: entry.name,
    group: "system",
    title: entry.title ?? entry.name,
    summary: entry.summary,
    commands,
    tools: buildToolSchemas(entry.name, commands),
  };
}

function modelCommandsOf(value: unknown): CommandMap | undefined {
  if (value === null || typeof value !== "object" || !("sources" in value) || !("commands" in value)) return undefined;
  const cmds = (value as { readonly commands?: unknown }).commands;
  return isCommandMap(cmds) ? cmds : undefined;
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
  if (value instanceof Uint8Array) return `bytes:${value.byteLength}:${toHex(sha256(value))}`;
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

function hashInstalledInput(input: Readonly<Record<string, unknown>>): string {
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

function isFinalizedOutcome(outcome: ActionOutcome<unknown>): boolean {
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

function getUntyped<T>(ctx: Context, name: string): T | undefined {
  const getter: unknown = Reflect.get(ctx, "get");
  if (typeof getter !== "function") return undefined;
  return Reflect.apply(getter, ctx, [name, false]) as T | undefined;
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

export class CommandService extends Service {
  static readonly inject = ["loader"];
  static readonly about = {
    title: "Commands",
    summary: "Headless command discovery, marketplace worker bridge, and sync barriers",
    version: "0.1.0",
  };
  static readonly Config = fields<CommandServiceConfig>({
    dir: field.string(""),
    city: field.string(""),
    origin: field.string(""),
    local: field.boolean(false),
    target: field.string(""),
    syncTimeoutMs: field.integer(1, 600_000, 3_500),
  });

  readonly dataDir: string;
  readonly local: boolean;
  private readonly config: CommandServiceConfig;
  private resolvedCityDid = "";
  private remoteOrigin: string | undefined;
  private initializing = false;
  private disposed = false;
  private readonly activated = new Map<string, CommandMap>();
  private readonly lastKnownDescriptors = new Map<string, CommandDescriptorMap>();
  private readonly resolvedHandles = new Map<string, string>();
  private fallbackIdemStore = createMemoryIdempotencyStore();
  private readonly inFlightIdem = new Map<string, Promise<void>>();
  private readonly listingSummaries = new Map<string, string>();
  private persistedRoster: string | undefined;
  private rosterStamp = "";
  private lastEnvSaved: { readonly did: string | undefined; readonly bytes: Uint8Array | undefined } | undefined;
  private readonly handleResolver: (handle: string) => string | undefined;

  constructor(ctx: Context, config: CommandServiceConfig) {
    super(ctx, "commands");
    this.config = config;
    this.dataDir = resolve(config.dir.trim() !== "" ? config.dir.trim() : (ctx.get("nodeStorage", false)?.dir ?? defaultDataDir()));
    this.local = config.local;
    this.handleResolver = (handle: string): string | undefined =>
      this.resolvedHandles.get(handle) ?? getUntyped<NamesMirror>(this.ctx, "names")?.didOfHandle?.(handle);

    if (!ctx.get("views", false)) {
      ctx.provide("views", {
        [appSurface]: Object.freeze(["register", "fill", "refresh"]),
        register: () => () => undefined,
        fill: () => () => undefined,
        refresh: () => undefined,
      });
    }

    if (config.local) {
      ctx.effect(() => ctx.on("link/fetch", () => Promise.reject(new Error("offline (--local mode)"))), "commands.local-fetch");
    }

    ctx.on("internal/service", (service) => {
      if (service !== "activePod") return;
      this.fallbackIdemStore = createMemoryIdempotencyStore();
      this.activated.clear();
      this.lastKnownDescriptors.clear();
      this.resolvedHandles.clear();
      this.listingSummaries.clear();
      this.persistedRoster = undefined;
      this.rosterStamp = "";
      this.lastEnvSaved = undefined;
    });
    ctx.on("env/changed", () => {
      this.lastEnvSaved = undefined;
    });
    ctx.on("apps/changed", () => {
      this.activated.clear();
      this.persistCliApps();
    });
    ctx.on("apps/chosen", () => {
      this.activated.clear();
      this.persistCliApps();
    });

    ctx.effect(
      () => () => {
        this.disposed = true;
        this.activated.clear();
        this.persistCliApps();
      },
      "commands.dispose",
    );
  }

  private get activeStore() {
    const store = this.ctx.get("store", false);
    if (!store) throw new Error("The active account's record store is unavailable.");
    return store;
  }

  get cityDid(): string {
    return this.resolvedCityDid;
  }

  get targetCity(): string {
    return this.remoteOrigin || this.cityDid;
  }

  matchesTarget(city: string): boolean {
    if (/^https?:\/\//i.test(city)) return URL.canParse(city) && new URL(city).origin === this.remoteOrigin;
    return city === this.cityDid;
  }

  async [Service.init](): Promise<void> {
    this.initializing = true;
    try {
      const loader = this.ctx.loader as PolLoader;
      await this.awaitLoader();
      if (this.disposed) return;

      const appsService = this.ctx.get("apps", false) as AppsService | undefined;
      await this.refreshCliApps();

      const cityInfo = await resolveCityOption(this.config.city, this.dataDir, this.local, { useEnv: false });
      this.remoteOrigin = this.config.origin || cityInfo.origin;
      const bootCityDid = this.ctx.get("city", false)?.now().did ?? "";
      this.resolvedCityDid = cityInfo.did || bootCityDid;

      let inferredFromDisk = false;
      if (this.resolvedCityDid === "") {
        const store = this.activeStore;
        if (typeof store.localQuery === "function") {
          const roles = await store.localQuery({ type: "city/role", limit: 1 }).catch(() => []);
          const found = roles[0]?.header.to;
          if (typeof found === "string" && found !== "") {
            this.resolvedCityDid = found;
            inferredFromDisk = true;
          }
        }
      }
      if (this.resolvedCityDid === "" && appsService) {
        const fromRoster = appsService.installedThirdPartyApps().find((a) => a.city !== "")?.city;
        if (fromRoster) this.resolvedCityDid = fromRoster;
      }

      await this.reconcileTreeRows(loader, cityInfo.label, inferredFromDisk || (cityInfo.did !== "" && bootCityDid !== cityInfo.did));

      if (this.resolvedCityDid !== "") {
        await this.ctx
          .get("city", false)
          ?.refresh()
          .catch(() => undefined);
      }

      await this.syncLocalMarketplaceApps();

      const target = this.config.target.trim();
      if (target !== "") {
        await this.commandsOf(target);
      }
      await this.snapshotEnvSaved();
    } finally {
      this.initializing = false;
    }
  }

  private async reconcileTreeRows(loader: PolLoader, preferredLabel: string, updateCityRows: boolean): Promise<void> {
    if (!this.local && this.remoteOrigin !== undefined) {
      for (const linkRowId of ["link", "host"] as const) {
        const entry = loader.store[linkRowId];
        if (!entry || entry.options.disabled) continue;
        const prev = isPlainRecord(entry.options.config) ? entry.options.config : {};
        if (prev.origin !== this.remoteOrigin) {
          await loader.update(linkRowId, { config: { ...prev, origin: this.remoteOrigin } });
        }
      }
    }

    if (updateCityRows && this.resolvedCityDid !== "") {
      const label = preferredLabel && preferredLabel !== "Polis" ? preferredLabel : this.resolvedCityDid;
      const cityEntry = loader.store.city;
      if (cityEntry && !cityEntry.options.disabled) {
        const prev = isPlainRecord(cityEntry.options.config) ? cityEntry.options.config : {};
        if (prev.city !== this.resolvedCityDid) {
          await loader.update("city", { config: { ...prev, city: this.resolvedCityDid, label } });
        }
      }
      const gardenEntry = loader.store.garden;
      if (gardenEntry && !gardenEntry.options.disabled) {
        const prev = isPlainRecord(gardenEntry.options.config) ? gardenEntry.options.config : {};
        if (prev.city !== this.resolvedCityDid || (this.remoteOrigin !== undefined && prev.origin !== this.remoteOrigin)) {
          await loader.update("garden", {
            config: {
              ...prev,
              city: this.resolvedCityDid,
              label,
              ...(this.remoteOrigin !== undefined ? { origin: this.remoteOrigin } : {}),
            },
          });
        }
      }
      for (const rowId of CITY_CONFIGURED_ROWS) {
        const entry = loader.store[rowId];
        if (entry && !entry.options.disabled) {
          const prev = isPlainRecord(entry.options.config) ? entry.options.config : {};
          if (prev.city !== this.resolvedCityDid) {
            await loader.update(rowId, { config: { ...prev, city: this.resolvedCityDid, label } });
          }
        }
      }
      if (!this.local) {
        const placesEntry = loader.store.places;
        const placesDisabled = !placesEntry || placesEntry.options.disabled === true;
        const syncEntry = loader.store.sync;
        if (syncEntry && !syncEntry.options.disabled) {
          const prev = isPlainRecord(syncEntry.options.config) ? syncEntry.options.config : {};
          const wantSyncCity = placesDisabled ? "" : this.resolvedCityDid;
          if (prev.city !== wantSyncCity) {
            await loader.update("sync", { config: { ...prev, city: wantSyncCity } });
          }
        }
      }
    }

    const identityEntry = loader.store["app-identity"];
    if (identityEntry) {
      const prev = isPlainRecord(identityEntry.options.config) ? identityEntry.options.config : {};
      const wantCity = this.resolvedCityDid !== "" ? this.resolvedCityDid : typeof prev.city === "string" ? prev.city : "";
      const wantLocal = this.local;
      const prevLocal = prev.local === true;
      const prevCity = typeof prev.city === "string" ? prev.city : "";
      if (prevCity !== wantCity || prevLocal !== wantLocal) {
        const upgradeEntry = loader.store.upgrade;
        const restartUpgrade = Boolean(
          !identityEntry.options.disabled && upgradeEntry && !upgradeEntry.options.disabled && prevCity !== wantCity,
        );
        if (restartUpgrade) {
          await loader.update("upgrade", { disabled: true });
        }
        await loader.update("app-identity", {
          config: {
            ...prev,
            city: wantCity,
            local: wantLocal,
          },
        });
        if (restartUpgrade) {
          await loader.update("upgrade", { disabled: false });
        }
      }
    }

    await this.awaitLoader();
  }

  private awaitLoader(): Promise<void> {
    const loader = this.ctx.loader as PolLoader;
    return loader.await(this.initializing ? this.ctx.fiber : undefined);
  }

  private hasRemoteHost(): boolean {
    if (this.local) return false;
    if (this.remoteOrigin !== undefined) return true;
    const linkCfg = (this.ctx.loader as PolLoader).store.link?.options.config;
    return isPlainRecord(linkCfg) && typeof linkCfg.origin === "string" && linkCfg.origin.trim() !== "";
  }

  private get rosterPath(): string | undefined {
    const appsKey = this.ctx.get("activePod", false)?.appsKey;
    return appsKey ? join(this.dataDir, cliAppsFile(appsKey)) : undefined;
  }

  watchCatalog(notify: () => void): () => void {
    let watched: string | undefined;
    const changeFile = (path: string | undefined) => {
      if (path === watched) return;
      if (watched) unwatchFile(watched, notify);
      watched = path;
      if (path) watchFile(path, { persistent: false, interval: 750 }, notify);
    };
    changeFile(this.rosterPath);
    const stopPod = this.ctx.on("internal/service", (key) => {
      if (key !== "activePod") return;
      changeFile(this.rosterPath);
      notify();
    });
    const stopChanges = this.ctx.on("apps/changed", notify);
    const stopChoices = this.ctx.on("apps/chosen", notify);
    return () => {
      changeFile(undefined);
      stopPod();
      stopChanges();
      stopChoices();
    };
  }

  private get retryStore(): IdempotencyStore {
    const scope = this.ctx.get("activePod", false);
    if (!scope?.did) return this.fallbackIdemStore;
    return this.ctx.get("nodeStorage", false)?.idempotencyStore(scope.appsKey) ?? this.fallbackIdemStore;
  }

  private async refreshCliApps(): Promise<void> {
    const apps = this.ctx.get("apps", false) as AppsService | undefined;
    if (!apps) return;
    const path = this.rosterPath;
    if (!path) return;
    const stamp = rosterStamp(path);
    if (stamp === this.rosterStamp) return;
    const text = stamp ? readFileSync(path, "utf8") : undefined;
    if (text === this.persistedRoster) {
      this.rosterStamp = stamp;
      return;
    }
    const previous = apps.installedThirdPartyApps();
    try {
      apps.hydrateRoster(text ?? "{}");
    } catch {
      if (!this.initializing) throw new Error("Couldn’t read installed apps. Try again.");
      return;
    }
    this.persistedRoster = text;
    this.rosterStamp = stamp;
    this.activated.clear();
    const current = new Map(apps.installedThirdPartyApps().map((app) => [app.id, app]));
    for (const before of previous) {
      const after = current.get(before.id);
      if (after?.enabled && !after.waiting && after.listing === before.listing && after.code === before.code) continue;
      this.lastKnownDescriptors.delete(before.id);
      await apps.unmountWorker(before.id);
    }
  }

  private persistCliApps(): void {
    const currentApps = this.ctx.get("apps", false) as AppsService | undefined;
    if (!currentApps) return;
    const cliAppsPath = this.rosterPath;
    if (!cliAppsPath) return;
    const hasThirdParty = currentApps.installedThirdPartyApps().length > 0;
    const hasChoices = Object.keys(currentApps.choices()).length > 0;
    if (!hasThirdParty && !hasChoices && !isRegularFile(cliAppsPath)) return;
    try {
      const next = currentApps.serializeRoster();
      if (next === this.persistedRoster || this.rosterStamp !== rosterStamp(cliAppsPath)) return;
      writePrivateTextFile(cliAppsPath, next);
      this.rosterStamp = rosterStamp(cliAppsPath);
      this.persistedRoster = next;
    } catch {}
  }

  private async syncLocalMarketplaceApps(): Promise<void> {
    const currentApps = this.ctx.get("apps", false) as AppsService | undefined;
    const store = this.activeStore;
    if (!currentApps || typeof store.localQuery !== "function") return;
    let targetCity = this.resolvedCityDid;
    if (targetCity === "") {
      const listingSample = await store.localQuery({ type: "app/listing", limit: 1 }).catch(() => []);
      const candidateCity = listingSample[0]?.header.to;
      if (typeof candidateCity === "string" && candidateCity !== "") {
        targetCity = candidateCity;
        this.resolvedCityDid = candidateCity;
      }
    }
    if (targetCity === "") return;
    const appRecords = await store.localQuery({ to: targetCity, type: "app/*" }).catch(() => []);
    if (appRecords.length === 0) return;
    const cityView = await readCityLocal(store, targetCity).catch(() => undefined);
    if (!cityView) return;
    const market = marketOf(targetCity, appRecords, cityView.state);
    for (const listing of market.listings) {
      if (listing.summary !== "") this.listingSummaries.set(listing.id, listing.summary);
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
  }

  private async warmHandleIfNeeded(ref: string): Promise<void> {
    const trimmed = ref.trim();
    if (!trimmed.startsWith("@") || !trimmed.includes("/")) return;
    const slash = trimmed.indexOf("/");
    const handle = trimmed.slice(1, slash).trim().toLowerCase();
    if (handle === "" || this.resolvedHandles.has(handle)) return;
    const fromNames = getUntyped<NamesMirror>(this.ctx, "names")?.didOfHandle?.(handle);
    if (fromNames) {
      this.resolvedHandles.set(handle, fromNames);
      return;
    }
    const store = this.activeStore;
    if (typeof store.localQuery === "function") {
      const records = await store
        .localQuery({ ...(this.resolvedCityDid !== "" ? { to: this.resolvedCityDid } : {}), type: "garden/name", key: handle })
        .catch(() => []);
      const valid = [...records].filter((r) => r.body !== undefined).sort((a, b) => Number(a.header.at) - Number(b.header.at));
      const holder = valid[0]?.header.by;
      if (typeof holder === "string" && holder !== "") {
        this.resolvedHandles.set(handle, holder);
        return;
      }
    }
    if (!this.local) {
      const found = await getUntyped<GardenMirror>(this.ctx, "garden")
        ?.find?.(handle)
        .catch(() => undefined);
      if (found) this.resolvedHandles.set(handle, found);
    }
  }

  private wrapInstalledCommands(installed: AppStatus, commands: CommandMap): CommandMap {
    this.lastKnownDescriptors.set(installed.id, commandDescriptorsOf(commands));
    const scope = this.ctx.get("activePod", false)?.appsKey;
    const out: Record<string, CommandSpec> = {};
    for (const [cmdName, desc] of Object.entries(commands)) {
      const current = () => {
        if (this.disposed || this.ctx.get("activePod", false)?.appsKey !== scope) return false;
        const apps = this.ctx.get("apps", false) as AppsService | undefined;
        const selected = apps?.resolveThirdPartyApp(installed.id);
        return (
          selected?.kind === "ok" &&
          selected.app.listing === installed.listing &&
          modelCommandsOf(apps?.modelOf(installed.id))?.[cmdName] === desc
        );
      };
      const spec: CommandSpec = Object.freeze({
        ...desc,
        run: async (rawArgs: Record<string, unknown>, env?: CommandEnv): Promise<ActionOutcome<unknown>> => {
          if (!current()) return missingAppOutcome(installed.name);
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

          const executeOnce = async (): Promise<ActionOutcome<unknown>> => {
            if (!current()) return missingAppOutcome(installed.name);
            try {
              return await desc.run(candidate, { app: installed.id, signal: env?.signal, now: env?.now });
            } catch (error) {
              return { ok: false, error: actionErrorOf(error) };
            }
          };

          const rawKey = desc.effect === "write" ? env?.idempotencyKey?.trim() : undefined;
          const idemKey = rawKey && rawKey.length > 0 ? rawKey : undefined;
          if (!idemKey) {
            return executeOnce();
          }
          const idemStore = env?.idempotencyStore ?? this.retryStore;
          const idemAppKey = installed.id;
          const flightKey = `${this.ctx.get("activePod", false)?.appsKey ?? ""}\0${idemAppKey}\0${cmdName}\0${idemKey}`;
          while (this.inFlightIdem.has(flightKey)) {
            await this.inFlightIdem.get(flightKey);
          }
          let releaseFlight!: () => void;
          const gate = new Promise<void>((resolveGate) => {
            releaseFlight = resolveGate;
          });
          this.inFlightIdem.set(flightKey, gate);
          try {
            const requestHash = hashInstalledInput(candidate);
            const existing = await idemStore.get(idemAppKey, cmdName, idemKey);
            if (!current()) return missingAppOutcome(installed.name);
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
            if (current() && isFinalizedOutcome(outcome)) {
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
            if (this.inFlightIdem.get(flightKey) === gate) this.inFlightIdem.delete(flightKey);
            releaseFlight();
          }
        },
      });
      out[cmdName] = spec;
    }
    return Object.freeze(out);
  }

  async commandsOf(appName: string): Promise<CommandMap | undefined> {
    await this.refreshCliApps();
    const cliToolCmds = this.ctx.get("cliTools", false)?.get(appName)?.commands;
    if (cliToolCmds) return cliToolCmds;

    if (isCityBoard(appName) && !boardAccess(this.ctx.get("city", false)?.now())) return undefined;
    const cached = this.activated.get(appName);
    if (cached) return cached;

    const existing = modelCommandsOf(getUntyped(this.ctx, `model.${appName}`));
    if (existing) {
      this.activated.set(appName, existing);
      return existing;
    }

    const loader = this.ctx.loader as PolLoader;
    const rowId = loader.store[`app-${appName}`] ? `app-${appName}` : loader.store[appName] ? appName : undefined;
    if (rowId !== undefined) {
      const entry = loader.store[rowId];
      let wokeAny = false;
      if (appName === "upgrade" && loader.store["app-identity"]?.options.disabled === true) {
        await loader.update("app-identity", { disabled: false });
        wokeAny = true;
      }
      if (entry?.options.disabled === true) {
        await loader.update(rowId, { disabled: false });
        wokeAny = true;
      }
      if (wokeAny) {
        await this.awaitLoader();
      }
      const cmds = modelCommandsOf(getUntyped(this.ctx, `model.${appName}`));
      if (cmds) {
        this.activated.set(appName, cmds);
        return cmds;
      }
    }

    const apps = this.ctx.get("apps", false) as AppsService | undefined;
    if (!apps) return undefined;
    await this.warmHandleIfNeeded(appName);
    await this.syncLocalMarketplaceApps();
    const status = await apps.activateTarget(appName, {
      withClient: false,
      city: this.resolvedCityDid,
      handleResolver: this.handleResolver,
    });
    if (status && status.publisher === "pol") {
      if (status.error !== undefined) return undefined;
      const cmds = modelCommandsOf(getUntyped(this.ctx, `model.${status.name}`));
      if (cmds) this.activated.set(appName, cmds);
      return cmds;
    }
    const tpRes = apps.resolveThirdPartyApp(appName, this.handleResolver);
    if (tpRes.kind === "disabled") {
      const descriptors = this.lastKnownDescriptors.get(tpRes.app.id) ?? (await inspectStaticWorkerDescriptors(tpRes.app.code));
      return buildBlockedCommandMap(descriptors, {
        code: "forbidden",
        retryable: false,
        messageKey: `App "${tpRes.app.name}" is disabled.`,
        nextStep: `Run "pol workshop enable --app ${tpRes.app.id}" to enable it first.`,
      });
    }
    if (tpRes.kind === "needs_approval") {
      const descriptors = this.lastKnownDescriptors.get(tpRes.app.id) ?? (await inspectStaticWorkerDescriptors(tpRes.app.code));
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
    const commands = modelCommandsOf(apps.modelOf(status.id));
    if (!commands || Object.keys(commands).length === 0) return undefined;
    return this.wrapInstalledCommands(status, commands);
  }

  dispatchEnv(appName: string, idempotencyKeyOrOptions?: string | DispatchEnvOptions): CommandRunContext {
    const opts: DispatchEnvOptions =
      typeof idempotencyKeyOrOptions === "string" ? { idempotencyKey: idempotencyKeyOrOptions } : (idempotencyKeyOrOptions ?? {});
    const trimmed = opts.idempotencyKey?.trim();
    const hasKey = trimmed !== undefined && trimmed !== "";
    const store = hasKey && !isCityBoard(appName) ? this.retryStore : undefined;
    const idempotencyStore: IdempotencyStore | undefined = store && {
      get: (app, command, key) => store.get(app, command, key),
      set: (record) => store.set(record),
    };
    const clock = this.ctx.get("clock", false);
    const env: CommandRunContext & { readonly pass?: ScopedPass } = {
      app: appName,
      ...(hasKey ? { idempotencyKey: trimmed } : {}),
      ...(idempotencyStore ? { idempotencyStore } : {}),
      ...(clock ? { now: () => clock.now() } : {}),
      ...(opts.signal !== undefined ? { signal: opts.signal } : {}),
      ...(opts.emit !== undefined ? { emit: opts.emit } : {}),
      ...(opts.pass !== undefined ? { pass: opts.pass } : {}),
    };
    return env;
  }

  peekCommandDescriptor(appName: string, cmdName: string): CommandDescriptor | undefined {
    if (isCityBoard(appName) && !boardAccess(this.ctx.get("city", false)?.now())) return undefined;
    const cliTool = this.ctx.get("cliTools", false)?.get(appName)?.commands?.[cmdName];
    if (cliTool) return commandDescriptorOf(cliTool);

    const cached = this.activated.get(appName)?.[cmdName];
    if (cached) return commandDescriptorOf(cached);

    const existing = modelCommandsOf(getUntyped(this.ctx, `model.${appName}`))?.[cmdName];
    if (existing) return commandDescriptorOf(existing);

    const apps = this.ctx.get("apps", false) as AppsService | undefined;
    if (!apps) return undefined;
    const tpRes = apps.resolveThirdPartyApp(appName, this.handleResolver);
    if (tpRes.kind !== "ok") return undefined;
    const mounted = modelCommandsOf(apps.modelOf(tpRes.app.id))?.[cmdName];
    if (mounted) return commandDescriptorOf(mounted);
    return this.lastKnownDescriptors.get(tpRes.app.id)?.[cmdName];
  }

  private async snapshotEnvSaved(): Promise<void> {
    const keys = this.ctx.get("keys", false);
    const did = keys?.did();
    if (!did) {
      this.lastEnvSaved = { did: undefined, bytes: undefined };
      return;
    }
    const kv = keys?.keyring();
    if (!kv) {
      this.lastEnvSaved = { did, bytes: undefined };
      return;
    }
    try {
      const saved = await kv.get(`services:${did}`);
      if (this.ctx.get("keys", false)?.did() === did) {
        this.lastEnvSaved = { did, bytes: saved ? saved.slice() : undefined };
      }
    } catch {
      this.lastEnvSaved = undefined;
    }
  }

  async needsCatchUp(): Promise<boolean> {
    if (this.ctx.get("podSession", false) && !this.ctx.get("activePod", false)) return true;
    const store = this.ctx.get("store", false);
    if (!store) return true;

    const keys = this.ctx.get("keys", false);
    const loadedDid = keys?.did();
    const kv = keys?.keyring();
    if (kv) {
      let diskDid: string | undefined;
      try {
        const current = decodeCurrentDid(await kv.get("current"));
        if (current !== undefined) {
          const rawHeld = await kv.get(`account:${current}`);
          diskDid = rawHeld ? decodeHeld(rawHeld)?.did : undefined;
        }
      } catch {
        return true;
      }
      if (diskDid !== loadedDid) return true;
      if (loadedDid !== undefined && this.ctx.get("env", false)) {
        if (!this.lastEnvSaved || this.lastEnvSaved.did !== loadedDid) return true;
        try {
          const saved = await kv.get(`services:${loadedDid}`);
          if (!equalBytes(saved, this.lastEnvSaved.bytes)) return true;
        } catch {
          return true;
        }
      }
    } else if (getUntyped<IdentityMirror>(this.ctx, "identity") && loadedDid !== undefined) {
      return true;
    }

    const path = this.rosterPath;
    if (path && rosterStamp(path) !== this.rosterStamp) return true;

    if (typeof store.currentWatermark === "function" && typeof store.deltaSince === "function") {
      try {
        if (typeof store.ready === "function") await store.ready();
        const wm = store.currentWatermark();
        const delta = await store.deltaSince(wm.seq);
        if (delta) {
          const epochChanged = wm.epoch !== undefined && delta.dbEpoch !== wm.epoch;
          if (epochChanged || delta.gap || delta.currentSeq > wm.seq) return true;
        }
      } catch {
        return true;
      }
    }

    return false;
  }

  async catchUp(): Promise<number> {
    const identity = getUntyped<IdentityMirror>(this.ctx, "identity");
    await identity?.syncFromDisk?.();
    await this.ctx.get("podSession", false)?.settle();
    const store = this.activeStore;
    const caughtUp = typeof store.catchUpExternal === "function" ? await store.catchUpExternal() : 0;
    await this.ctx
      .get("env", false)
      ?.syncFromDisk()
      .catch(() => undefined);
    await this.snapshotEnvSaved();
    await this.refreshCliApps();
    if (caughtUp > 0) {
      if (this.resolvedCityDid !== "") {
        await this.ctx
          .get("city", false)
          ?.refresh()
          .catch(() => undefined);
      }
      await this.ctx
        .get("projections", false)
        ?.drainPendingFolds?.()
        .catch(() => undefined);
    }
    return caughtUp;
  }

  async settleReads(settleOptions?: { readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<RuntimeSyncResult> {
    if (this.local || !this.hasRemoteHost()) return { settled: true, offline: false };
    const sync = this.ctx.get("sync", false);
    if (!sync || typeof sync.settleReads !== "function") return { settled: true, offline: false };
    const queries: RecordQuery[] = [];
    const projections = this.ctx.get("projections", false);
    if (projections && typeof projections.registeredReads === "function") {
      for (const q of projections.registeredReads()) queries.push(q);
    }
    if (this.resolvedCityDid !== "") {
      queries.push({ to: this.resolvedCityDid, type: "city/*" });
    }
    const result = await sync
      .settleReads({
        queries,
        timeoutMs: settleOptions?.timeoutMs ?? this.config.syncTimeoutMs,
        ...(settleOptions?.signal !== undefined ? { signal: settleOptions.signal } : {}),
      })
      .catch(() => ({ settled: false, offline: true }));
    if (this.resolvedCityDid !== "") {
      await this.ctx
        .get("city", false)
        ?.refresh()
        .catch(() => undefined);
    }
    await projections?.drainPendingFolds?.().catch(() => undefined);
    return result;
  }

  async flushOutbox(flushOptions?: { readonly timeoutMs?: number; readonly signal?: AbortSignal }): Promise<RuntimeFlushResult> {
    const files = this.ctx.get("files", false);
    await files?.ready();
    const sync = this.ctx.get("sync", false);
    if (this.local || !this.hasRemoteHost() || !sync || typeof sync.flushOutbox !== "function") {
      const pending = this.activeStore.pending().length + (files?.pending().length ?? 0);
      return { pending, flushed: pending === 0, offline: this.local || !this.hasRemoteHost() };
    }
    const recOutcome = await sync
      .flushOutbox({
        timeoutMs: flushOptions?.timeoutMs ?? this.config.syncTimeoutMs,
        ...(flushOptions?.signal !== undefined ? { signal: flushOptions.signal } : {}),
      })
      .catch(() => {
        const pending = this.activeStore.pending().length;
        return { pending, flushed: pending === 0, offline: true };
      });
    if (files && files.pending().length > 0) {
      const leftFiles = recOutcome.offline
        ? files.pending().length
        : await files
            .flush({
              ...(flushOptions?.timeoutMs !== undefined ? { timeoutMs: flushOptions.timeoutMs } : {}),
              ...(flushOptions?.signal !== undefined ? { signal: flushOptions.signal } : {}),
            })
            .catch(() => files.pending().length);
      const totalPending = recOutcome.pending + leftFiles;
      return { pending: totalPending, flushed: totalPending === 0, offline: recOutcome.offline };
    }
    return recOutcome;
  }

  async settlePublication(outcome: ActionOutcome<unknown>, signal?: AbortSignal): Promise<ActionOutcome<unknown>> {
    if (!outcome.ok || !isPlainRecord(outcome.data)) return outcome;
    const data = outcome.data;
    const batch = isRecapReceipt(data);
    const hasEditions = isPlainRecord(data.delivery) && "editions" in data.delivery;
    const adoption = "keys" in data || "standalone" in data;
    const hasPublication = "delivery" in data || "pending" in data || "href" in data || "lang" in data;
    if (!batch && (hasEditions || (adoption && hasPublication) || ("editions" in data && "delivery" in data))) {
      return { ok: false, error: { code: "invalid", retryable: false, messageKey: "Invalid Recap delivery receipt." } };
    }
    if (!batch && !articleReceipt.is(data)) return outcome;
    const targets = batch ? data.delivery.editions : [articleTarget(data)];
    const saved = { ...data.delivery, state: data.delivery.failed.length ? "failed" : "saved" };
    const origin = this.remoteOrigin;
    const link = this.ctx.get("link", false);
    const sync = this.ctx.get("sync", false);
    const files = this.ctx.get("files", false);
    if (this.local || !origin || !this.cityDid || link?.origin !== origin || sync?.link.origin !== origin || !files) {
      return { ok: true, data: { ...data, pending: true, delivery: saved } };
    }
    const result = await this.flushOutbox({ ...(signal ? { signal } : {}) }).catch(() => undefined);
    const { progress, canVerify } = await editionProgress(files, targets, !result?.flushed || result.offline);
    const delivery = { ...data.delivery, ...progress };
    if (!canVerify) return { ok: true, data: { ...data, pending: true, delivery } };
    const timeout = AbortSignal.timeout(this.config.syncTimeoutMs);
    const budget = signal ? AbortSignal.any([timeout, signal]) : timeout;
    const options: RequestInit = {
      cache: "no-store",
      credentials: "omit",
      redirect: "manual",
      signal: budget,
    };
    const verified = await verifyEditions(
      targets,
      async (path) => {
        let response = await link.fetch(origin + path, options);
        if (response.status === 301 || response.status === 302) {
          const dest = response.headers.get("location");
          await response.body?.cancel();
          if (budget.aborted || !dest || !/^\/archive\/b\/[\w-]+(?:\?article=[\w-]+)?$/.test(dest)) return;
          response = await link.fetch(origin + dest, options);
        }
        if (response.status === 200 && response.headers.get("content-type")?.startsWith("text/html")) return response.text();
        await response.body?.cancel();
      },
      budget,
    );
    if (!verified) return { ok: true, data: { ...data, pending: true, delivery } };
    return { ok: true, data: { ...data, pending: false, delivery: { ...delivery, state: "verified", waiting: [], failed: [] } } };
  }

  async schemas(): Promise<readonly AppSchemaEntry[]> {
    await this.refreshCliApps();
    const catalog = this.ctx.get("commandCatalog", false);
    const catalogBase = catalog ? await catalog.loadAllAppSchemas() : [];
    const cliTools = this.ctx.get("cliTools", false);
    const cliToolSchemas: AppSchemaEntry[] = [];
    if (cliTools) {
      const seen = new Set(catalogBase.map((entry) => entry.app));
      for (const tool of cliTools.list()) {
        if (seen.has(tool.name)) continue;
        const schema = schemaOfCliTool(tool);
        if (schema) {
          seen.add(tool.name);
          cliToolSchemas.push(schema);
        }
      }
    }
    const base = cliToolSchemas.length > 0 ? [...catalogBase, ...cliToolSchemas] : catalogBase;
    const currentApps = this.ctx.get("apps", false) as AppsService | undefined;
    if (!currentApps) return base;
    await this.syncLocalMarketplaceApps();
    const thirdParty = currentApps
      .installedThirdPartyApps()
      .filter((item) => item.enabled !== false && item.waiting === undefined && (item.code !== "" || currentApps.hasModuleFor(item.id)));
    if (thirdParty.length === 0) return base;
    const dynamicEntries: AppSchemaEntry[] = [];
    const firstPartyNames = new Set(base.map((entry) => entry.app));
    for (const tp of thirdParty) {
      const sameNameCount = thirdParty.filter((x) => x.name === tp.name).length;
      const exposedApp = !firstPartyNames.has(tp.name) && !currentApps.isReservedAppName(tp.name) && sameNameCount === 1 ? tp.name : tp.id;
      let descriptors: CommandDescriptorMap = {};
      const mounted = modelCommandsOf(currentApps.modelOf(tp.id));
      if (mounted) {
        descriptors = commandDescriptorsOf(mounted);
      } else {
        const pinned = currentApps.hasModuleFor(tp.id);
        if (!pinned) descriptors = await inspectStaticWorkerDescriptors(tp.code);
        if (pinned || (Object.keys(descriptors).length === 0 && tp.code.includes("commands"))) {
          const status = await currentApps.activateTarget(tp.id, {
            withClient: false,
            city: this.resolvedCityDid,
            handleResolver: this.handleResolver,
          });
          const commands = status && !status.error && modelCommandsOf(currentApps.modelOf(tp.id));
          if (commands) descriptors = commandDescriptorsOf(commands);
        }
      }
      if (Object.keys(descriptors).length === 0) continue;
      this.lastKnownDescriptors.set(tp.id, descriptors);
      dynamicEntries.push({
        app: exposedApp,
        installed: { id: tp.id, version: tp.version, listing: tp.listing },
        group: "market",
        title: tp.title,
        summary: this.listingSummaries.get(tp.id) ?? `${tp.title} (${tp.version})`,
        commands: descriptors,
        ...settingsMetadata(descriptors),
        tools: buildToolSchemas(exposedApp, descriptors),
      });
    }
    return dynamicEntries.length > 0 ? [...base, ...dynamicEntries] : base;
  }

  async installedAppSchema(appName: string): Promise<AppSchemaEntry | undefined> {
    const trimmed = appName.trim();
    if (trimmed === "") return undefined;
    const cliTool = this.ctx.get("cliTools", false)?.get(trimmed);
    if (cliTool) {
      const toolSchema = schemaOfCliTool(cliTool);
      if (toolSchema) return toolSchema;
    }
    const cmds = await this.commandsOf(trimmed);
    if (!cmds) return undefined;
    const apps = this.ctx.get("apps", false) as AppsService | undefined;
    const tpRes = apps?.resolveThirdPartyApp(trimmed, this.handleResolver);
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
      ...(metaApp ? { installed: { id: metaApp.id, version: metaApp.version, listing: metaApp.listing } } : {}),
      group: "market",
      title: metaApp?.title ?? trimmed,
      summary: metaApp ? `${metaApp.title} (${metaApp.version})` : trimmed,
      commands: resolvedDescriptors,
      ...settingsMetadata(resolvedDescriptors),
      tools: buildToolSchemas(trimmed, descriptors),
    };
  }

  async flush(): Promise<void> {
    if (!this.local && this.hasRemoteHost()) {
      await this.flushOutbox().catch(() => undefined);
    }
    await this.ctx
      .get("projections", false)
      ?.flushSnapshots?.()
      .catch(() => undefined);
    await this.ctx
      .get("nodeStorage", false)
      ?.flush()
      .catch(() => undefined);
    this.persistCliApps();
  }
}

export default CommandService;
