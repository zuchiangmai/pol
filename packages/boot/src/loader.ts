import { Group } from "@cordisjs/group";
import { isRawValue, Spec, type SpecConfig, type SpecHost, validateSpecConfig } from "@cordisjs/spec";
import { Context, CordisError, type Fiber, Service } from "cordis";
import { ConfigError, type Row, validateRow } from "./rows.ts";

declare module "cordis" {
  interface Context {
    loader: PolLoader;
  }
}

const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:\/[\w.-]+)*$/;

const isGroupName = (name: string): boolean => name === "group" || name === "@cordisjs/group";

/** Where each package's code comes from, for a tree without Node's module resolution. */
export type ModuleTable = Readonly<Record<string, () => Promise<unknown>>>;

export interface PolLoaderConfig {
  readonly modules?: ModuleTable;
}

/**
 * What a plugin that comes with pol says about itself: a module exports
 * `about`, a service class has it as a static field. The workshop's "Installed" view shows it.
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

/** Normalized options exposed on a live `PolEntry`. */
export interface EntryOptions {
  readonly id: string;
  readonly name: string;
  readonly config?: unknown;
  readonly group?: boolean;
  readonly disabled?: boolean;
  readonly inject?: SpecConfig["inject"];
  readonly intercept?: Readonly<Record<string, unknown>> | null;
  readonly isolate?: Readonly<Record<string, true | string>> | null;
}

/** Input accepted by `PolLoader.create`. */
export interface CreateRowInput {
  readonly id?: string;
  readonly name: string;
  readonly config?: unknown;
  readonly group?: boolean;
  readonly disabled?: boolean;
  readonly inject?: SpecConfig["inject"];
  readonly intercept?: Readonly<Record<string, unknown>> | null;
  readonly isolate?: Readonly<Record<string, true | string>> | null;
}

/** Partial row patch accepted by `PolLoader.update`. */
export interface UpdateRowInput {
  readonly config?: unknown;
  readonly disabled?: boolean | null;
  readonly inject?: SpecConfig["inject"];
  readonly intercept?: Readonly<Record<string, unknown>> | null;
  readonly isolate?: Readonly<Record<string, true | string>> | null;
}

function toSpecConfig(row: CreateRowInput & { readonly id: string }): SpecConfig {
  const isGroup = row.group === true || isGroupName(row.name);
  const rawCfg = row.config;
  const config =
    isGroup && Array.isArray(rawCfg)
      ? { __rawValue: rawCfg.map((child) => toSpecConfig(child as CreateRowInput & { readonly id: string })) }
      : rawCfg;
  return {
    id: row.id,
    name: row.name,
    ...(config !== undefined ? { config } : {}),
    ...(typeof row.disabled === "boolean" ? { disabled: row.disabled } : {}),
    ...(row.inject !== undefined ? { inject: row.inject } : {}),
    ...(row.intercept !== undefined ? { intercept: row.intercept as Record<string, unknown> | null } : {}),
    ...(row.isolate !== undefined ? { isolate: row.isolate as Record<string, true | string> | null } : {}),
  };
}

function unwrapGroupRows(config: unknown): unknown {
  if (!isRawValue(config)) return config;
  const inner: unknown = config.__rawValue;
  if (!Array.isArray(inner)) return inner;
  return inner.map((item) => {
    if (item === null || typeof item !== "object" || Array.isArray(item)) return item;
    const rec = item as SpecConfig;
    const group = isGroupName(rec.name);
    return {
      ...rec,
      ...(group ? { group: true } : {}),
      ...(rec.config !== undefined ? { config: unwrapGroupRows(rec.config) } : {}),
    };
  });
}

function ownGroupOf(ctx: Context | undefined): Group | undefined {
  return ctx && Object.hasOwn(ctx, Group.key) ? ctx[Group.key] : undefined;
}

/** Live handle for one `Spec` registered in a `PolLoader` tree. */
export class PolEntry {
  readonly spec: Spec;

  constructor(spec: Spec) {
    this.spec = spec;
  }

  /** Declared options of this row in plain-data form. */
  get options(): EntryOptions {
    const cfg = this.spec.config;
    const group = isGroupName(cfg.name);
    return {
      id: cfg.id ?? "",
      name: cfg.name,
      ...(group ? { group: true } : {}),
      ...(cfg.config !== undefined ? { config: unwrapGroupRows(cfg.config) } : {}),
      ...(typeof cfg.disabled === "boolean" ? { disabled: cfg.disabled } : {}),
      ...(cfg.inject !== undefined ? { inject: cfg.inject } : {}),
      ...(cfg.intercept !== undefined ? { intercept: cfg.intercept } : {}),
      ...(cfg.isolate !== undefined ? { isolate: cfg.isolate } : {}),
    };
  }

  /** Outer dependency fiber when `inject` is non-empty. */
  get outerFiber(): Fiber | undefined {
    return this.spec.outerFiber;
  }

  /** Live inner component fiber, or `undefined` while unloaded. */
  get innerFiber(): Fiber | undefined {
    return this.spec.innerFiber;
  }

  /** Resolved service injection map of this declaration. */
  get inject(): Readonly<Record<string, unknown>> {
    return this.spec.resolvedInject;
  }

  /** Pending realization promise while importing or transitioning, or `undefined` when idle. */
  get _initTask(): Promise<void> | undefined {
    return this.spec.inertia?.then(
      () => undefined,
      () => undefined,
    );
  }

  /** Pending work of this declaration, or `undefined` when idle. */
  get inertia(): Promise<unknown> | undefined {
    return this.spec.inertia;
  }

  /** Waits until all pending work of this declaration has settled, rejecting on failure. */
  settle(): Promise<void> {
    return this.spec.settle();
  }
}

/** In-memory `SpecHost` and root `Group` controller for a `pol` runtime tree. */
export class PolLoader implements SpecHost {
  readonly ctx: Context;
  readonly store: Record<string, PolEntry> = Object.create(null) as Record<string, PolEntry>;
  private readonly modules: ModuleTable | undefined;
  private readonly providers = new Map<string, ModuleProvider>();
  private readonly described = new Map<string, Described>();
  private readonly specs = new Set<Spec>();
  private readonly detaching = new Set<Promise<unknown>>();
  private readonly pendingOps = new Set<Promise<unknown>>();
  private readonly groupRows = new WeakMap<Group, SpecConfig[]>();
  private readonly rootFiber: Fiber<Group>;
  private idCounter = 0;

  constructor(ctx: Context, config: PolLoaderConfig = {}) {
    this.ctx = ctx;
    this.modules = config.modules;
    ctx[Context.root][Spec.hostKey] = this;
    ctx[Spec.hostKey] = this;
    ctx.provide("loader", this);
    this.rootFiber = ctx.use(Group, []);
  }

  async [Service.init](): Promise<void> {
    await this.rootFiber;
    const group = this.rootFiber.ctx[Group.key];
    if (group) this.groupRows.set(group, []);
  }

  /** Registers `spec` when constructed by a `Group`. */
  attach(spec: Spec): void {
    this.specs.add(spec);
    const id = spec.config.id;
    if (id) {
      this.store[id] = new PolEntry(spec);
    }
  }

  /** Tracks `spec` teardown when disposed. */
  detach(spec: Spec, task: Promise<void>): void {
    this.specs.delete(spec);
    const id = spec.config.id;
    if (id && this.store[id]?.spec === spec) {
      delete this.store[id];
    }
    const tracked = task.then(
      () => undefined,
      () => undefined,
    );
    this.detaching.add(tracked);
    void tracked.finally(() => this.detaching.delete(tracked));
  }

  /** Keeps staged group rows in sync when a child component commits config or self-disposes. */
  commit(spec: Spec): void {
    const group = spec.ctx.fiber.parent[Group.key];
    if (!group) return;
    const staged = this.groupRows.get(group);
    if (!staged) return;
    const id = spec.config.id;
    if (!id) return;
    this.groupRows.set(
      group,
      staged.map((item) => (item.id === id ? spec.config : item)),
    );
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

  /** Whether this loader resolves packages exclusively from an explicit `ModuleTable` rather than Node resolution. */
  get hasModuleTable(): boolean {
    return this.modules !== undefined;
  }

  /** What the module a row names says about itself; nothing before it was imported, or for a provider's modules. */
  describe(name: string): Described | undefined {
    return this.described.get(name);
  }

  /** Iterates all currently registered entries in this tree. */
  *entries(): Generator<PolEntry, void, void> {
    for (const entry of Object.values(this.store)) {
      yield entry;
    }
  }

  /** Looks up the entry for `id`, throwing when absent. */
  resolve(id: string): PolEntry {
    const entry = this.store[id];
    if (!entry) throw new Error(`cannot resolve entry ${id}`);
    return entry;
  }

  /** Replaces the root group's declarations with `rows`. */
  async setRows(rows: readonly Row[]): Promise<void> {
    const group = this.requireRootGroup();
    const specs = rows.map((row) => toSpecConfig(row));
    this.groupRows.set(group, specs);
    await this.pushGroupUpdate(group, specs);
  }

  /** Appends a row to `parent` (or the root group) and starts realizing it. */
  async create(input: CreateRowInput, parent: string | null = null): Promise<string> {
    const group = parent ? this.resolveGroup(parent) : this.requireRootGroup();
    const id = input.id && input.id !== "" ? input.id : this.nextId();
    const candidate = { ...input, id };
    const issues = validateRow(candidate, true);
    if (issues.length > 0) {
      throw new ConfigError(`invalid entry options:\n${issues.map((i) => `  - ${i.message}`).join("\n")}`);
    }
    if (this.store[id]) throw new ConfigError(`entry ${id} already exists`);
    const specDecl = toSpecConfig(candidate);
    const staged = this.rowsOfGroup(group);
    const existing = staged.findIndex((item) => item.id === id);
    const next = existing >= 0 ? staged.map((item, i) => (i === existing ? specDecl : item)) : [...staged, specDecl];
    this.groupRows.set(group, next);
    await this.pushGroupUpdate(group, next);
    const created = this.entryAt(id);
    if (created) {
      await created.spec.ctx.fiber;
      if (candidate.group === true || isGroupName(candidate.name)) {
        for (let task = created.spec.inertia; task; task = created.spec.inertia) {
          await task.then(
            () => undefined,
            () => undefined,
          );
        }
      }
    }
    return id;
  }

  /** Applies a partial update to row `id` and waits for that row's transition to settle. */
  async update(id: string, options: UpdateRowInput): Promise<void> {
    const entry = this.resolve(id);
    const base = entry.spec.config;
    const next: SpecConfig = { name: base.name, ...(base.id !== undefined ? { id: base.id } : {}) };
    const rawConfigVal = "config" in options ? options.config : base.config;
    const configVal =
      isGroupName(base.name) && Array.isArray(rawConfigVal)
        ? { __rawValue: rawConfigVal.map((child) => toSpecConfig(child as CreateRowInput & { readonly id: string })) }
        : rawConfigVal;
    if (configVal !== undefined && configVal !== null) next.config = configVal;
    const disabledVal = "disabled" in options ? options.disabled : base.disabled;
    if (disabledVal !== undefined && disabledVal !== null) next.disabled = disabledVal;
    const injectVal = "inject" in options ? options.inject : base.inject;
    if (injectVal !== undefined && injectVal !== null) next.inject = injectVal;
    const interceptVal = "intercept" in options ? options.intercept : base.intercept;
    if (interceptVal !== undefined && interceptVal !== null) next.intercept = interceptVal as Record<string, unknown>;
    const isolateVal = "isolate" in options ? options.isolate : base.isolate;
    if (isolateVal !== undefined && isolateVal !== null) next.isolate = isolateVal as Record<string, true | string>;
    const issues = validateSpecConfig(next);
    if (issues.length > 0) {
      throw new ConfigError(`invalid entry options:\n${issues.map((i) => `  - ${i.message}`).join("\n")}`);
    }
    const parentGroup = entry.spec.ctx.fiber.parent[Group.key];
    if (parentGroup) {
      this.groupRows.set(
        parentGroup,
        this.rowsOfGroup(parentGroup).map((item) => (item.id === id ? next : item)),
      );
    }
    await entry.spec.update(next);
    for (let task = entry.spec.inertia; task; task = entry.spec.inertia) {
      await task.then(
        () => undefined,
        () => undefined,
      );
    }
  }

  /** Removes row `id` from its owning group and begins unloading its subtree. */
  remove(id: string): Promise<void> {
    const entry = this.resolve(id);
    const parentGroup = entry.spec.ctx.fiber.parent[Group.key];
    if (!parentGroup) throw new Error(`entry ${id} has no owning group`);
    this.unregisterSubtree(entry.spec);
    const unload = entry.spec.ctx.fiber.then(
      () => undefined,
      () => undefined,
    );
    this.detaching.add(unload);
    void unload.finally(() => this.detaching.delete(unload));
    const next = this.rowsOfGroup(parentGroup).filter((item) => item.id !== id);
    this.groupRows.set(parentGroup, next);
    return this.pushGroupUpdate(parentGroup, next)
      .then(() => unload)
      .catch(() => undefined);
  }

  /** Waits until all pending group reconciliations, spec imports, transitions, and unloads have settled. */
  async await(): Promise<void> {
    while (true) {
      const tasks: Promise<unknown>[] = [...this.pendingOps, ...this.detaching];
      if (this.rootFiber.inertia) tasks.push(this.rootFiber.inertia);
      for (const spec of this.specs) {
        if (spec.inertia) tasks.push(spec.inertia);
      }
      if (tasks.length === 0) return;
      await Promise.allSettled(tasks);
    }
  }

  /** Resolves and imports module `name` for this tree. */
  async import(name: string): Promise<unknown> {
    if (isGroupName(name)) return Group;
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

  private requireRootGroup(): Group {
    const group = this.rootFiber.ctx[Group.key];
    if (!group) throw new Error("the root group is not active");
    return group;
  }

  private resolveGroup(id: string): Group {
    const entry = this.resolve(id);
    const group = ownGroupOf(entry.innerFiber?.ctx);
    if (!group) throw new Error(`entry ${id} is not an active group`);
    return group;
  }

  private rowsOfGroup(group: Group): SpecConfig[] {
    return this.groupRows.get(group) ?? [...group.config];
  }

  private pushGroupUpdate(group: Group, next: SpecConfig[]): Promise<void> {
    const payload = isRawValue(group.ctx.fiber.config) ? { __rawValue: next } : next;
    const task = group.ctx.fiber.update(payload, true).catch((err: unknown) => {
      if (err instanceof CordisError && err.code === "UPDATE_SUPERSEDED") return;
      throw err;
    });
    this.pendingOps.add(task);
    void task.finally(() => this.pendingOps.delete(task));
    return task;
  }

  private unregisterSubtree(rootSpec: Spec): void {
    const childGroup = ownGroupOf(rootSpec.innerFiber?.ctx);
    if (childGroup) {
      for (const item of this.rowsOfGroup(childGroup)) {
        const sub = item.id ? this.store[item.id] : undefined;
        if (sub) this.unregisterSubtree(sub.spec);
      }
    }
    const id = rootSpec.config.id;
    if (id && this.store[id]?.spec === rootSpec) {
      delete this.store[id];
    }
  }

  private entryAt(id: string): PolEntry | undefined {
    return this.store[id];
  }

  private nextId(): string {
    let candidate = "";
    do {
      this.idCounter += 1;
      candidate = `row-${this.idCounter}`;
    } while (this.store[candidate]);
    return candidate;
  }
}
