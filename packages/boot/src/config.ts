// A plugin's `Config`, in the form Cordis validates (Standard Schema v1).
// Imports nothing from the loader, so device plugins can use it in the browser.
// A wrong value fails the plugin as it loads; an unknown field is wrong too.

import type { Component } from "cordis";

export type Schema<T> = NonNullable<Component.Base<T>["Config"]>;

/** Reads one field from the raw config; throws ConfigIssue when the value is wrong. */
export type Field<T> = (value: unknown) => T;

export class ConfigIssue extends Error {
  override name = "ConfigIssue";
}

type Issue = { message: string; path?: PropertyKey[] };

/** A schema for a config object with exactly these fields. A missing config is `{}`. */
export function fields<T extends object>(shape: { [K in keyof T]-?: Field<T[K]> }): Schema<T> {
  return {
    "~standard": {
      version: 1,
      vendor: "pol",
      validate(input: unknown) {
        const raw = input ?? {};
        if (typeof raw !== "object" || Array.isArray(raw)) return { issues: [{ message: "config must be an object" }] };
        const issues: Issue[] = [];
        const out: Record<string, unknown> = {};
        for (const key of Object.keys(raw)) {
          if (!Object.hasOwn(shape, key)) issues.push({ message: `unknown field ${key}`, path: [key] });
        }
        for (const [key, read] of Object.entries(shape) as [string, Field<unknown>][]) {
          try {
            const value = read((raw as Record<string, unknown>)[key]);
            if (value !== undefined) out[key] = value;
          } catch (err) {
            if (!(err instanceof ConfigIssue)) throw err;
            issues.push({ message: err.message, path: [key] });
          }
        }
        return issues.length ? { issues } : { value: out as T };
      },
    },
  } as Schema<T>;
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

  /** The field may be left out; then the plugin sees `undefined`. */
  optional<T>(read: Field<T>): Field<T | undefined> {
    return (value) => (value === undefined ? undefined : read(value));
  },
};
