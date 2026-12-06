import { type Component, Context, Fiber, Service } from "cordis";

/** The members of a service that app plugins may use. */
export const appSurface: unique symbol = Symbol.for("pol.appSurface");

export interface AppFacing {
  readonly [appSurface]: readonly string[];
}

export class SandboxError extends Error {
  override name = "SandboxError";
}

const VERBS: ReadonlySet<string> = new Set(["effect", "on", "once", "provide"]);
const DOMAIN_NAME = /^domain\.[a-z][a-z0-9-]*(?:\.[a-z0-9-]+)*$/;

/**
 * The events an app plugin may listen to: those the app contract names (`AppContext.on`, @pol/contract app.ts).
 * `services/changed` hands out only the name of a city service that came or went. Other events are news of the
 * device, not only Cordis's `internal/*` (Fibers and Contexts): `store/batch` hands out every record header past the
 * `keys.types` grant, `data/changed` names the data spaces, and `registration/recovery-key` asks its listeners for
 * the person's recovery key. An event joins here only when what it hands out is meant for every app; what one app
 * needs reaches it from a service's `appSurface`, under its grants.
 */
export const APP_EVENTS: ReadonlySet<string> = new Set<string>(["services/changed"]);

function safeEventVerb(
  ctx: Context,
  verb: "on" | "once",
  events: ReadonlySet<string>,
): (event: unknown, listener: unknown) => () => boolean {
  return (event, listener) => {
    if (typeof event !== "string" || !events.has(event)) {
      throw new SandboxError(`event ${String(event)} is not offered to apps`);
    }
    if (typeof listener !== "function") {
      throw new SandboxError(`${verb} expects a listener function`);
    }
    const wrapped = (...args: unknown[]): unknown => {
      for (const arg of args) checked(arg, event);
      return Reflect.apply(listener as (...a: unknown[]) => unknown, undefined, args);
    };
    const subscribe = Reflect.get(ctx, verb, ctx) as (name: string, fn: (...a: unknown[]) => unknown) => () => boolean;
    const off = Reflect.apply(subscribe, ctx, [event, wrapped]);
    return () => Boolean(off());
  };
}

/**
 * What an app plugin's `apply` receives instead of its ctx; `optional` are the services it may do without, `events`
 * the events it may listen to (apps get `APP_EVENTS`; another set is for tests of the listener wrapping).
 */
export function facade(
  ctx: Context,
  optional: readonly string[] = [],
  events: ReadonlySet<string> = APP_EVENTS,
  modelName?: string,
): Context {
  const declared = new Set([...Object.keys(ctx.fiber.inject), ...optional]);
  const providedModels = new Set<string>();
  const view = new Proxy(Object.create(null) as object, {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      if (prop === "effect") {
        return (fn: unknown, name?: unknown) => {
          if (typeof fn !== "function") throw new SandboxError("effect expects a function");
          const dispose = ctx.effect(
            () => {
              const cleanup: unknown = Reflect.apply(fn as () => unknown, undefined, []);
              if (typeof cleanup !== "function") return () => {};
              return () => {
                Reflect.apply(cleanup as () => unknown, undefined, []);
              };
            },
            typeof name === "string" ? name : undefined,
          );
          return () => {
            dispose();
          };
        };
      }
      if (prop === "on" || prop === "once") return safeEventVerb(ctx, prop, events);
      if (prop === "provide") {
        return (name: unknown, surface: unknown) => {
          if (typeof name === "string" && name.startsWith("model.")) {
            if (!modelName) {
              throw new SandboxError("only pol's own apps hand a model to the page");
            }
            const expected = `model.${modelName}`;
            if (name !== expected) {
              throw new SandboxError(`${modelName} may only provide ${expected} (got ${name})`);
            }
            if (!isModelSurface(surface)) {
              throw new SandboxError(`${name} must be a Model with sources`);
            }
            if (providedModels.has(name)) {
              throw new SandboxError(`${modelName} provides ${name} already`);
            }
            providedModels.add(name);
            const dispose = ctx.provide(name, wrapModelSurface(name, surface));
            const clear = ctx.effect(
              () => () => {
                providedModels.delete(name);
              },
              `facade.${name}`,
            );
            return () => {
              providedModels.delete(name);
              clear();
              dispose();
            };
          }
          if (typeof name !== "string" || !DOMAIN_NAME.test(name)) {
            throw new SandboxError(`apps may only provide model.<ownName> or domain.<name> services (got ${String(name)})`);
          }
          const dispose = ctx.provide(name, domainSurface(name, surface));
          return () => {
            dispose();
          };
        };
      }
      if (!declared.has(prop)) throw new SandboxError(`${ctx.fiber.name} did not inject ${prop}`);
      return surfaceOf(ctx.get(prop), prop);
    },
    set(_target, prop) {
      throw new SandboxError(`ctx is read-only; cannot set ${String(prop)}`);
    },
    defineProperty(_target, prop) {
      throw new SandboxError(`ctx is read-only; cannot define ${String(prop)}`);
    },
    deleteProperty(_target, prop) {
      throw new SandboxError(`ctx is read-only; cannot delete ${String(prop)}`);
    },
    getPrototypeOf() {
      return null;
    },
    getOwnPropertyDescriptor() {
      return undefined;
    },
    ownKeys() {
      return [];
    },
    has(_target, prop) {
      return typeof prop === "string" && (VERBS.has(prop) || declared.has(prop));
    },
  });
  return view as Context;
}

function surfaceOf(service: unknown, name: string): unknown {
  if (service === undefined) return undefined;
  if (service === null || typeof service !== "object") return service;
  const allowed = new Set(isAppFacing(service) ? service[appSurface] : []);
  return new Proxy(Object.create(null) as object, {
    get(_target, prop) {
      if (typeof prop !== "string" || !allowed.has(prop)) {
        throw new SandboxError(`service ${name} does not offer ${String(prop)} to apps`);
      }
      const value: unknown = Reflect.get(service, prop, service);
      if (typeof value !== "function") return checked(value, name);
      return (...args: unknown[]) => {
        const out: unknown = Reflect.apply(value, service, args);
        return out instanceof Promise ? out.then((v: unknown) => checked(v, name)) : checked(out, name);
      };
    },
    set(_target, prop) {
      throw new SandboxError(`service ${name} is read-only; cannot set ${String(prop)}`);
    },
    defineProperty(_target, prop) {
      throw new SandboxError(`service ${name} is read-only; cannot define ${String(prop)}`);
    },
    deleteProperty(_target, prop) {
      throw new SandboxError(`service ${name} is read-only; cannot delete ${String(prop)}`);
    },
    getPrototypeOf() {
      return null;
    },
    getOwnPropertyDescriptor() {
      return undefined;
    },
    ownKeys() {
      return [];
    },
    has(_target, prop) {
      return typeof prop === "string" && allowed.has(prop);
    },
  });
}

function isAppFacing(value: object): value is AppFacing {
  return Array.isArray((value as Partial<AppFacing>)[appSurface]);
}

function isSourceLike(value: unknown): boolean {
  if (value === null || typeof value !== "object") return false;
  const candidate = value as { getSnapshot?: unknown; subscribe?: unknown };
  return typeof candidate.getSnapshot === "function" && typeof candidate.subscribe === "function";
}

function isMapFieldLike(value: unknown): boolean {
  return value !== null && typeof value === "object" && !Array.isArray(value) && (value as { type?: unknown }).type === "map";
}

function isCommandSpecLike(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const spec = value as {
    doc?: unknown;
    effect?: unknown;
    args?: unknown;
    ret?: unknown;
    errs?: unknown;
    confirm?: unknown;
    run?: unknown;
  };
  if (typeof spec.doc !== "string") return false;
  if (spec.effect !== "read" && spec.effect !== "write") return false;
  if (!isMapFieldLike(spec.args)) return false;
  if (spec.ret !== undefined && !isMapFieldLike(spec.ret)) return false;
  if (
    spec.errs !== undefined &&
    (spec.errs === null ||
      typeof spec.errs !== "object" ||
      Array.isArray(spec.errs) ||
      !Object.values(spec.errs).every((v) => typeof v === "string"))
  ) {
    return false;
  }
  if (spec.confirm !== undefined && typeof spec.confirm !== "boolean" && typeof spec.confirm !== "function") return false;
  return typeof spec.run === "function";
}

function isCommandMapSurface(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  return Object.values(value).every(isCommandSpecLike);
}

function isModelSurface(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  checked(value, "model");
  const { sources, tile, commands } = value as { sources?: unknown; tile?: unknown; commands?: unknown };
  if (sources === null || typeof sources !== "object" || Array.isArray(sources)) return false;
  return (
    Object.values(sources).every(isSourceLike) &&
    (tile === undefined || isSourceLike(tile)) &&
    (commands === undefined || isCommandMapSurface(commands))
  );
}

function checkedDeep(value: unknown, name: string, seen = new WeakSet<object>()): unknown {
  checked(value, name);
  if (value === null || typeof value !== "object" || ArrayBuffer.isView(value)) return value;
  if (seen.has(value)) return value;
  seen.add(value);
  if (Array.isArray(value)) {
    for (const item of value) checkedDeep(item, name, seen);
    return value;
  }
  if (value instanceof Map) {
    for (const [k, v] of value) {
      checkedDeep(k, name, seen);
      checkedDeep(v, name, seen);
    }
    return value;
  }
  if (value instanceof Set) {
    for (const item of value) checkedDeep(item, name, seen);
    return value;
  }
  for (const member of Object.values(value)) checkedDeep(member, name, seen);
  return value;
}

function wrapCommandMap(name: string, commands: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [cmdName, rawSpec] of Object.entries(commands)) {
    const spec = rawSpec as {
      readonly doc: string;
      readonly effect: string;
      readonly args: object;
      readonly ret?: object;
      readonly errs?: Record<string, string>;
      readonly confirm?: boolean | ((...a: unknown[]) => unknown);
      readonly run: (...a: unknown[]) => unknown;
    };
    const label = `${name}.commands.${cmdName}`;
    checkedDeep(spec.args, label);
    if (spec.ret !== undefined) checkedDeep(spec.ret, label);
    const wrappedConfirm =
      typeof spec.confirm === "function"
        ? (args: unknown) => {
            checkedDeep(args, label);
            return checkedDeep(Reflect.apply(spec.confirm as (a: unknown) => unknown, spec, [args]), label);
          }
        : spec.confirm;
    out[cmdName] = Object.freeze({
      doc: spec.doc,
      effect: spec.effect,
      args: spec.args,
      ...(spec.ret !== undefined ? { ret: spec.ret } : {}),
      ...(spec.errs !== undefined ? { errs: spec.errs } : {}),
      ...(wrappedConfirm !== undefined ? { confirm: wrappedConfirm } : {}),
      async run(args: unknown, env?: unknown) {
        checkedDeep(args, label);
        const res: unknown = await Reflect.apply(spec.run, spec, env === undefined ? [args] : [args, env]);
        return checkedDeep(res, label);
      },
    });
  }
  return Object.freeze(out);
}

function wrapModelSurface(name: string, surface: unknown): unknown {
  const obj = surface as { commands?: unknown };
  if (obj.commands === undefined) return surface;
  const wrappedCommands = wrapCommandMap(name, obj.commands as Record<string, unknown>);
  return Object.defineProperties(Object.create(Object.getPrototypeOf(surface) as object | null), {
    ...Object.getOwnPropertyDescriptors(surface),
    commands: { value: wrappedCommands, enumerable: true, configurable: false, writable: false },
  });
}

function isReadOnlySource(value: unknown): boolean {
  if (value === null || typeof value !== "object" || "set" in value) return false;
  return isSourceLike(value);
}

function domainSurface(name: string, surface: unknown): object {
  if (surface === null || typeof surface !== "object" || Array.isArray(surface)) {
    throw new SandboxError(`${name} must be an object`);
  }
  checked(surface, name);
  if (isAppFacing(surface)) return surface;
  if (isReadOnlySource(surface)) {
    const src = surface as { getSnapshot(): unknown; subscribe(fn: () => void): () => void };
    checked(src.getSnapshot(), name);
    return Object.freeze({
      getSnapshot: () => src.getSnapshot(),
      subscribe: (fn: () => void) => src.subscribe(fn),
      [appSurface]: Object.freeze(["getSnapshot", "subscribe"]),
    });
  }
  const keys = Object.keys(surface);
  for (const key of keys) {
    const member: unknown = (surface as Record<string, unknown>)[key];
    if (!isReadOnlySource(member)) {
      throw new SandboxError(`service ${name} member ${key} must be a read-only Source`);
    }
    checked((member as { getSnapshot(): unknown }).getSnapshot(), name);
  }
  return Object.freeze({
    ...(surface as Record<string, unknown>),
    [appSurface]: Object.freeze(keys),
  });
}

function checked(value: unknown, name: string): unknown {
  if (value instanceof Context) throw new SandboxError(`service ${name} returned a Context`);
  if (value instanceof Fiber) throw new SandboxError(`service ${name} returned a Fiber`);
  if (value instanceof Service) throw new SandboxError(`service ${name} returned a Service`);
  if (typeof CryptoKey !== "undefined" && value instanceof CryptoKey) throw new SandboxError(`service ${name} returned a CryptoKey`);
  return value;
}

type AppPlugin = Component.Object;
type Declared = Pick<Component.Base, "inject" | "Config">;

/** Wraps an app plugin so its `apply` sees the facade. Services are kernel code: an app may not be one. */
export function guarded(component: unknown, name: string, options: { readonly allowModel?: boolean } = {}): AppPlugin {
  const modelName = options.allowModel === false ? undefined : name;
  if (typeof component === "function") {
    if (component.prototype instanceof Service) throw new SandboxError(`${name} is a service; app plugins are functions or objects`);
    const fn = component as Component.Function;
    const { optional, ...rest } = declared(fn, name);
    return { ...rest, name, apply: (ctx: Context, config: unknown) => fn(facade(ctx, optional, APP_EVENTS, modelName), config) };
  }
  if (component !== null && typeof component === "object" && typeof (component as AppPlugin).apply === "function") {
    const object = component as AppPlugin;
    const { optional, ...rest } = declared(object, name);
    return { ...rest, name, apply: (ctx: Context, config: unknown) => object.apply(facade(ctx, optional, APP_EVENTS, modelName), config) };
  }
  throw new SandboxError(`${name} does not export a plugin`);
}

function declared(source: Declared, name: string): Declared & { optional: readonly string[] } {
  const inject: unknown = source.inject;
  const split = inject !== null && typeof inject === "object" && !Array.isArray(inject) && ("required" in inject || "optional" in inject);
  const names = (value: unknown, which: string): string[] => {
    if (value === undefined) return [];
    if (!Array.isArray(value) || !value.every((item) => typeof item === "string")) {
      throw new SandboxError(`${name}: inject.${which} is not a list of service names`);
    }
    return [...value];
  };
  return {
    ...(split
      ? { inject: names((inject as { required?: unknown }).required, "required") }
      : source.inject === undefined
        ? {}
        : { inject: source.inject }),
    ...(source.Config === undefined ? {} : { Config: source.Config }),
    optional: split ? names((inject as { optional?: unknown }).optional, "optional") : [],
  };
}
