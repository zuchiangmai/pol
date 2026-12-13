import { type Component, createVolatile, isVolatile, type Volatile, type VolatileSnapshot, volatileEntries } from "cordis";

export type { Volatile, VolatileSnapshot };
export { isVolatile };

/** A plain value or a hot-updatable `Volatile` box holding it. */
export type Live<T> = T | Volatile<T>;

/** Accepts either plain values or `Volatile` boxes for each volatile field of `T`. */
export type LiveFields<T> = {
  readonly [K in keyof T]: Exclude<T[K], undefined> extends Volatile<infer U> ? Live<U> | Extract<T[K], undefined> : T[K];
};

export type UnwrappedLive<T> = {
  readonly [K in keyof T]: Exclude<T[K], undefined> extends Volatile<infer U> ? VolatileSnapshot<U> | Extract<T[K], undefined> : T[K];
};

export function liveConfig<T extends object>(config: LiveFields<T>): UnwrappedLive<T>;
export function liveConfig(config: object): object {
  return new Proxy(config, {
    get: (target, key, receiver) => readLive(Reflect.get(target, key, receiver)),
  });
}

/** Reads the current value from either a plain value or a `Volatile` box. */
export function readLive<T extends string | number | boolean | bigint | symbol | null | undefined>(value: Live<T>): T;
export function readLive<T>(value: Volatile<T>): VolatileSnapshot<T>;
export function readLive<T>(value: Live<T>): T | VolatileSnapshot<T>;
export function readLive(value: unknown): unknown {
  return isVolatile(value) ? value.get() : value;
}

export type Schema<T> = NonNullable<Component.Base<T>["Config"]>;

/** Reads one field from the raw config; throws ConfigIssue when the value is wrong. */
export type Field<T> = (value: unknown) => T;

type Issue = { message: string; path?: PropertyKey[] };

export class ConfigIssue extends Error {
  override name = "ConfigIssue";
  readonly issues: readonly Issue[];

  constructor(message: string, issues?: readonly Issue[]) {
    super(message);
    this.issues = issues ?? [{ message }];
  }
}

export interface ConfigNodeMeta {
  readonly kind: "volatile" | "object";
  readonly hasVolatile: boolean;
  readonly fields?: Readonly<Record<string, ConfigNodeMeta>>;
  readonly defaultValue?: Readonly<Record<string, unknown>>;
}

const kConfigMeta = Symbol.for("pol.config.meta");
const FIXED_PATH_ERR = "volatile field is only allowed at fixed object paths";

function getMeta(target: object): ConfigNodeMeta | undefined {
  return Reflect.get(target, kConfigMeta) as ConfigNodeMeta | undefined;
}

function attachMeta<F extends object>(target: F, meta: ConfigNodeMeta): F {
  Object.defineProperty(target, kConfigMeta, { value: meta, enumerable: false });
  return target;
}

function validateWith<T>(read: Field<T>, input: unknown): { value: T } | { issues: readonly Issue[] } {
  try {
    return { value: read(input) };
  } catch (err) {
    if (!(err instanceof ConfigIssue)) throw err;
    return { issues: err.issues };
  }
}

function attachStandard<T, F extends Field<T>>(read: F): F & Schema<T> {
  return Object.assign(read, {
    "~standard": {
      version: 1 as const,
      vendor: "pol",
      validate: (input: unknown) => validateWith(read, input),
    },
  });
}

/** A schema for a config object with exactly these fields. A missing config is `{}`. */
export function fields<T extends object>(shape: { [K in keyof T]-?: Field<T[K]> }): Schema<T> & Field<T> {
  const fieldMetas: Record<string, ConfigNodeMeta> = {};
  let hasVolatile = false;
  for (const [key, child] of Object.entries(shape) as [string, Field<unknown>][]) {
    const meta = getMeta(child);
    if (meta) {
      fieldMetas[key] = meta;
      if (meta.hasVolatile) hasVolatile = true;
    }
  }
  const read: Field<T> = (input: unknown) => {
    const raw = input ?? {};
    if (typeof raw !== "object" || Array.isArray(raw)) throw new ConfigIssue("config must be an object");
    const issues: Issue[] = [];
    const out: Record<string, unknown> = {};
    for (const key of Object.keys(raw)) {
      if (!Object.hasOwn(shape, key)) issues.push({ message: `unknown field ${key}`, path: [key] });
    }
    for (const [key, child] of Object.entries(shape) as [string, Field<unknown>][]) {
      try {
        const value = child(Object.hasOwn(raw, key) ? (raw as Record<string, unknown>)[key] : undefined);
        if (!getMeta(child) && volatileEntries(value).length > 0) {
          issues.push({ message: FIXED_PATH_ERR, path: [key] });
          continue;
        }
        if (value !== undefined) out[key] = value;
      } catch (err) {
        if (!(err instanceof ConfigIssue)) throw err;
        for (const issue of err.issues) {
          issues.push({ message: issue.message, path: [key, ...(issue.path ?? [])] });
        }
      }
    }
    if (issues.length) throw new ConfigIssue(issues[0]?.message ?? "invalid config", issues);
    return out as T;
  };
  return attachMeta(attachStandard(read), {
    kind: "object",
    hasVolatile,
    fields: fieldMetas,
    defaultValue: {},
  });
}

function required<T>(value: unknown, fallback: T | undefined): unknown {
  if (value !== undefined) return value;
  if (fallback === undefined) throw new ConfigIssue("required");
  return fallback;
}

export const field = {
  string(fallback?: string): Field<string> {
    return (value) => {
      const v = required(value, fallback);
      if (typeof v !== "string") throw new ConfigIssue("must be a string");
      return v;
    };
  },

  integer(min: number, max: number, fallback?: number): Field<number> {
    return (value) => {
      const v = required(value, fallback);
      if (typeof v !== "number" || !Number.isInteger(v) || v < min || v > max) {
        throw new ConfigIssue(`must be an integer from ${min} to ${max}`);
      }
      return v;
    };
  },

  boolean(fallback: boolean): Field<boolean> {
    return (value) => {
      const v = required(value, fallback);
      if (typeof v !== "boolean") throw new ConfigIssue("must be true or false");
      return v;
    };
  },

  strings(fallback: readonly string[]): Field<string[]> {
    return (value) => {
      const v = required(value, fallback);
      if (!Array.isArray(v) || !v.every((s) => typeof s === "string")) throw new ConfigIssue("must be a list of strings");
      return [...v];
    };
  },

  list<T>(item: Field<T>, fallback?: readonly T[]): Field<T[]> {
    if (getMeta(item)?.hasVolatile) throw new ConfigIssue(FIXED_PATH_ERR);
    return (value) => {
      const v = required(value, fallback);
      if (!Array.isArray(v)) throw new ConfigIssue("must be a list");
      return v.map((raw, i) => {
        try {
          const parsed = item(raw);
          if (volatileEntries(parsed).length > 0) throw new ConfigIssue(FIXED_PATH_ERR);
          return parsed;
        } catch (err) {
          if (!(err instanceof ConfigIssue)) throw err;
          const issues = err.issues.map((issue) => ({ message: issue.message, path: [i, ...(issue.path ?? [])] }));
          throw new ConfigIssue(issues[0]?.message ?? err.message, issues);
        }
      });
    };
  },

  optional<T>(read: Field<T>): Field<T | undefined> {
    if (getMeta(read)?.hasVolatile) {
      throw new ConfigIssue("volatile field cannot be wrapped in field.optional; wrap field.optional inside field.volatile");
    }
    return (value) => (value === undefined ? undefined : read(value));
  },

  volatile<T>(read: Field<T>): Field<Volatile<T>> & Schema<Volatile<T>> {
    const meta = getMeta(read);
    if (meta?.kind === "volatile") throw new ConfigIssue("field is already volatile");
    if (meta?.hasVolatile) throw new ConfigIssue("nested volatile field is not allowed");
    const wrapped: Field<Volatile<T>> = (value) => {
      const parsed = read(value);
      if (volatileEntries(parsed).length > 0) {
        throw new ConfigIssue("nested volatile field is not allowed");
      }
      try {
        return createVolatile(parsed);
      } catch (err) {
        if (err instanceof TypeError) throw new ConfigIssue(err.message);
        throw err;
      }
    };
    return attachMeta(attachStandard(wrapped), { kind: "volatile", hasVolatile: true });
  },
};
