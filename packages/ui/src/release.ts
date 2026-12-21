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

export interface PageFiles {
  readonly entries: Record<string, string>;
  readonly integrity: Record<string, string>;
  readonly platform: Platform;
  readonly load?: (url: string, integrity: string) => Promise<void>;
  readonly save: (action: FileAction, ids: string[]) => Promise<void>;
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

export function createPageRelease(release: WebBootRelease, files: PageFiles) {
  const gate = new ReleaseChangeGate(release);
  const boot: WebBootGraph = { release, rev: release.commit || release.version, entries: [], batches: [] };
  const modules: Record<string, () => Promise<unknown>> = {};
  const shared = new Set<string>();
  const idsOf = (name: string) => [`@pol-market/${name}`, `@pol-view/${name}`];
  for (const id of Object.keys(files.platform)) {
    const entry = files.entries[id];
    const rev = entry?.split("/")[3];
    if (!rev || entry !== `/assets/plugins/${rev}/${id}/client.js` || !/^@pol-(market|view)\/[a-z0-9-]+$/.test(id))
      throw new Error(`Invalid release entry for ${id}`);
    const url = `/assets/plugins/${rev}/${comboReference([id], rev).slice("plugins/".length)}`;
    boot.entries.push({ id, rev, url });
    boot.batches.push({ phase: "application", url, rev, entries: [id] });
    const name = id.slice(id.indexOf("/") + 1);
    const key = id.startsWith("@pol-view/") ? `@pol-market/${name}/client` : id;
    modules[key] = async () => {
      const [, platform] = await Promise.all([files.save("open", [id]), files.platform[id]?.()]);
      if (!platform) throw new Error(`Missing platform for ${id}`);
      for (const [specifier, exports] of Object.entries(platform.default)) {
        if (shared.has(specifier)) continue;
        target.load({ id: specifier, factory: () => exports });
        shared.add(specifier);
      }
      return system.import(id);
    };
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
      const url = reference.replace("/??", "/").split(/[?&]/, 1)[0] ?? "";
      const integrity = files.integrity[url];
      if (!integrity) throw new Error(`Unknown release file ${url}`);
      await (files.load ?? script)(url, integrity);
    },
  });
  window.__ModuleLoader__ = target;
  const styles = new DocumentStyles(document.head, system);
  styles.mount();
  const software = {
    async prefetch(name: string) {
      const ids = idsOf(name);
      await files.save("install", ids);
      await Promise.all(ids.map((id) => system.prefetch(id)));
    },
    async remove(name: string) {
      const ids = idsOf(name);
      await files.save("uninstall", ids);
      for (const id of ids) system.invalidate(id);
    },
    failed: (name: string) => files.failed?.(idsOf(name)),
  };
  modules["@pol/apps/files"] = async () => software;
  return {
    ...software,
    modules: modules satisfies ModuleTable,
    accepts: (served: WebBootRelease) => gate.observe(served),
    async dispose() {
      if (window.__ModuleLoader__ === target) delete window.__ModuleLoader__;
      styles.dispose();
      await system.dispose();
    },
  };
}
