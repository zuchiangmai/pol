import { guarded, SandboxError } from "./facade.ts";

/** A plugin bundle is script text that evaluates to this factory (as dsh's client modules are). */
export type Factory = (require: ((specifier: string) => unknown) & { readonly async?: (specifier: string) => Promise<unknown> }) => unknown;

export interface CompartmentOptions {
  /** Platform modules every plugin may import via its factory `require`. */
  readonly shared?: Readonly<Record<string, unknown>>;
  /** Optional relative chunk sources keyed by `./<path>.js` for split bundles. */
  readonly chunks?: Readonly<Record<string, string>>;
  /** Where the plugin's console lines go; tagged with its name. */
  readonly print?: (line: string) => void;
}

const CHUNK_PATH = /^\.\/[A-Za-z0-9_./-]+\.[cm]?js$/;

function normalizeChunkSpec(raw: string): string | undefined {
  const trimmed = raw.trim();
  if (trimmed === "") return undefined;
  const prefixed = trimmed.startsWith("./") ? trimmed : trimmed.startsWith("/") || trimmed.startsWith(".") ? trimmed : `./${trimmed}`;
  if (!CHUNK_PATH.test(prefixed)) return undefined;
  if (prefixed.includes("..") || prefixed.includes("//")) return undefined;
  return prefixed;
}

function normalizeChunksTable(chunks: Readonly<Record<string, string>> | undefined): Readonly<Record<string, string>> {
  const table = Object.create(null) as Record<string, string>;
  if (!chunks) return Object.freeze(table);
  for (const [key, src] of Object.entries(chunks)) {
    const norm = normalizeChunkSpec(key);
    if (norm && typeof src === "string") table[norm] = src;
  }
  return Object.freeze(table);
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
  const chunkSources = normalizeChunksTable(options.chunks);
  const chunkExports = new Map<string, unknown>();
  const evaluating = new Set<string>();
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
  const req = Object.assign(
    (specifier: string): unknown => {
      if (Object.hasOwn(shared, specifier)) return shared[specifier];
      const norm = normalizeChunkSpec(specifier);
      if (norm && Object.hasOwn(chunkSources, norm)) {
        if (chunkExports.has(norm)) return chunkExports.get(norm);
        if (evaluating.has(norm)) throw new SandboxError(`${name}: circular chunk import ${norm}`);
        evaluating.add(norm);
        try {
          const compileChunk = new Function("console", `"use strict";\nreturn (\n${chunkSources[norm]}\n);`) as (
            c: typeof scopedConsole,
          ) => unknown;
          const loaded = compileChunk(scopedConsole);
          const mod = typeof loaded === "function" ? (loaded as Factory)(req) : loaded;
          chunkExports.set(norm, mod);
          return mod;
        } catch (err) {
          if (err instanceof SandboxError) throw err;
          throw new SandboxError(`${name} (${norm}): ${err instanceof Error ? err.message : String(err)}`);
        } finally {
          evaluating.delete(norm);
        }
      }
      throw new SandboxError(`${name} may not import ${specifier}`);
    },
    {
      async: async (specifier: string): Promise<unknown> => req(specifier),
    },
  );
  const exports: unknown = (factory as Factory)(req);
  return unwrap(exports);
}

function unwrap(exports: unknown): unknown {
  if (exports !== null && typeof exports === "object" && "default" in exports) return exports.default;
  return exports;
}
