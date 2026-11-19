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

import { type Component, Context, Service } from "cordis";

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

/** What an app plugin's `apply` receives instead of its ctx; `optional` are the services it may do without. */
export function facade(ctx: Context, optional: readonly string[] = []): Context {
  const declared = new Set([...Object.keys(ctx.fiber.inject), ...optional]);
  const view = new Proxy(Object.create(null) as object, {
    get(_target, prop) {
      if (typeof prop !== "string") return undefined;
      if (VERBS.has(prop)) {
        return (...args: unknown[]) => Reflect.apply(Reflect.get(ctx, prop) as (...a: unknown[]) => unknown, ctx, args);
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
    has(_target, prop) {
      return typeof prop === "string" && (VERBS.has(prop) || declared.has(prop));
    },
  });
  return view as Context;
}

/** The part of a service an app may use, with every return value checked. */
function surfaceOf(service: unknown, name: string): unknown {
  if (service === undefined) return undefined;
  if (service === null || typeof service !== "object") return service;
  const allowed = new Set(isAppFacing(service) ? service[appSurface] : []);
  return new Proxy(service, {
    get(target, prop) {
      if (typeof prop !== "string" || !allowed.has(prop)) {
        throw new SandboxError(`service ${name} does not offer ${String(prop)} to apps`);
      }
      const value: unknown = Reflect.get(target, prop, target);
      if (typeof value !== "function") return checked(value, name);
      return (...args: unknown[]) => {
        const out: unknown = Reflect.apply(value, target, args);
        return out instanceof Promise ? out.then((v: unknown) => checked(v, name)) : checked(out, name);
      };
    },
    set(_target, prop) {
      throw new SandboxError(`service ${name} is read-only; cannot set ${String(prop)}`);
    },
  });
}

function isAppFacing(value: object): value is AppFacing {
  return Array.isArray((value as Partial<AppFacing>)[appSurface]);
}

/** A service hands apps data and callbacks; never a Context, never a key. Only the top level is checked. */
function checked(value: unknown, name: string): unknown {
  if (value instanceof Context) throw new SandboxError(`service ${name} returned a Context`);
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
