import { existsSync, lstatSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { type App, boot, type Layer, type ModuleTable, type Patch, type Profile } from "@pol/boot";
import { SHORT_NAME, type ShippedEntry } from "@pol/contract/market";
import { type ActionOutcome, type CommandEnv, type CommandMap, isCommandMap } from "@pol/contract/outcome";
import { deviceModules as kernelModules } from "@pol/device/modules";
import type { UpgradeService } from "@pol/upgrade/device";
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
}

export interface CommandRuntime {
  readonly app: App;
  readonly dataDir: string;
  readonly cityDid: string;
  readonly local: boolean;
  commandsOf(appName: string): Promise<CommandMap | undefined>;
  dispatchEnv(appName: string, idempotencyKey?: string): CommandEnv;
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
        const res = await fetch(`${origin}/.well-known/pol-city`);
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
    patches.push({ op: "config", id: "sync", config: { city: cityInfo.did } });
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

  if (local) {
    app.ctx.on("link/fetch", () => Promise.reject(new Error("offline (--local mode)")));
  }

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

  if (resolvedCityDid !== "") {
    const city = app.ctx.get("city");
    if (city) {
      await city.refresh().catch(() => undefined);
    }
  }

  const activated = new Map<string, CommandMap>();

  const ensureUpgradeModel = async (): Promise<void> => {
    if (app.ctx.get("model.upgrade")) return;
    const upgrade = app.ctx.get("upgrade") as UpgradeService | undefined;
    if (!upgrade) return;
    const store = app.ctx.get("store");
    const directory = store?.directory ?? "https://plc.zuzalu.ink";
    const { deriveInitialVault, submitOperation } = await import("@pol/zu");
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
    const status = await apps.activateTarget(appName, { withClient: false, city: resolvedCityDid });
    if (!status || status.error !== undefined) return undefined;
    const cmds = modelCommandsOf(app.ctx.get(`model.${status.name}`));
    if (cmds) activated.set(appName, cmds);
    return cmds;
  };

  if (target !== "") {
    await ensureCommands(target);
  }

  return {
    app,
    dataDir,
    cityDid: resolvedCityDid,
    local,
    commandsOf: ensureCommands,
    dispatchEnv(appName: string, idempotencyKey?: string): CommandEnv {
      const trimmed = idempotencyKey?.trim();
      const hasKey = trimmed !== undefined && trimmed !== "";
      const idempotencyStore = hasKey ? app.ctx.get("nodeStorage")?.idempotencyStore() : undefined;
      const clock = app.ctx.get("clock");
      return {
        app: appName,
        ...(hasKey ? { idempotencyKey: trimmed } : {}),
        ...(idempotencyStore ? { idempotencyStore } : {}),
        ...(clock ? { now: () => clock.now() } : {}),
      };
    },
    schemas: () => loadAllAppSchemas(),
    async dispose(disposeOptions?: { readonly flush?: boolean }): Promise<void> {
      if (disposeOptions?.flush !== false) {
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
