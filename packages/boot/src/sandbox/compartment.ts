import { guarded, SandboxError } from "./facade.ts";

/** A plugin bundle is script text that evaluates to this factory (as dsh's client modules are). */
export type Factory = (require: (specifier: string) => unknown) => unknown;

export interface CompartmentOptions {
  /** Platform modules every plugin may import via its factory `require`. */
  readonly shared?: Readonly<Record<string, unknown>>;
  /** Where the plugin's console lines go; tagged with its name. */
  readonly print?: (line: string) => void;
}

function freezeShared(shared: Readonly<Record<string, unknown>> | undefined): Readonly<Record<string, unknown>> {
  const table = Object.create(null) as Record<string, unknown>;
  if (!shared) return Object.freeze(table);
  for (const [specifier, mod] of Object.entries(shared)) {
    if (mod !== null && typeof mod === "object" && !Array.isArray(mod)) {
      table[specifier] = Object.freeze({ ...(mod as Record<string, unknown>) });
    } else {
      table[specifier] = mod;
    }
  }
  return Object.freeze(table);
}

/** Evaluates one plugin package via a pure dsh factory and returns it wrapped by the capability facade. */
export function loadInCompartment(name: string, source: string, options: CompartmentOptions = {}): ReturnType<typeof guarded> {
  return guarded(evaluateBundle(name, source, options), name);
}

/** Evaluates one plugin factory `(require) => exports` without SES Compartment and unwraps `default`. */
export function evaluateBundle(name: string, source: string, options: CompartmentOptions = {}): unknown {
  const shared = freezeShared(options.shared);
  const print = options.print ?? console.log;
  const scopedConsole = Object.freeze({
    log: (...args: unknown[]) => print(`[${name}] ${args.map(String).join(" ")}`),
    error: (...args: unknown[]) => print(`[${name}] error: ${args.map(String).join(" ")}`),
  });
  let factory: unknown;
  try {
    const compile = new Function("console", `"use strict";\nreturn (\n${source}\n);`) as (c: typeof scopedConsole) => unknown;
    factory = compile(scopedConsole);
  } catch (err) {
    throw new SandboxError(`${name}: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (typeof factory !== "function") throw new SandboxError(`${name}: a bundle evaluates to (require) => exports`);
  const exports: unknown = (factory as Factory)((specifier) => {
    if (Object.hasOwn(shared, specifier)) return shared[specifier];
    throw new SandboxError(`${name} may not import ${specifier}`);
  });
  return unwrap(exports);
}

function unwrap(exports: unknown): unknown {
  if (exports !== null && typeof exports === "object" && "default" in exports) return exports.default;
  return exports;
}
