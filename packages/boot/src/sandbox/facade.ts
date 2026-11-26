// The ctx an app plugin receives (zumind 0132), after dsh's sandbox context
// (cordis-host-runner/src/guard.ts): a few lifecycle verbs and the services the
// plugin declared, nothing of the framework. Unlike dsh's, a service shows an
// app only the members it lists under `appSurface`; a service that lists none
// shows nothing. Fail closed: a new kernel method is not reachable by accident.
//
// An app may also name services it can do without: `inject: { required: [...],
// optional: [...] }`. Cordis waits only for the required ones; an optional one
// is read when the app reads it, so it is the service as the device has it
// now, or undefined (e.g. `svc.ai` when the city does not run AI).

import { type Component, Context, Fiber, Service } from "cordis";

/** The members of a service that app plugins may use. */
export const appSurface: unique symbol = Symbol.for("pol.appSurface");

export interface AppFacing {
  readonly [appSurface]: readonly string[];
}

export class SandboxError extends Error {
  override name = "SandboxError";
}

/** Each is a fiber effect that ends when the plugin unloads. */
const VERBS: ReadonlySet<string> = new Set(["effect", "on", "once"]);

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
    // Strip extra options (such as `{ global: true }`), check payloads, and bind `undefined` instead of Cordis's raw `ctx`.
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
export function facade(ctx: Context, optional: readonly string[] = [], events: ReadonlySet<string> = APP_EVENTS): Context {
  const declared = new Set([...Object.keys(ctx.fiber.inject), ...optional]);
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

/** The part of a service an app may use, with every return value checked and underlying instance hidden. */
function surfaceOf(service: unknown, name: string): unknown {
  if (service === undefined) return undefined;
  if (service === null || typeof service !== "object") return service;
  const allowed = new Set(isAppFacing(service) ? service[appSurface] : []);
  // Null-prototype dummy target so reflection traps never expose `service.ctx`, secrets, or live prototypes.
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

/** A service hands apps data and callbacks; never a Context, Fiber, Service, or CryptoKey. Only the top level is checked. */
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
export function guarded(component: unknown, name: string): AppPlugin {
  if (typeof component === "function") {
    if (component.prototype instanceof Service) throw new SandboxError(`${name} is a service; app plugins are functions or objects`);
    const fn = component as Component.Function;
    const { optional, ...rest } = declared(fn, name);
    return { ...rest, name, apply: (ctx: Context, config: unknown) => fn(facade(ctx, optional), config) };
  }
  if (component !== null && typeof component === "object" && typeof (component as AppPlugin).apply === "function") {
    const object = component as AppPlugin;
    const { optional, ...rest } = declared(object, name);
    return { ...rest, name, apply: (ctx: Context, config: unknown) => object.apply(facade(ctx, optional), config) };
  }
  throw new SandboxError(`${name} does not export a plugin`);
}

/** What Cordis is told the plugin needs, and the services it may do without. */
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
