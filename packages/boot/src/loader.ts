// The Cordis loader as pol runs it: rows live in memory (layers are composed
// by rows.ts, never written back), and a row names its code by package name.
// The host resolves names the way Node does (zumind 0131, as dsh does); a
// tree without Node's resolution, such as the device page, hands the loader a
// module table instead, as dsh's client modules do.

import { Group, Loader } from "@cordisjs/loader";
import type { Context } from "cordis";
import { ConfigError } from "./rows.ts";

/** A bare package specifier, with an optional subpath: no file paths, URLs or node: builtins. */
const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:\/[\w.-]+)*$/;

/** Where each package's code comes from, for a tree without Node's module resolution. */
export type ModuleTable = Readonly<Record<string, () => Promise<unknown>>>;

export interface PolLoaderConfig {
  readonly modules?: ModuleTable;
}

/** Modules a kernel service supplies under a prefix, such as installed apps under "@app/". */
export type ModuleProvider = (rest: string) => Promise<unknown>;

export class PolLoader extends Loader {
  private readonly modules: ModuleTable | undefined;
  private readonly providers = new Map<string, ModuleProvider>();

  constructor(ctx: Context, config: PolLoaderConfig = {}) {
    super(ctx, {});
    this.modules = config.modules;
  }

  /** Supplies the modules under `prefix` until the returned function is called; one provider per prefix. */
  provideModules(prefix: string, provider: ModuleProvider): () => void {
    if (this.providers.has(prefix)) throw new ConfigError(`modules under ${prefix} are supplied already`);
    this.providers.set(prefix, provider);
    return () => this.providers.delete(prefix);
  }

  override async import(name: string): Promise<unknown> {
    if (name === "group") return Group;
    if (!PACKAGE_NAME.test(name)) throw new ConfigError(`a row names a package, not ${JSON.stringify(name)}`);
    for (const [prefix, provider] of this.providers) {
      if (name.startsWith(prefix)) return await provider(name.slice(prefix.length));
    }
    if (this.modules) {
      const load = this.modules[name];
      if (!load) throw new ConfigError(`${name} is not in this tree's module table`);
      return await load();
    }
    return await import(name);
  }
}
