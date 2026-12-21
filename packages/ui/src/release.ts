import {
  type ClientModuleLoaderTarget,
  comboReference,
  createClientModuleSystem,
  ReleaseChangeGate,
  type WebBootGraph,
  type WebBootRelease,
} from "@deepseek-ai/dsh-client-modules/client";
import type { ModuleTable } from "@pol/boot";

interface PageRelease {
  readonly modules: ModuleTable;
  readonly accepts: (served: WebBootRelease) => boolean;
  readonly dispose: () => Promise<void>;
}

function isNamespace(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

export function createPageRelease(
  source: ModuleTable,
  identify: (name: string) => string | undefined,
  release: WebBootRelease,
  paths?: unknown,
): PageRelease {
  const gate = new ReleaseChangeGate(release);
  const rev = release.commit || release.version;
  const boot: WebBootGraph = { release, rev, entries: [], batches: [] };
  const byUrl = new Map<string, { id: string; load: () => Promise<unknown> }>();
  const modules = { ...source };
  for (const [name, load] of Object.entries(source)) {
    const id = identify(name);
    if (id === undefined) continue;
    const url = paths === undefined ? comboReference([id], rev) : isNamespace(paths) && paths[id];
    if (typeof url !== "string" || !url || byUrl.has(url)) throw new Error(`Invalid release entry for ${id}`);
    byUrl.set(url, { id, load });
    boot.entries.push({ id, url, rev });
    boot.batches.push({ phase: "application", url, rev, entries: [id] });
    modules[name] = () => system.import(id);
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
    async loadBundle(url) {
      const entry = byUrl.get(url);
      if (!entry) throw new Error(`Unregistered bundle ${url}`);
      const exports = await entry.load();
      if (!isNamespace(exports)) throw new Error(`Invalid module exports for ${entry.id}`);
      target.load({ id: entry.id, factory: () => exports });
    },
  });
  return {
    modules,
    accepts: (served) => gate.observe(served),
    dispose: () => system.dispose(),
  };
}
