// Running an app plugin's code in its own SES compartment (zumind 0132). The
// compartment has its own global object and no ambient powers: no fetch,
// indexedDB, document, crypto or postMessage, and SES leaves it no clock.
// What the plugin can do comes through its ctx. Call `lockdown()` first.

// Importing ses gives Compartment; harden comes with lockdown(). Neither locks anything down by itself.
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
  // SES gives harden() with lockdown(); without lockdown nothing is a boundary
  // anyway (tests), and the device page always locks down first (hardenPage).
  const freeze: <T>(value: T) => T = typeof globalThis.harden === "function" ? globalThis.harden : (value) => value;
  const shared = freeze({ ...options.shared });
  const print = options.print ?? console.log;
  const compartment = new Compartment({ __options__: true });
  // One copy of each shared constructor serves every compartment, so each is
  // hardened: otherwise one plugin could change TextEncoder.prototype under the rest.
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
