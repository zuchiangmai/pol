import { Group } from "@cordisjs/group";
import { isRawValue, Spec, type SpecConfig, type SpecHost } from "@cordisjs/spec";
import { Context, type Fiber, Service } from "cordis";
import { ConfigError, isGroupName, type Row, refuseExpressions, validateRow } from "./rows.ts";

declare module "cordis" {
  interface Context {
    loader: PolLoader;
  }
}

const PACKAGE_NAME = /^(?:@[a-z0-9][\w.-]*\/)?[a-z0-9][\w.-]*(?:\/[\w.-]+)*$/;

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

type SpecRowInput = {
  readonly id: string;
  readonly name: string;
  readonly config?: unknown;
  readonly group?: boolean;
  readonly disabled?: SpecConfig["disabled"];
  readonly inject?: SpecConfig["inject"];
  readonly intercept?: Readonly<Record<string, unknown>> | null;
  readonly isolate?: Readonly<Record<string, true | string>> | null;
};

function toSpecConfig(row: SpecRowInput): SpecConfig {
  const isGroup = row.group === true || isGroupName(row.name);
  const rawCfg = row.config;
  const config = isGroup && Array.isArray(rawCfg) ? { __rawValue: rawCfg.map((child) => toSpecConfig(child as SpecRowInput)) } : rawCfg;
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

const ignore = (): undefined => undefined;

async function drainSpec(spec: Spec): Promise<void> {
  for (let task = spec.inertia; task; task = spec.inertia) {
    await task.then(ignore, ignore);
  }
}

function collectRowIds(
  row: { readonly id?: unknown; readonly name?: unknown; readonly group?: unknown; readonly config?: unknown },
  out = new Set<string>(),
): Set<string> {
  if (typeof row.id === "string" && row.id !== "") out.add(row.id);
  if ((row.group === true || isGroupName(row.name)) && Array.isArray(row.config)) {
    for (const child of row.config) {
      if (child !== null && typeof child === "object" && !Array.isArray(child)) {
        collectRowIds(
          child as { readonly id?: unknown; readonly name?: unknown; readonly group?: unknown; readonly config?: unknown },
          out,
        );
      }
    }
  }
  return out;
}

function collectSpecIds(spec: SpecConfig, out = new Set<string>()): Set<string> {
  if (typeof spec.id === "string" && spec.id !== "") out.add(spec.id);
  if (isGroupName(spec.name)) {
    const inner: unknown = isRawValue(spec.config) ? spec.config.__rawValue : spec.config;
    if (Array.isArray(inner)) {
      for (const child of inner) {
        if (child !== null && typeof child === "object" && !Array.isArray(child)) {
          collectSpecIds(child as SpecConfig, out);
        }
      }
    }
  }
  return out;
}

function removeFromSpecList(rows: readonly SpecConfig[], id: string): { readonly changed: boolean; readonly next: SpecConfig[] } {
  let changed = false;
  const next: SpecConfig[] = [];
  for (const item of rows) {
    if (item.id === id) {
      changed = true;
      continue;
    }
    if (isGroupName(item.name)) {
      const wrapped = isRawValue(item.config);
      const inner: unknown = wrapped ? item.config.__rawValue : item.config;
      if (Array.isArray(inner)) {
        const sub = removeFromSpecList(inner as readonly SpecConfig[], id);
        if (sub.changed) {
          changed = true;
          next.push({
            ...item,
            config: wrapped ? { __rawValue: sub.next } : sub.next,
          });
          continue;
        }
      }
    }
    next.push(item);
  }
  return { changed, next };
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
    return this.spec.inertia?.then(ignore, ignore);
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
    if (spec.ctx.fiber.uid === null) return;
    const id = spec.config.id;
    if (id && this.store[id] && this.store[id].spec !== spec) {
      throw new ConfigError(`entry ${id} already exists`);
    }
    this.specs.add(spec);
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
    const tracked = task.then(ignore, ignore);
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
    const seen = new Set<string>();
    for (const row of rows) {
      refuseExpressions(row, "setRows");
      const issues = validateRow(row, true);
      if (issues.length > 0) {
        throw new ConfigError(`invalid entry options:\n${issues.map((i) => `  - ${i.message}`).join("\n")}`);
      }
      for (const id of collectRowIds(row)) {
        if (seen.has(id)) throw new ConfigError(`entry ${id} already exists`);
        seen.add(id);
      }
    }
    const specs = rows.map((row) => toSpecConfig(row));
    this.groupRows.set(group, specs);
    await this.pushGroupUpdate(group, specs);
  }

  /** Append a row and wait for that declaration's initial import and activation. */
  async create(input: CreateRowInput, parent: string | null = null): Promise<string> {
    const group = parent ? this.resolveGroup(parent) : this.requireRootGroup();
    const id = input.id && input.id !== "" ? input.id : this.nextId();
    const candidate = { ...input, id };
    refuseExpressions(candidate, "create");
    const issues = validateRow(candidate, true);
    if (issues.length > 0) {
      throw new ConfigError(`invalid entry options:\n${issues.map((i) => `  - ${i.message}`).join("\n")}`);
    }
    const existing = this.existingIds();
    for (const cid of collectRowIds(candidate)) {
      if (existing.has(cid)) throw new ConfigError(`entry ${cid} already exists`);
    }
    const specDecl = toSpecConfig(candidate);
    const staged = this.rowsOfGroup(group);
    const next = [...staged, specDecl];
    this.groupRows.set(group, next);
    const updateTask = this.pushGroupUpdate(group, next);
    const pendingFibers = this.specFibersFor(id);
    await updateTask;
    await Promise.all(pendingFibers.map((fiber) => fiber.await().then(ignore, ignore)));
    const created = this.entryAt(id);
    if (created && this.isStagedInGroup(group, id)) {
      await created.spec.ctx.fiber.await();
      await drainSpec(created.spec);
    }
    return id;
  }

  /** Applies a partial update to row `id` and waits for that row's transition to settle. */
  async update(id: string, options: UpdateRowInput): Promise<void> {
    const entry = this.resolve(id);
    refuseExpressions(options, "update");
    const base = entry.spec.config;
    const isGroup = isGroupName(base.name);
    const plainConfig = "config" in options ? options.config : unwrapGroupRows(base.config);
    const disabledVal = "disabled" in options ? options.disabled : base.disabled;
    const injectVal = "inject" in options ? options.inject : base.inject;
    const interceptVal = "intercept" in options ? options.intercept : base.intercept;
    const isolateVal = "isolate" in options ? options.isolate : base.isolate;
    const candidate: SpecRowInput = {
      id: base.id ?? id,
      name: base.name,
      ...(isGroup ? { group: true } : {}),
      ...(plainConfig !== undefined && plainConfig !== null ? { config: plainConfig } : {}),
      ...(disabledVal !== undefined && disabledVal !== null ? { disabled: disabledVal } : {}),
      ...(injectVal !== undefined && injectVal !== null ? { inject: injectVal } : {}),
      ...(interceptVal !== undefined && interceptVal !== null ? { intercept: interceptVal } : {}),
      ...(isolateVal !== undefined && isolateVal !== null ? { isolate: isolateVal } : {}),
    };
    const issues = validateRow(candidate, true);
    if (issues.length > 0) {
      throw new ConfigError(`invalid entry options:\n${issues.map((i) => `  - ${i.message}`).join("\n")}`);
    }
    if (isGroup) {
      const owned = this.subtreeIds(entry.spec);
      const existing = this.existingIds();
      for (const cid of collectRowIds(candidate)) {
        if (cid === id) continue;
        if (existing.has(cid) && !owned.has(cid)) {
          throw new ConfigError(`entry ${cid} already exists`);
        }
      }
    }
    const next = toSpecConfig(candidate);
    if (isGroup) {
      const rawChildren = isRawValue(next.config) ? next.config.__rawValue : next.config;
      const groupCheck = Group.Config["~standard"].validate(rawChildren);
      if ("issues" in groupCheck && groupCheck.issues && groupCheck.issues.length > 0) {
        throw new ConfigError(`invalid entry options:\n${groupCheck.issues.map((i) => `  - ${i.message}`).join("\n")}`);
      }
    }
    const parentGroup = entry.spec.ctx.fiber.parent[Group.key];
    if (parentGroup) {
      this.groupRows.set(
        parentGroup,
        this.rowsOfGroup(parentGroup).map((item) => (item.id === id ? next : item)),
      );
    }
    const ownGroup = ownGroupOf(entry.innerFiber?.ctx);
    if (ownGroup && isRawValue(next.config) && Array.isArray(next.config.__rawValue)) {
      this.groupRows.set(ownGroup, next.config.__rawValue as SpecConfig[]);
    }
    await entry.spec.update(next);
    await drainSpec(entry.spec);
  }

  /** Removes row `id` from its owning group and waits until its subtree finishes unloading. */
  remove(id: string): Promise<void> {
    const entry = this.store[id];
    if (entry) {
      const parentGroup = entry.spec.ctx.fiber.parent[Group.key];
      if (!parentGroup) throw new Error(`entry ${id} has no owning group`);
      const inner = entry.innerFiber;
      const outer = entry.outerFiber;
      this.unregisterSubtree(entry.spec);
      const next = this.rowsOfGroup(parentGroup).filter((item) => item.id !== id);
      this.groupRows.set(parentGroup, next);
      const unload = this.pushGroupUpdate(parentGroup, next)
        .then(() => parentGroup.ctx.fiber.await().then(ignore, ignore))
        .then(() => drainSpec(entry.spec))
        .then(() =>
          Promise.all([
            entry.spec.ctx.fiber.await().then(ignore, ignore),
            outer?.await().then(ignore, ignore),
            inner?.await().then(ignore, ignore),
          ]),
        )
        .then(ignore, ignore);
      this.detaching.add(unload);
      void unload.finally(() => this.detaching.delete(unload));
      return unload;
    }
    const staged = this.findStagedOwner(id);
    if (!staged) throw new Error(`cannot resolve entry ${id}`);
    const { group, next } = staged;
    const pendingFibers = this.specFibersFor(id);
    const pendingSet = new Set(pendingFibers);
    this.groupRows.set(group, next);
    const unload = this.pushGroupUpdate(group, next)
      .then(() => group.ctx.fiber.await().then(ignore, ignore))
      .then(() => Promise.all(pendingFibers.map((fiber) => fiber.await().then(ignore, ignore))))
      .then(() => {
        const attached = this.store[id];
        if (attached && pendingSet.has(attached.spec.ctx.fiber)) {
          this.unregisterSubtree(attached.spec);
          return drainSpec(attached.spec);
        }
      })
      .then(ignore, ignore);
    this.detaching.add(unload);
    void unload.finally(() => this.detaching.delete(unload));
    return unload;
  }

  /** Wait for pending tree work. A component starting inside the tree can exclude its own activation. */
  async await(starting?: Fiber): Promise<void> {
    while (true) {
      const tasks: Promise<unknown>[] = [...this.pendingOps, ...this.detaching];
      if (this.rootFiber.inertia) tasks.push(this.rootFiber.inertia);
      for (const spec of this.specs) {
        if (starting && spec.innerFiber === starting) continue;
        const task = spec.inertia;
        if (task) tasks.push(task);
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
      const load = this.has(name) && this.modules[name];
      if (typeof load !== "function") throw new ConfigError(`${name} is not in this tree's module table`);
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
    const task = group.ctx.fiber.update(payload, true);
    this.pendingOps.add(task);
    const remove = () => this.pendingOps.delete(task);
    void task.then(remove, remove);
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

  private walkGroups(visit: (group: Group, rows: SpecConfig[]) => boolean | undefined): void {
    const root = this.rootFiber.ctx[Group.key];
    if (!root) return;
    const queue: Group[] = [root];
    const seen = new Set<Group>();
    while (queue.length > 0) {
      const group = queue.shift();
      if (!group || seen.has(group)) continue;
      seen.add(group);
      const rows = this.rowsOfGroup(group);
      if (visit(group, rows) === true) return;
      for (const item of rows) {
        if (!item.id) continue;
        const childGroup = ownGroupOf(this.store[item.id]?.innerFiber?.ctx);
        if (childGroup) queue.push(childGroup);
      }
    }
  }

  private existingIds(): Set<string> {
    const ids = new Set<string>(Object.keys(this.store));
    this.walkGroups((_group, rows) => {
      for (const item of rows) collectSpecIds(item, ids);
      return undefined;
    });
    return ids;
  }

  private subtreeIds(rootSpec: Spec, out = new Set<string>()): Set<string> {
    collectSpecIds(rootSpec.config, out);
    const childGroup = ownGroupOf(rootSpec.innerFiber?.ctx);
    if (childGroup) {
      for (const item of this.rowsOfGroup(childGroup)) {
        collectSpecIds(item, out);
        const sub = item.id ? this.store[item.id] : undefined;
        if (sub) this.subtreeIds(sub.spec, out);
      }
    }
    return out;
  }

  private findStagedOwner(id: string): { readonly group: Group; readonly next: SpecConfig[] } | undefined {
    let found: { readonly group: Group; readonly next: SpecConfig[] } | undefined;
    this.walkGroups((group, rows) => {
      const res = removeFromSpecList(rows, id);
      if (res.changed) {
        found = { group, next: res.next };
        return true;
      }
      return undefined;
    });
    return found;
  }

  private isStagedInGroup(group: Group, id: string): boolean {
    return this.rowsOfGroup(group).some((item) => item.id === id);
  }

  private specFibersFor(id: string): Fiber[] {
    const runtime = this.ctx.registry.get(Spec);
    if (!runtime) return [];
    const out: Fiber[] = [];
    for (const fiber of runtime.fibers) {
      const cfg = fiber.rawConfig as SpecConfig | undefined;
      if (cfg?.id === id) out.push(fiber);
    }
    return out;
  }

  private nextId(): string {
    const existing = this.existingIds();
    let candidate = "";
    do {
      this.idCounter += 1;
      candidate = `row-${this.idCounter}`;
    } while (existing.has(candidate));
    return candidate;
  }
}
