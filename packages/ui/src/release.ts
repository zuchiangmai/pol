import {
  type ClientModuleLoaderTarget,
  comboReference,
  createClientModuleSystem,
  DocumentStyles,
  ReleaseChangeGate,
  type WebBootGraph,
  type WebBootRelease,
} from "@deepseek-ai/dsh-client-modules/client";
import type { ModuleTable } from "@pol/boot";

declare global {
  interface Window {
    __ModuleLoader__?: ClientModuleLoaderTarget;
  }
}

type Exports = Record<string, unknown>;
type Platform = Record<string, () => Promise<{ default: Record<string, Exports> }>>;
type FileAction = "open" | "install" | "uninstall";

/** Payload sent to the Service Worker to verify, cache, and pin an updated dynamic plugin. */
export interface PluginUpdatePayload {
  readonly name: string;
  readonly rev: string;
  readonly modules: Readonly<Record<string, readonly string[]>>;
  readonly files: Readonly<Record<string, string>>;
  readonly lazy: readonly string[];
  readonly descriptor?: unknown;
}

/** Input accepted by `createPageRelease().applyPlugin` to hot-swap or add a plugin at runtime. */
export interface ApplyPluginInput {
  readonly name: string;
  readonly rev: string;
  readonly entries: Readonly<Record<string, string>>;
  readonly integrity: Readonly<Record<string, string>>;
  readonly external?: Readonly<Record<string, readonly string[]>>;
  readonly modules?: Readonly<Record<string, readonly string[]>>;
  readonly lazy?: readonly string[];
  readonly descriptor?: unknown;
}

export interface PageFiles {
  readonly entries: Record<string, string>;
  readonly integrity: Record<string, string>;
  readonly platform?: Platform;
  readonly specifiers?: Record<string, () => Promise<Exports>>;
  readonly external?: Record<string, readonly string[]>;
  readonly load?: (url: string, integrity: string) => Promise<void>;
  readonly save: (action: FileAction, ids: string[]) => Promise<void>;
  readonly updatePlugin?: (payload: PluginUpdatePayload) => Promise<void>;
  readonly failed?: (ids: string[]) => void;
}

function script(url: string, integrity: string): Promise<void> {
  return new Promise((resolve, reject) => {
    const element = document.createElement("script");
    element.src = url;
    element.integrity = integrity;
    element.onload = () => {
      element.remove();
      resolve();
    };
    element.onerror = () => {
      element.remove();
      reject(new Error(`Could not load ${url}`));
    };
    document.head.append(element);
  });
}

function resolveBundleUrl(reference: string, liveEntries: ReadonlyMap<string, string>): string {
  const revMatch = /[?&]rev=([^&#]+)/.exec(reference);
  const rev = revMatch?.[1] ? decodeURIComponent(revMatch[1]) : undefined;
  const clean = reference.replace("/??", "/").split(/[?&]/, 1)[0] ?? "";
  const pluginMatch = /^\/assets\/plugins\/(@pol-(?:market|view)\/.+)$/.exec(clean);
  if (pluginMatch?.[1] && rev) return `/assets/plugins/${rev}/${pluginMatch[1]}`;
  if (pluginMatch?.[1]) {
    const entryMatch = /^(@pol-(?:market|view)\/[a-z0-9-]+)\/client\.js$/.exec(pluginMatch[1]);
    if (entryMatch?.[1]) {
      const direct = liveEntries.get(entryMatch[1]);
      if (direct) return direct;
    }
  }
  return clean;
}

function modulesForPlugin(input: ApplyPluginInput): Record<string, readonly string[]> {
  if (input.modules) {
    return Object.fromEntries(Object.entries(input.modules).map(([id, paths]) => [id, [...paths]]));
  }
  const out: Record<string, string[]> = {};
  const lazy = input.lazy ?? [];
  for (const [id, entry] of Object.entries(input.entries)) {
    const extra = lazy.filter((path) => path.includes(`/${id}/`));
    out[id] = [...new Set([entry, ...extra])];
  }
  return out;
}

export function createPageRelease(release: WebBootRelease, files: PageFiles) {
  const gate = new ReleaseChangeGate(release);
  const boot: WebBootGraph = { release, rev: release.commit || release.version, entries: [], batches: [] };
  const modules: Record<string, () => Promise<unknown>> = {};
  const shared = new Set<string>();
  const liveEntries = new Map<string, string>(Object.entries(files.entries));
  const liveIntegrity = new Map<string, string>(Object.entries(files.integrity));
  const liveExternal = new Map<string, readonly string[]>(Object.entries(files.external ?? {}).map(([id, specs]) => [id, [...specs]]));
  const bootIds = new Set<string>();
  const loadedDynamic = new Set<string>();

  const idsOf = (name: string) => [`@pol-market/${name}`, `@pol-view/${name}`];

  const loadFile = async (url: string): Promise<void> => {
    const integrity = liveIntegrity.get(url);
    if (!integrity) throw new Error(`Unknown release file ${url}`);
    await (files.load ?? script)(url, integrity);
  };

  const ensureShared = async (id: string): Promise<void> => {
    const legacyLoader = files.platform?.[id];
    if (legacyLoader) {
      const platform = await legacyLoader();
      if (!platform) throw new Error(`Missing platform for ${id}`);
      for (const [specifier, exports] of Object.entries(platform.default)) {
        if (shared.has(specifier)) continue;
        target.load({ id: specifier, factory: () => exports });
        shared.add(specifier);
      }
      return;
    }
    if (!files.specifiers) throw new Error(`Missing platform for ${id}`);
    const needed = (liveExternal.get(id) ?? []).filter((spec) => !shared.has(spec));
    const resolved = await Promise.all(
      needed.map(async (spec) => {
        const loader = files.specifiers?.[spec];
        if (!loader) throw new Error(`Missing platform specifier ${spec} for ${id}`);
        return [spec, await loader()] as const;
      }),
    );
    for (const [spec, exports] of resolved) {
      if (shared.has(spec)) continue;
      target.load({ id: spec, factory: () => exports });
      shared.add(spec);
    }
  };

  const registerModule = (id: string): void => {
    const name = id.slice(id.indexOf("/") + 1);
    const key = id.startsWith("@pol-view/") ? `@pol-market/${name}/client` : id;
    modules[key] = async () => {
      await Promise.all([files.save("open", [id]), ensureShared(id)]);
      if (!bootIds.has(id) && !loadedDynamic.has(id)) {
        const entry = liveEntries.get(id);
        if (!entry) throw new Error(`Missing release entry for ${id}`);
        await loadFile(entry);
        loadedDynamic.add(id);
      }
      return system.import(id);
    };
  };

  const initialIds = files.platform ? Object.keys(files.platform) : Object.keys(files.entries);
  for (const id of initialIds) {
    const entry = liveEntries.get(id);
    const rev = entry?.split("/")[3];
    if (!rev || entry !== `/assets/plugins/${rev}/${id}/client.js` || !/^@pol-(market|view)\/[a-z0-9-]+$/.test(id))
      throw new Error(`Invalid release entry for ${id}`);
    const url = `/assets/plugins/${comboReference([id], rev).slice("plugins/".length)}`;
    boot.entries.push({ id, rev, url });
    boot.batches.push({ phase: "application", url, rev, entries: [id] });
    bootIds.add(id);
    registerModule(id);
  }

  const target: ClientModuleLoaderTarget = {
    mode: "queue",
    pendingQueue: [],
    load(entry) {
      this.pendingQueue.push(entry);
    },
    create(options) {
      return createClientModuleSystem(this, { id: "@deepseek-ai/dsh-client-modules", exports: {} }, options);
    },
  };
  const system = target.create({
    boot,
    staticModules: [],
    async loadBundle(reference) {
      const url = resolveBundleUrl(reference, liveEntries);
      await loadFile(url);
    },
  });
  window.__ModuleLoader__ = target;
  const styles = new DocumentStyles(document.head, system);
  styles.mount();

  const applyPlugin = async (input: ApplyPluginInput): Promise<void> => {
    await files.updatePlugin?.({
      name: input.name,
      rev: input.rev,
      modules: modulesForPlugin(input),
      files: { ...input.integrity },
      lazy: [...(input.lazy ?? [])],
      ...(input.descriptor !== undefined ? { descriptor: input.descriptor } : {}),
    });
    for (const [path, digest] of Object.entries(input.integrity)) {
      liveIntegrity.set(path, digest);
    }
    for (const [id, entry] of Object.entries(input.entries)) {
      liveEntries.set(id, entry);
      const ext = input.external?.[id];
      if (ext) liveExternal.set(id, [...ext]);
      if (bootIds.has(id)) {
        system.invalidate(id, input.rev);
      } else {
        loadedDynamic.delete(id);
        system.invalidate(id, input.rev);
        registerModule(id);
      }
    }
  };

  const software = {
    async prefetch(name: string) {
      const ids = idsOf(name).filter((id) => bootIds.has(id) || liveEntries.has(id));
      await files.save("install", ids);
      await Promise.all(
        ids.map(async (id) => {
          if (bootIds.has(id)) {
            await system.prefetch(id);
          } else if (!loadedDynamic.has(id)) {
            const entry = liveEntries.get(id);
            if (entry) {
              await loadFile(entry);
              loadedDynamic.add(id);
            }
          }
        }),
      );
    },
    async remove(name: string) {
      const ids = idsOf(name).filter((id) => bootIds.has(id) || liveEntries.has(id));
      await files.save("uninstall", ids);
      for (const id of ids) {
        loadedDynamic.delete(id);
        system.invalidate(id);
      }
    },
    failed: (name: string) => files.failed?.(idsOf(name)),
  };
  modules["@pol/apps/files"] = async () => software;
  return {
    ...software,
    applyPlugin,
    modules: modules satisfies ModuleTable,
    accepts: (served: WebBootRelease) => gate.observe(served),
    async dispose() {
      if (window.__ModuleLoader__ === target) delete window.__ModuleLoader__;
      styles.dispose();
      await system.dispose();
    },
  };
}
