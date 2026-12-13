import { Cid } from "@pol/zu";
import { type Component, Context, Fiber, getTraceable, locate, Service } from "cordis";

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
                const result: unknown = Reflect.apply(cleanup as () => unknown, undefined, []);
                if (result instanceof Promise) return result.then(() => undefined);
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
              throw new SandboxError("this plugin cannot provide a page model");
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
          if (modelName && name !== `domain.${modelName}`) {
            throw new SandboxError(`${modelName} may only provide domain.${modelName} (got ${name})`);
          }
          const dispose = ctx.provide(name, domainSurface(name, surface));
          return () => {
            dispose();
          };
        };
      }
      if (!declared.has(prop)) throw new SandboxError(`${ctx.fiber.name} did not inject ${prop}`);
      const service = Object.hasOwn(ctx.fiber.inject, prop) ? getTraceable(ctx, locate(ctx, prop)?.impl?.value) : ctx.get(prop);
      return surfaceOf(service, prop);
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

function serviceMember(value: unknown, receiver: unknown, name: string): unknown {
  if (typeof value !== "function") return checked(value, name);
  return (...args: unknown[]) => {
    const out: unknown = Reflect.apply(value, receiver, args);
    return out instanceof Promise ? out.then((v: unknown) => checked(v, name)) : checked(out, name);
  };
}

function surfaceOf(service: unknown, name: string): unknown {
  if (service === null || typeof service !== "object") return serviceMember(service, undefined, name);
  const allowed = new Set(isAppFacing(service) ? service[appSurface] : []);
  return new Proxy(Object.create(null) as object, {
    get(_target, prop) {
      if (typeof prop !== "string" || !allowed.has(prop)) {
        throw new SandboxError(`service ${name} does not offer ${String(prop)} to apps`);
      }
      return serviceMember(Reflect.get(service, prop, service), service, name);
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

const NATIVE_ERROR_STACK = Object.getOwnPropertyDescriptor(new Error(), "stack");
const NATIVE_STACK_GET = NATIVE_ERROR_STACK?.get;
const NATIVE_STACK_SET = NATIVE_ERROR_STACK?.set;
const NATIVE_SIGNAL_SYMBOLS: ReadonlySet<symbol> = new Set(
  typeof AbortController !== "undefined" ? Object.getOwnPropertySymbols(new AbortController().signal) : [],
);

const ALLOWED_PROTOTYPES: ReadonlySet<object> = new Set(
  [
    Object.prototype,
    Array.prototype,
    Error.prototype,
    TypeError.prototype,
    RangeError.prototype,
    ReferenceError.prototype,
    SyntaxError.prototype,
    URIError.prototype,
    EvalError.prototype,
    AggregateError.prototype,
    SandboxError.prototype,
    Uint8Array.prototype,
    Cid.prototype,
    typeof AbortSignal !== "undefined" ? AbortSignal.prototype : undefined,
    typeof DOMException !== "undefined" ? DOMException.prototype : undefined,
  ].filter((p): p is object => typeof p === "object" && p !== null),
);

const INLINE_BYTES_KEY_CHECK_MAX = 65_536;

function checkedBytes(value: Uint8Array, name: string, seen: Map<object, unknown>): Uint8Array {
  let proto: unknown;
  let syms: symbol[];
  try {
    proto = Object.getPrototypeOf(value);
    syms = Object.getOwnPropertySymbols(value);
  } catch {
    throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
  }
  if (proto !== null && !ALLOWED_PROTOTYPES.has(proto as object)) {
    checkedDeep(proto, name, seen);
  }
  for (const sym of syms) {
    let desc: PropertyDescriptor | undefined;
    try {
      desc = Object.getOwnPropertyDescriptor(value, sym);
    } catch {
      throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
    }
    if (!desc) continue;
    if (desc.get !== undefined || desc.set !== undefined) {
      throw new SandboxError(`service ${name} exposed an accessor property ${String(sym)}`);
    }
    checkedDeep(desc.value, name, seen);
  }
  if (value.byteLength > INLINE_BYTES_KEY_CHECK_MAX) {
    const clean = value.slice();
    seen.set(value, clean);
    return clean;
  }
  let names: string[];
  try {
    names = Object.getOwnPropertyNames(value);
  } catch {
    throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
  }
  for (const key of names) {
    const idx = Number(key);
    if (Number.isInteger(idx) && idx >= 0 && idx < value.length && String(idx) === key) continue;
    let desc: PropertyDescriptor | undefined;
    try {
      desc = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
    }
    if (!desc) continue;
    if (desc.get !== undefined || desc.set !== undefined) {
      throw new SandboxError(`service ${name} exposed an accessor property ${key}`);
    }
    checkedDeep(desc.value, name, seen);
  }
  return value;
}

function checkedDeep(value: unknown, name: string, seen = new Map<object, unknown>()): unknown {
  checked(value, name);
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  if (seen.has(value)) return seen.get(value);
  seen.set(value, value);
  if (value instanceof WeakMap || value instanceof WeakSet) {
    throw new SandboxError(`service ${name} exposed a WeakMap or WeakSet`);
  }
  if (value instanceof Uint8Array) {
    return checkedBytes(value, name, seen);
  }
  if (typeof value === "function") {
    let fnKeys: (string | symbol)[];
    try {
      fnKeys = Reflect.ownKeys(value);
    } catch {
      throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
    }
    for (const key of fnKeys) {
      if (key === "arguments" || key === "caller") continue;
      let desc: PropertyDescriptor | undefined;
      try {
        desc = Object.getOwnPropertyDescriptor(value, key);
      } catch {
        throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
      }
      if (!desc) continue;
      if (desc.get !== undefined || desc.set !== undefined) {
        throw new SandboxError(`service ${name} exposed an accessor property ${String(key)}`);
      }
      checkedDeep(desc.value, name, seen);
    }
    let fnProto: unknown;
    try {
      fnProto = Object.getPrototypeOf(value);
    } catch {
      throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
    }
    if (fnProto !== null && fnProto !== Function.prototype && !ALLOWED_PROTOTYPES.has(fnProto as object)) {
      checkedDeep(fnProto, name, seen);
    }
    return value;
  }
  const isSignal = typeof AbortSignal !== "undefined" && value instanceof AbortSignal;
  if (isSignal) {
    checkedDeep(value.reason, name, seen);
  }
  let mapChanged = false;
  let nextMapEntries: [unknown, unknown][] | undefined;
  let setChanged = false;
  let nextSetItems: unknown[] | undefined;
  if (value instanceof Map) {
    nextMapEntries = [];
    for (const [k, v] of value) {
      const ck = checkedDeep(k, name, seen);
      const cv = checkedDeep(v, name, seen);
      if (!Object.is(ck, k) || !Object.is(cv, v)) mapChanged = true;
      nextMapEntries.push([ck, cv]);
    }
  } else if (value instanceof Set) {
    nextSetItems = [];
    for (const item of value) {
      const ci = checkedDeep(item, name, seen);
      if (!Object.is(ci, item)) setChanged = true;
      nextSetItems.push(ci);
    }
  }
  let keys: (string | symbol)[];
  try {
    keys = Reflect.ownKeys(value);
  } catch {
    throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
  }
  let propChanged = false;
  const descs: [string | symbol, PropertyDescriptor][] = [];
  for (const key of keys) {
    if (isSignal && typeof key === "symbol" && NATIVE_SIGNAL_SYMBOLS.has(key)) continue;
    let desc: PropertyDescriptor | undefined;
    try {
      desc = Object.getOwnPropertyDescriptor(value, key);
    } catch {
      throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
    }
    if (!desc) continue;
    if (desc.get !== undefined || desc.set !== undefined) {
      if (
        key === "stack" &&
        value instanceof Error &&
        NATIVE_STACK_GET !== undefined &&
        desc.get === NATIVE_STACK_GET &&
        desc.set === NATIVE_STACK_SET
      ) {
        descs.push([key, desc]);
        continue;
      }
      throw new SandboxError(`service ${name} exposed an accessor property ${String(key)}`);
    }
    const cv = checkedDeep(desc.value, name, seen);
    if (!Object.is(cv, desc.value)) {
      propChanged = true;
      descs.push([key, { ...desc, value: cv }]);
    } else {
      descs.push([key, desc]);
    }
  }
  let proto: unknown;
  try {
    proto = Object.getPrototypeOf(value);
  } catch {
    throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
  }
  if (proto !== null && !ALLOWED_PROTOTYPES.has(proto as object)) {
    checkedDeep(proto, name, seen);
  }
  if (mapChanged && nextMapEntries && proto === Map.prototype && descs.length === 0) {
    const cleanMap = new Map(nextMapEntries);
    seen.set(value, cleanMap);
    return cleanMap;
  }
  if (setChanged && nextSetItems && proto === Set.prototype && descs.length === 0) {
    const cleanSet = new Set(nextSetItems);
    seen.set(value, cleanSet);
    return cleanSet;
  }
  if (propChanged) {
    if (Array.isArray(value) && proto === Array.prototype) {
      const copy: unknown[] = new Array(value.length);
      seen.set(value, copy);
      for (const [k, d] of descs) {
        if (k === "length") continue;
        Object.defineProperty(copy, k, d);
      }
      return copy;
    }
    if (proto === Object.prototype || proto === null) {
      const copy = Object.create(proto as object | null) as object;
      seen.set(value, copy);
      for (const [k, d] of descs) {
        Object.defineProperty(copy, k, d);
      }
      return copy;
    }
    for (const [k, d] of descs) {
      const cur = Object.getOwnPropertyDescriptor(value, k);
      if (cur && !Object.is(cur.value, d.value)) {
        try {
          Object.defineProperty(value, k, d);
        } catch {
          throw new SandboxError(`service ${name} exposed a non-configurable large byte buffer on ${String(k)}`);
        }
      }
    }
  }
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
    if (spec.errs !== undefined) checkedDeep(spec.errs, label);
    const wrappedConfirm =
      typeof spec.confirm === "function"
        ? (args: unknown) => {
            const cleanArgs = checkedDeep(args, label);
            let res: unknown;
            try {
              res = Reflect.apply(spec.confirm as (a: unknown) => unknown, spec, [cleanArgs]);
            } catch (err) {
              checkedDeep(err, label);
              throw err;
            }
            if (res instanceof Promise) {
              return res.then(
                (v: unknown) => checkedDeep(v, label),
                (err: unknown) => {
                  checkedDeep(err, label);
                  throw err;
                },
              );
            }
            return checkedDeep(res, label);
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
        const cleanArgs = checkedDeep(args, label);
        const cleanEnv = env !== undefined ? checkedDeep(env, label) : undefined;
        let pending: unknown;
        try {
          pending = Reflect.apply(spec.run, spec, env === undefined ? [cleanArgs] : [cleanArgs, cleanEnv]);
        } catch (err) {
          checkedDeep(err, label);
          throw err;
        }
        return Promise.resolve(pending).then(
          (v: unknown) => checkedDeep(v, label),
          (err: unknown) => {
            checkedDeep(err, label);
            throw err;
          },
        );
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
  if (typeof value === "function" && value.prototype instanceof Service) {
    throw new SandboxError(`service ${name} returned a Service`);
  }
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
