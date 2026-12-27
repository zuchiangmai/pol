import { existsSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import type { CommandRunContext } from "@pol/app-kit";
import { type App, boot, compose, type Layer, type ModuleTable, type Patch, type Profile } from "@pol/boot";
import { buildCliModules, readShippedEntries } from "@pol/bundle-cli/modules";
import type { AppSchemaEntry } from "@pol/command";
import { cacheCityResolution } from "@pol/command/config-store";
import {
  type DispatchEnvOptions,
  defaultDataDir,
  hasMarketplaceStateOnDisk,
  type RuntimeFlushResult,
  type RuntimeSyncResult,
  resolveCityOption,
} from "@pol/command/service";
import type { CommandMap } from "@pol/contract/outcome";
import { type ProfileName, profiles } from "@pol/profiles";

const CITY_CONFIGURED_ROWS = ["app-passport", "app-workshop", "app-push"] as const;

export type DeviceNodeProfileName = Extract<ProfileName, "cli" | "mcp" | "daemon">;

export interface RuntimeOptions {
  readonly profile: DeviceNodeProfileName;
  readonly dir?: string;
  readonly city?: string;
  readonly local?: boolean;
  readonly target?: string;
  readonly confirmPolicy?: "prompt" | "deny" | "approve";
  readonly patches?: readonly Layer[];
  readonly extraModules?: ModuleTable;
  readonly syncTimeoutMs?: number;
  readonly explicitDir?: boolean;
}

export interface DeviceRuntimeBoot {
  readonly profile: Profile;
  readonly overlay: Layer;
  readonly modules: ModuleTable;
  readonly dataDir: string;
  readonly cityDid: string;
  readonly local: boolean;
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

function appNameOfRow(rowId: string): string | undefined {
  if (rowId === "upgrade") return "upgrade";
  if (rowId.startsWith("app-")) return rowId.slice(4);
  return undefined;
}

export async function buildDeviceRuntimeBoot(options: RuntimeOptions): Promise<DeviceRuntimeBoot> {
  const hasExplicitDir = options.explicitDir !== false && options.dir !== undefined && options.dir.trim() !== "";
  const dataDir = resolve(hasExplicitDir ? (options.dir?.trim() ?? "") : defaultDataDir());
  const local = options.local === true;
  const target = options.target?.trim() ?? "";
  const marketDistDir = findMarketDistDir();
  const shipped = readShippedEntries(marketDistDir);
  const resolved = await resolveCityOption(options.city, dataDir, local);
  const cityInfo = local && resolved.did ? resolved : cacheCityResolution(dataDir, resolved);
  const hasKeyring = existsSync(join(dataDir, "keys-pol-keys.sqlite"));
  const profile = profiles[options.profile];

  const excluded = new Set<string>();
  if (local || !cityInfo.origin) {
    excluded.add("sync");
    excluded.add("host");
  }
  if (options.profile === "cli" && target !== "") {
    const profileRows = compose(profile.layers).rows;
    const systemApps = new Map<string, string>();
    for (const row of profileRows) {
      const appName = appNameOfRow(row.id);
      if (appName !== undefined) systemApps.set(appName, row.id);
    }
    const isSystemTarget = systemApps.has(target);
    const isCliToolTarget =
      target === "host-demos" ||
      target === "host-agent" ||
      target === "svc" ||
      target === "host" ||
      target === "pass" ||
      target === "plugin" ||
      target === "config" ||
      target === "completion";
    if (!isCliToolTarget) excluded.add("cli-tools");
    const needsMarketServices = !isSystemTarget && !isCliToolTarget && target !== "bulletin";
    const needsIdentity = target === "identity" || target === "upgrade" || hasKeyring;
    const needsPassport = target === "passport" || target === "hall";
    const manifest = shipped.find((entry) => entry.name === target);
    const requestsService = needsMarketServices && (!manifest || manifest.services.length > 0 || (manifest.optional?.length ?? 0) > 0);
    const needsProviders = hasKeyring && (requestsService || target === "hall" || target === "workshop" || target === "push");
    for (const [appName, rowId] of systemApps) {
      if (appName === "identity") {
        if (!needsIdentity) excluded.add(rowId);
      } else if (appName === "passport") {
        if (!needsPassport) excluded.add(rowId);
      } else if (target !== appName && !(appName === "services" && needsProviders)) {
        excluded.add(rowId);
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

  const configuredDir = options.explicitDir === false ? "" : dataDir;
  const patches: Patch[] = [
    ...[...excluded].map((id): Patch => ({ op: "disabled", id, disabled: true })),
    ...(!excluded.has("cli-tools")
      ? ([{ op: "intercept", id: "cli-tools", intercept: { keys: { types: ["cap/grant"] } } }] as Patch[])
      : []),
    ...(configuredDir !== "" ? [{ op: "config" as const, id: "node-storage", config: { dir: configuredDir } }] : []),
    { op: "config", id: "city", config: { city: cityInfo.did, label: cityInfo.label } },
    { op: "config", id: "apps", config: { key: "", target: "", lazy: true, shipped } },
    {
      op: "config",
      id: "commands",
      config: {
        dir: configuredDir,
        city: cityInfo.did,
        origin: cityInfo.origin ?? "",
        local,
        target,
        ...(options.syncTimeoutMs !== undefined ? { syncTimeoutMs: options.syncTimeoutMs } : {}),
      },
    },
  ];
  if (!excluded.has("files")) {
    patches.push({
      op: "config",
      id: "files",
      config: { deliveryOrigin: !local && cityInfo.did ? (cityInfo.origin ?? "") : "" },
    });
  }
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
  if (excluded.has("app-identity")) {
    patches.push({ op: "inject", id: "pod-session", inject: [] });
  } else {
    patches.push({ op: "config", id: "app-identity", config: { city: cityInfo.did, local, registerUpgrade: true } });
  }
  if (hasKeyring && !excluded.has("app-services")) {
    patches.push({ op: "inject", id: "app-services", inject: ["identity"] });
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

  const baseModules = buildCliModules(marketDistDir);
  const modules: ModuleTable = options.extraModules ? { ...baseModules, ...options.extraModules } : baseModules;
  return {
    profile,
    overlay: { source: "pol-cli-runtime", patches },
    modules,
    dataDir,
    cityDid: cityInfo.did,
    local,
  };
}

export async function startCommandRuntime(options: RuntimeOptions): Promise<CommandRuntime> {
  const prepared = await buildDeviceRuntimeBoot(options);
  const overlays: Layer[] = [prepared.overlay];
  if (options.profile === "mcp") {
    overlays.push({
      source: "pol-cli-runtime-mcp-idle",
      patches: [{ op: "config", id: "mcp", config: { autoStart: false } }],
    });
  }
  if (options.patches) overlays.push(...options.patches);
  const app = await boot(prepared.profile, overlays, { modules: prepared.modules });
  const commands = app.ctx.commands;

  return {
    app,
    dataDir: commands.dataDir,
    get cityDid(): string {
      return commands.cityDid;
    },
    local: commands.local,
    commandsOf: (appName) => commands.commandsOf(appName),
    dispatchEnv: (appName, idempotencyKeyOrOptions) => commands.dispatchEnv(appName, idempotencyKeyOrOptions),
    catchUp: () => commands.catchUp(),
    settleReads: (settleOptions) => commands.settleReads(settleOptions),
    flushOutbox: (flushOptions) => commands.flushOutbox(flushOptions),
    schemas: () => commands.schemas(),
    async dispose(disposeOptions?: { readonly flush?: boolean }): Promise<void> {
      if (disposeOptions?.flush !== false) {
        await commands.flush();
      }
      await app.dispose();
    },
  };
}

export async function loadInstalledAppSchema(
  appName: string,
  options: { readonly dir?: string; readonly city?: string; readonly local?: boolean } = {},
): Promise<AppSchemaEntry | undefined> {
  const trimmed = appName.trim();
  if (trimmed === "") return undefined;
  const dataDir = resolve(options.dir && options.dir.trim() !== "" ? options.dir.trim() : defaultDataDir());
  if (!hasMarketplaceStateOnDisk(dataDir, options.city)) return undefined;
  const runtime = await startCommandRuntime({
    profile: "cli",
    dir: dataDir,
    ...(options.city !== undefined ? { city: options.city } : {}),
    local: options.local ?? true,
    confirmPolicy: "deny",
  });
  try {
    return await runtime.app.ctx.commands.installedAppSchema(trimmed);
  } finally {
    await runtime.dispose({ flush: false });
  }
}
