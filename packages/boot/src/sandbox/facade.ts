import { Group } from "@cordisjs/group";
import { Spec } from "@cordisjs/spec";
import { Cid } from "@pol/zu";
import {
  type Component,
  Context,
  EventsService,
  Fiber,
  getTraceable,
  Logger,
  LoggerService,
  locate,
  ReflectService,
  RegistryService,
  Service,
  symbols,
} from "cordis";
import { PolEntry, PolLoader } from "../loader.ts";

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
      const clean = args.map((arg) => checkedDeep(arg, event));
      return Reflect.apply(listener as (...a: unknown[]) => unknown, undefined, clean);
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

function isThenable(value: unknown): value is PromiseLike<unknown> {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  try {
    return typeof (value as PromiseLike<unknown>).then === "function";
  } catch {
    return false;
  }
}

function isEffectDisposer(value: unknown): value is () => unknown {
  if (typeof value !== "function") return false;
  try {
    const desc = Object.getOwnPropertyDescriptor(value, symbols.effect);
    return desc !== undefined && desc.get === undefined && desc.set === undefined && desc.value !== undefined;
  } catch {
    return false;
  }
}

function wrapEffectDisposer(fn: () => unknown, name: string): () => void {
  return (): void => {
    let res: unknown;
    try {
      res = Reflect.apply(fn, undefined, []);
    } catch (err) {
      checkedDeep(err, name);
      throw err;
    }
    if (res instanceof Promise || isThenable(res)) {
      void Promise.resolve(res).catch(() => undefined);
    }
  };
}

function invokeChecked(fn: (...a: unknown[]) => unknown, receiver: unknown, args: unknown[], name: string): unknown {
  let out: unknown;
  try {
    out = Reflect.apply(fn, receiver, args);
  } catch (err) {
    checkedDeep(err, name);
    throw err;
  }
  checked(out, name);
  if (!isEffectDisposer(out) && (out instanceof Promise || isThenable(out))) {
    return Promise.resolve(out).then(
      (v: unknown) => checkedDeep(v, name),
      (err: unknown) => {
        checkedDeep(err, name);
        throw err;
      },
    );
  }
  return checkedDeep(out, name);
}

function serviceMember(value: unknown, receiver: unknown, name: string): unknown {
  if (typeof value !== "function") return checkedDeep(value, name);
  return (...args: unknown[]) => invokeChecked(value as (...a: unknown[]) => unknown, receiver, args, name);
}

function callableNoop(): void {}

function callableProxyTarget(): object {
  const target = callableNoop.bind(null);
  delete (target as { length?: number }).length;
  delete (target as { name?: string }).name;
  Object.setPrototypeOf(target, null);
  return target;
}

function surfaceOf(service: unknown, name: string): unknown {
  if (service === null || (typeof service !== "object" && typeof service !== "function")) return service;
  if (
    Context.is(service) ||
    service instanceof Context ||
    service instanceof Fiber ||
    (typeof CryptoKey !== "undefined" && service instanceof CryptoKey)
  ) {
    throw new SandboxError(`service ${name} cannot be exposed to apps`);
  }
  const callable = typeof service === "function" ? (service as (...a: unknown[]) => unknown) : undefined;
  const appFacing = isAppFacing(service);
  const allowed = new Set(appFacing ? service[appSurface] : []);
  const target = callable ? callableProxyTarget() : (Object.create(null) as object);
  return new Proxy(target, {
    apply(_target, _thisArg, args) {
      if (!appFacing || !callable) {
        throw new SandboxError(`service ${name} does not offer invocation to apps`);
      }
      return invokeChecked(callable, undefined, args, name);
    },
    construct() {
      throw new SandboxError(`service ${name} cannot be constructed by apps`);
    },
    get(_target, prop) {
      if (typeof prop !== "string" || !allowed.has(prop)) {
        throw new SandboxError(`service ${name} does not offer ${String(prop)} to apps`);
      }
      let member: unknown;
      try {
        member = Reflect.get(service, prop, service);
      } catch (err) {
        checkedDeep(err, name);
        throw err;
      }
      return serviceMember(member, service, name);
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

function isAppFacing(value: object | ((...args: never[]) => unknown)): value is AppFacing {
  try {
    const raw: unknown = (value as Partial<AppFacing>)[appSurface];
    return Array.isArray(raw) && raw.every((item) => typeof item === "string");
  } catch {
    return false;
  }
}

function readOwnDataProperty(obj: object, key: string, label: string): unknown {
  let desc: PropertyDescriptor | undefined;
  try {
    desc = Object.getOwnPropertyDescriptor(obj, key);
  } catch {
    throw new SandboxError(`${label} exposed a revoked or trapping Proxy`);
  }
  if (!desc) return undefined;
  if (desc.get !== undefined || desc.set !== undefined) {
    throw new SandboxError(`${label} exposed an accessor property ${key}`);
  }
  return desc.value;
}

function readDataMethod(obj: object, key: string, label: string): ((...args: unknown[]) => unknown) | undefined {
  let current: object | null = obj;
  while (current !== null) {
    let desc: PropertyDescriptor | undefined;
    try {
      desc = Object.getOwnPropertyDescriptor(current, key);
    } catch {
      throw new SandboxError(`${label} exposed a revoked or trapping Proxy`);
    }
    if (desc) {
      if (desc.get !== undefined || desc.set !== undefined) {
        throw new SandboxError(`${label} exposed an accessor property ${key}`);
      }
      return typeof desc.value === "function" ? (desc.value as (...args: unknown[]) => unknown) : undefined;
    }
    try {
      current = Object.getPrototypeOf(current) as object | null;
    } catch {
      throw new SandboxError(`${label} exposed a revoked or trapping Proxy`);
    }
  }
  return undefined;
}

function isSourceLike(value: unknown, label = "source"): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  if (isKernelCoreObject(value)) return false;
  try {
    return readDataMethod(value, "getSnapshot", label) !== undefined && readDataMethod(value, "subscribe", label) !== undefined;
  } catch {
    return false;
  }
}

function isMapFieldLike(value: unknown): boolean {
  return (
    value !== null && typeof value === "object" && !Array.isArray(value) && readOwnDataProperty(value, "type", "command.field") === "map"
  );
}

function isCommandSpecLike(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  if (isKernelCoreObject(value)) return false;
  let doc: unknown;
  let effect: unknown;
  let args: unknown;
  let ret: unknown;
  let errs: unknown;
  let confirm: unknown;
  let run: unknown;
  try {
    doc = readOwnDataProperty(value, "doc", "command");
    effect = readOwnDataProperty(value, "effect", "command");
    args = readOwnDataProperty(value, "args", "command");
    ret = readOwnDataProperty(value, "ret", "command");
    errs = readOwnDataProperty(value, "errs", "command");
    confirm = readOwnDataProperty(value, "confirm", "command");
    run = readOwnDataProperty(value, "run", "command");
  } catch {
    return false;
  }
  if (typeof doc !== "string") return false;
  if (effect !== "read" && effect !== "draft" && effect !== "write") return false;
  try {
    if (!isMapFieldLike(args)) return false;
    if (ret !== undefined && !isMapFieldLike(ret)) return false;
  } catch {
    return false;
  }
  if (errs !== undefined) {
    if (errs === null || typeof errs !== "object" || Array.isArray(errs)) return false;
    for (const key of Object.keys(errs)) {
      try {
        if (typeof readOwnDataProperty(errs, key, "command.errs") !== "string") return false;
      } catch {
        return false;
      }
    }
  }
  if (confirm !== undefined && typeof confirm !== "boolean" && typeof confirm !== "function") return false;
  return typeof run === "function";
}

function isCommandMapSurface(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  if (isKernelCoreObject(value)) return false;
  for (const key of Object.keys(value)) {
    let spec: unknown;
    try {
      spec = readOwnDataProperty(value, key, "commands");
    } catch {
      return false;
    }
    if (!isCommandSpecLike(spec)) return false;
  }
  return true;
}

function isModelSurface(value: unknown): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  if (isKernelCoreObject(value)) return false;
  let sources: unknown;
  let tile: unknown;
  let commands: unknown;
  try {
    sources = readOwnDataProperty(value, "sources", "model");
    tile = readOwnDataProperty(value, "tile", "model");
    commands = readOwnDataProperty(value, "commands", "model");
  } catch {
    return false;
  }
  if (sources === null || typeof sources !== "object" || Array.isArray(sources)) return false;
  if (isKernelCoreObject(sources)) return false;
  for (const key of Object.keys(sources)) {
    let item: unknown;
    try {
      item = readOwnDataProperty(sources, key, `model.sources.${key}`);
    } catch {
      return false;
    }
    if (!isSourceLike(item, `model.sources.${key}`)) return false;
  }
  return (tile === undefined || isSourceLike(tile, "model.tile")) && (commands === undefined || isCommandMapSurface(commands));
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
    Function.prototype,
    Object.getPrototypeOf(async () => {}),
    Object.getPrototypeOf(function* () {}),
    Object.getPrototypeOf(async function* () {}),
    Map.prototype,
    Set.prototype,
    Date.prototype,
    RegExp.prototype,
    ArrayBuffer.prototype,
    DataView.prototype,
    Int8Array.prototype,
    Uint8Array.prototype,
    Uint8ClampedArray.prototype,
    Int16Array.prototype,
    Uint16Array.prototype,
    Int32Array.prototype,
    Uint32Array.prototype,
    Float32Array.prototype,
    Float64Array.prototype,
    BigInt64Array.prototype,
    BigUint64Array.prototype,
    typeof Buffer !== "undefined" ? Buffer.prototype : undefined,
    Error.prototype,
    TypeError.prototype,
    RangeError.prototype,
    ReferenceError.prototype,
    SyntaxError.prototype,
    URIError.prototype,
    EvalError.prototype,
    AggregateError.prototype,
    (globalThis as { SuppressedError?: { prototype?: object } }).SuppressedError?.prototype,
    SandboxError.prototype,
    Cid.prototype,
    typeof URL !== "undefined" ? URL.prototype : undefined,
    typeof URLSearchParams !== "undefined" ? URLSearchParams.prototype : undefined,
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
  if (ALLOWED_PROTOTYPES.has(value)) return value;
  if (seen.has(value)) return seen.get(value);
  seen.set(value, value);
  if (value instanceof WeakMap || value instanceof WeakSet) {
    throw new SandboxError(`service ${name} exposed a WeakMap or WeakSet`);
  }
  if (value instanceof Uint8Array) {
    return checkedBytes(value, name, seen);
  }
  if (isEffectDisposer(value)) {
    const cleanDisposer = wrapEffectDisposer(value, name);
    seen.set(value, cleanDisposer);
    return cleanDisposer;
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

function wrapSource(
  source: object,
  label: string,
  readOnly: boolean,
): { readonly getSnapshot: () => unknown; readonly subscribe: (listener: () => void) => () => void } {
  if (isKernelCoreObject(source)) {
    throw new SandboxError(`${label} cannot expose a kernel object`);
  }
  if (readOnly && "set" in source) {
    throw new SandboxError(`${label} must be a read-only Source`);
  }
  const getSnapshotFn = readDataMethod(source, "getSnapshot", label);
  const subscribeFn = readDataMethod(source, "subscribe", label);
  if (!getSnapshotFn || !subscribeFn) {
    throw new SandboxError(`${label} must be a Source`);
  }
  const wrapped = Object.create(null) as {
    getSnapshot: () => unknown;
    subscribe: (listener: () => void) => () => void;
  };
  wrapped.getSnapshot = () => {
    let out: unknown;
    try {
      out = Reflect.apply(getSnapshotFn, source, []);
    } catch (err) {
      checkedDeep(err, label);
      throw err;
    }
    return checkedDeep(out, label);
  };
  wrapped.subscribe = (listener: () => void) => {
    if (typeof listener !== "function") {
      throw new SandboxError(`${label}.subscribe expects a listener function`);
    }
    let off: unknown;
    try {
      off = Reflect.apply(subscribeFn, source, [listener]);
    } catch (err) {
      checkedDeep(err, label);
      throw err;
    }
    if (typeof off !== "function") {
      throw new SandboxError(`${label}.subscribe must return a disposer function`);
    }
    return () => {
      try {
        Reflect.apply(off as () => unknown, undefined, []);
      } catch (err) {
        checkedDeep(err, label);
        throw err;
      }
    };
  };
  return Object.freeze(wrapped);
}

function wrapCommandMap(name: string, commands: Record<string, unknown>): Record<string, unknown> {
  const out = Object.create(null) as Record<string, unknown>;
  for (const cmdName of Object.keys(commands)) {
    const rawSpec = readOwnDataProperty(commands, cmdName, `${name}.commands`) as object;
    const label = `${name}.commands.${cmdName}`;
    const doc = readOwnDataProperty(rawSpec, "doc", label) as string;
    const effect = readOwnDataProperty(rawSpec, "effect", label) as string;
    const argsSpec = readOwnDataProperty(rawSpec, "args", label) as object;
    const retSpec = readOwnDataProperty(rawSpec, "ret", label) as object | undefined;
    const errsSpec = readOwnDataProperty(rawSpec, "errs", label) as Record<string, string> | undefined;
    const confirmSpec = readOwnDataProperty(rawSpec, "confirm", label) as boolean | ((...a: unknown[]) => unknown) | undefined;
    const runSpec = readOwnDataProperty(rawSpec, "run", label) as (...a: unknown[]) => unknown;
    checkedDeep(argsSpec, label);
    if (retSpec !== undefined) checkedDeep(retSpec, label);
    if (errsSpec !== undefined) checkedDeep(errsSpec, label);
    const wrappedConfirm =
      typeof confirmSpec === "function"
        ? (args: unknown) => {
            const cleanArgs = checkedDeep(args, label);
            let res: unknown;
            try {
              res = Reflect.apply(confirmSpec, rawSpec, [cleanArgs]);
            } catch (err) {
              checkedDeep(err, label);
              throw err;
            }
            if (res instanceof Promise || isThenable(res)) {
              return Promise.resolve(res).then(
                (v: unknown) => checkedDeep(v, label),
                (err: unknown) => {
                  checkedDeep(err, label);
                  throw err;
                },
              );
            }
            return checkedDeep(res, label);
          }
        : confirmSpec;
    const entry = Object.create(null) as Record<string, unknown>;
    entry.doc = doc;
    entry.effect = effect;
    entry.args = argsSpec;
    if (retSpec !== undefined) entry.ret = retSpec;
    if (errsSpec !== undefined) entry.errs = errsSpec;
    if (wrappedConfirm !== undefined) entry.confirm = wrappedConfirm;
    entry.run = async (args: unknown, env?: unknown) => {
      const cleanArgs = checkedDeep(args, label);
      const cleanEnv = env !== undefined ? checkedDeep(env, label) : undefined;
      let pending: unknown;
      try {
        pending = Reflect.apply(runSpec, rawSpec, env === undefined ? [cleanArgs] : [cleanArgs, cleanEnv]);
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
    };
    out[cmdName] = Object.freeze(entry);
  }
  return Object.freeze(out);
}

function wrapModelSurface(name: string, surface: unknown): object {
  const obj = surface as object;
  const rawSources = readOwnDataProperty(obj, "sources", name) as object;
  const rawTile = readOwnDataProperty(obj, "tile", name);
  const rawCommands = readOwnDataProperty(obj, "commands", name);
  const cleanSources = Object.create(null) as Record<string, unknown>;
  for (const key of Object.keys(rawSources)) {
    const member = readOwnDataProperty(rawSources, key, `${name}.sources.${key}`) as object;
    cleanSources[key] = wrapSource(member, `${name}.sources.${key}`, false);
  }
  const out = Object.create(null) as Record<string, unknown>;
  out.sources = Object.freeze(cleanSources);
  if (rawTile !== undefined) {
    out.tile = wrapSource(rawTile as object, `${name}.tile`, false);
  }
  if (rawCommands !== undefined) {
    out.commands = wrapCommandMap(name, rawCommands as Record<string, unknown>);
  }
  for (const key of Object.keys(obj)) {
    if (key === "sources" || key === "tile" || key === "commands") continue;
    const member = readOwnDataProperty(obj, key, `${name}.${key}`);
    const label = `${name}.${key}`;
    if (typeof member === "function") {
      checkedDeep(member, label);
      out[key] = (...args: unknown[]) => {
        const cleanArgs = args.map((arg) => checkedDeep(arg, label));
        return invokeChecked(member as (...a: unknown[]) => unknown, obj, cleanArgs, label);
      };
    } else {
      out[key] = checkedDeep(member, label);
    }
  }
  return Object.freeze(out);
}

function isReadOnlySource(value: unknown, label = "source"): boolean {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  try {
    if ("set" in value) return false;
  } catch {
    return false;
  }
  return isSourceLike(value, label);
}

function domainSurface(name: string, surface: unknown): object {
  if (surface === null || typeof surface !== "object" || Array.isArray(surface)) {
    throw new SandboxError(`${name} must be an object`);
  }
  if (isKernelCoreObject(surface)) {
    throw new SandboxError(`service ${name} cannot expose a kernel object`);
  }
  if (isReadOnlySource(surface, name)) {
    const wrapped = wrapSource(surface, name, true);
    wrapped.getSnapshot();
    const out = Object.create(null) as Record<string | symbol, unknown>;
    out.getSnapshot = wrapped.getSnapshot;
    out.subscribe = wrapped.subscribe;
    out[appSurface] = Object.freeze(["getSnapshot", "subscribe"]);
    return Object.freeze(out);
  }
  const keys = Object.keys(surface);
  const out = Object.create(null) as Record<string | symbol, unknown>;
  for (const key of keys) {
    const member = readOwnDataProperty(surface, key, name);
    if (!isReadOnlySource(member, `${name}.${key}`)) {
      throw new SandboxError(`service ${name} member ${key} must be a read-only Source`);
    }
    const wrapped = wrapSource(member as object, `${name}.${key}`, true);
    wrapped.getSnapshot();
    out[key] = wrapped;
  }
  out[appSurface] = Object.freeze([...keys]);
  return Object.freeze(out);
}

function isKernelCoreObject(value: unknown): boolean {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return false;
  try {
    if (Reflect.get(value, symbols.original) !== undefined) return true;
    if (Reflect.get(value, symbols.shadow) !== undefined) return true;
    if (Reflect.get(value, Context.root) !== undefined) return true;
    if (Context.is(value) || value instanceof Context) return true;
    if (value instanceof Fiber) return true;
    if (value instanceof Service) return true;
    if (typeof value === "function" && value.prototype instanceof Service) return true;
    if (
      value instanceof RegistryService ||
      value instanceof ReflectService ||
      value instanceof EventsService ||
      value instanceof LoggerService ||
      value instanceof Logger
    ) {
      return true;
    }
    if (value instanceof PolLoader || value instanceof PolEntry || value instanceof Spec || value instanceof Group) {
      return true;
    }
    if (typeof CryptoKey !== "undefined" && value instanceof CryptoKey) return true;
    if (Reflect.get(value, "constructor") === LoggerService) return true;
  } catch {
    return true;
  }
  return false;
}

function checked(value: unknown, name: string): unknown {
  if (value === null || (typeof value !== "object" && typeof value !== "function")) return value;
  let original: unknown;
  let tracker: unknown;
  let shadow: unknown;
  let rootCtx: unknown;
  try {
    original = Reflect.get(value, symbols.original);
    tracker = Reflect.get(value, symbols.tracker);
    shadow = Reflect.get(value, symbols.shadow);
    rootCtx = Reflect.get(value, Context.root);
  } catch {
    throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
  }
  if (original !== undefined || tracker !== undefined || shadow !== undefined || rootCtx !== undefined) {
    throw new SandboxError(`service ${name} returned a kernel proxy or tracked service`);
  }
  let isCtx = false;
  let isSvc = false;
  let ctor: unknown;
  try {
    isCtx = Context.is(value) || value instanceof Context;
    isSvc = value instanceof Service || (typeof value === "function" && value.prototype instanceof Service);
    ctor = Reflect.get(value, "constructor");
  } catch {
    throw new SandboxError(`service ${name} exposed a revoked or trapping Proxy`);
  }
  if (isCtx) throw new SandboxError(`service ${name} returned a Context`);
  if (value instanceof Fiber) throw new SandboxError(`service ${name} returned a Fiber`);
  if (isSvc) throw new SandboxError(`service ${name} returned a Service`);
  if (
    value instanceof RegistryService ||
    value instanceof ReflectService ||
    value instanceof EventsService ||
    value instanceof LoggerService ||
    value instanceof Logger ||
    ctor === LoggerService
  ) {
    throw new SandboxError(`service ${name} returned a kernel service`);
  }
  if (value instanceof PolLoader || value instanceof PolEntry || value instanceof Spec || value instanceof Group) {
    throw new SandboxError(`service ${name} returned a loader handle`);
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
  if (component !== null && typeof component === "object") {
    const object = component as AppPlugin;
    const applyFn: unknown = object.apply;
    if (typeof applyFn === "function") {
      const { optional, ...rest } = declared(object, name);
      return {
        ...rest,
        name,
        apply: (ctx: Context, config: unknown) => Reflect.apply(applyFn, object, [facade(ctx, optional, APP_EVENTS, modelName), config]),
      };
    }
  }
  throw new SandboxError(`${name} does not export a plugin`);
}

function serviceList(value: unknown, label: string): string[] {
  if (value === undefined) return [];
  if (!Array.isArray(value)) {
    throw new SandboxError(`${label} is not a list of service names`);
  }
  const out: string[] = [];
  for (let i = 0; i < value.length; i += 1) {
    const item: unknown = value[i];
    if (typeof item !== "string") {
      throw new SandboxError(`${label} is not a list of service names`);
    }
    out.push(item);
  }
  return out;
}

function declared(source: Declared, name: string): Declared & { optional: readonly string[] } {
  const inject: unknown = source.inject;
  const config = source.Config;
  let required: string[] | undefined;
  let optional: string[] = [];
  if (inject === undefined) {
    required = undefined;
  } else if (Array.isArray(inject)) {
    required = serviceList(inject, `${name}: inject`);
  } else if (inject !== null && typeof inject === "object") {
    const keys = Reflect.ownKeys(inject);
    if (!keys.every((k) => k === "required" || k === "optional")) {
      throw new SandboxError(`${name}: inject must be a list of service names or { required?, optional? }`);
    }
    const split = inject as { required?: unknown; optional?: unknown };
    required = serviceList(split.required, `${name}: inject.required`);
    optional = serviceList(split.optional, `${name}: inject.optional`);
  } else {
    throw new SandboxError(`${name}: inject must be a list of service names or { required?, optional? }`);
  }
  return {
    ...(required === undefined ? {} : { inject: required }),
    ...(config === undefined ? {} : { Config: config }),
    optional,
  };
}
