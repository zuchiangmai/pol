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

/**
 * What a plugin that comes with pol says about itself: a module exports
 * `about`, a service class has it as a static field. The workshop's 已装 shows it.
 */
export interface About {
  /** Its name, as people say it. */
  readonly title: string;
  /** What it does, in one line. */
  readonly summary: string;
  /** Its package's version. */
  readonly version: string;
  /** Where its page is, when it has one. */
  readonly home?: string;
}

/** What a loaded module says of itself, and the services it injects. */
export interface Described {
  readonly about: About | undefined;
  readonly inject: readonly string[];
}

function describe(value: unknown): Described {
  const from = (value ?? {}) as { about?: Partial<About>; inject?: unknown };
  const a = from.about;
  const about =
    a && typeof a.title === "string" && typeof a.summary === "string" && typeof a.version === "string"
      ? { title: a.title, summary: a.summary, version: a.version, ...(typeof a.home === "string" ? { home: a.home } : {}) }
      : undefined;
  const inject = Array.isArray(from.inject) ? from.inject.filter((x): x is string => typeof x === "string") : [];
  return { about, inject };
}

/** Modules a kernel service supplies under a prefix, such as installed apps under "@app/". */
export type ModuleProvider = (rest: string) => Promise<unknown>;

export class PolLoader extends Loader {
  private readonly modules: ModuleTable | undefined;
  private readonly providers = new Map<string, ModuleProvider>();
  private readonly described = new Map<string, Described>();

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

  /**
   * Whether a row naming `name` has code in this tree's module table. A tree that resolves the Node way has no
   * table and answers false: nothing in it is added by whether a module is there (the roster's interface rows,
   * packages/device apps.ts, are for the page's tree).
   */
  has(name: string): boolean {
    return this.modules !== undefined && Object.hasOwn(this.modules, name);
  }

  /** What the module a row names says about itself; nothing before it was imported, or for a provider's modules. */
  describe(name: string): Described | undefined {
    return this.described.get(name);
  }

  override async import(name: string): Promise<unknown> {
    if (name === "group") return Group;
    if (!PACKAGE_NAME.test(name)) throw new ConfigError(`a row names a package, not ${JSON.stringify(name)}`);
    for (const [prefix, provider] of this.providers) {
      if (name.startsWith(prefix)) return await provider(name.slice(prefix.length));
    }
    const value = await this.load(name);
    this.described.set(name, describe(value));
    return value;
  }

  private async load(name: string): Promise<unknown> {
    if (this.modules) {
      const load = this.modules[name];
      if (!load) throw new ConfigError(`${name} is not in this tree's module table`);
      return await load();
    }
    return await import(name);
  }
}
