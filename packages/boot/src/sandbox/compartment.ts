import "./foreign-temporal.ts";
import "ses";
import { guarded, SandboxError } from "./facade.ts";

/** A plugin bundle is script text that evaluates to this factory (as dsh's client modules are). */
export type Factory = (require: (specifier: string) => unknown) => unknown;

export interface CompartmentOptions {
  /** Modules every plugin may import, such as the UI kit. Hardened here, since all compartments share them. */
  readonly shared?: Readonly<Record<string, unknown>>;
  /** Where the plugin's console lines go; tagged with its name. */
  readonly print?: (line: string) => void;
}

/** Evaluates one plugin package in its own compartment and returns it wrapped by the facade. */
export function loadInCompartment(name: string, source: string, options: CompartmentOptions = {}): ReturnType<typeof guarded> {
  return guarded(evaluateBundle(name, source, options), name);
}

/** Evaluates one plugin package in its own compartment and returns what it exports, unwrapped from `default`. */
export function evaluateBundle(name: string, source: string, options: CompartmentOptions = {}): unknown {
  const freeze: <T>(value: T) => T = typeof globalThis.harden === "function" ? globalThis.harden : (value) => value;
  const shared = freeze({ ...options.shared });
  const print = options.print ?? console.log;
  const compartment = new Compartment({ __options__: true });
  Object.assign(
    compartment.globalThis,
    freeze({
      console: {
        log: (...args: unknown[]) => print(`[${name}] ${args.map(String).join(" ")}`),
        error: (...args: unknown[]) => print(`[${name}] error: ${args.map(String).join(" ")}`),
      },
      TextEncoder,
      TextDecoder,
      URL,
    }),
  );
  const factory: unknown = compartment.evaluate(source);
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
