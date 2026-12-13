import { defineCommands, type Schema, s } from "@pol/app-kit";
import type { ActionOutcome } from "@pol/contract/outcome";
import {
  CONFIG_KEYS,
  ConfigAccountChanged,
  ConfigSecurityError,
  ConfigValidationError,
  readCliConfig,
  setCliConfigValue,
  unsetCliConfigValue,
} from "./config-store.ts";
import { MAX_READ_TIMEOUT_MS } from "./flags.ts";

const key = s.doc(s.oneOf(...CONFIG_KEYS), "Saved CLI setting");
const scope = s.optional(
  s.doc(
    s.oneOf("device", "account"),
    "Select saved device or signed-in account defaults. Reads merge both by default. Writes default to device.",
  ),
);
const value: Schema<string | boolean | number> = {
  field: { type: "any" },
  is: (x): x is string | boolean | number => typeof x === "string" || typeof x === "boolean" || Number.isSafeInteger(x),
};
const nullable: Schema<string | boolean | number | null> = {
  field: { type: "any" },
  is: (x): x is string | boolean | number | null => x === null || value.is(x),
};
const defaults = s.object({
  city: s.optional(s.string()),
  host: s.optional(s.string()),
  local: s.optional(s.boolean()),
  daemon: s.optional(s.boolean()),
  readTimeoutMs: s.optional(s.int()),
});

export function createConfigCommands(getDataDir: () => string | undefined, activeDid: () => string | null) {
  async function apply<T>(action: (dir: string) => T): Promise<ActionOutcome<T>> {
    const dir = getDataDir();
    try {
      if (!dir) throw new Error("No device directory.");
      return { ok: true, data: action(dir) };
    } catch (err) {
      if (err instanceof ConfigAccountChanged) {
        return {
          ok: false,
          error: {
            code: "conflict",
            field: "expectedDid",
            retryable: false,
            messageKey: err.message,
            nextStep: "Check the active account.",
          },
        };
      }
      const invalid = err instanceof ConfigValidationError;
      return {
        ok: false,
        error: {
          code: invalid ? "invalid" : err instanceof ConfigSecurityError ? "forbidden" : "unavailable",
          retryable: false,
          messageKey: invalid ? err.message : "Can’t access CLI settings in this directory.",
          nextStep: invalid ? "Run pol config --help to check the value." : "Check this device’s CLI data directory and file permissions.",
        },
      };
    }
  }

  return defineCommands({
    list: {
      doc: "List saved CLI defaults in this device directory, excluding environment and launch overrides.",
      effect: "read",
      args: s.object({ scope }),
      ret: defaults,
      run: ({ scope }) => apply((dir) => readCliConfig(dir, scope, activeDid())),
    },
    get: {
      doc: "Read a saved CLI default. An unset key returns null.",
      effect: "read",
      args: s.object({ key, scope }),
      ret: s.object({ key, value: nullable }),
      run: ({ key, scope }) => apply((dir) => ({ key, value: readCliConfig(dir, scope, activeDid())[key] ?? null })),
    },
    set: {
      doc: "Save a default for later CLI launches. Restart MCP to apply startup defaults. The daemon setting does not start a process.",
      effect: "write",
      args: s.object({
        key,
        scope,
        value: s.doc(
          value,
          `City DID or URL, host URL, local or daemon boolean, or read timeout in milliseconds (1–${MAX_READ_TIMEOUT_MS})`,
        ),
      }),
      ret: s.object({ key, value }),
      run: ({ key, value, scope }) =>
        apply((dir) => ({ key, value: setCliConfigValue(dir, key, String(value), { scope, expectedDid: activeDid() }) })),
    },
    unset: {
      doc: "Clear a saved CLI default for subsequent launches. Restart MCP to apply startup defaults.",
      effect: "write",
      args: s.object({ key, scope }),
      ret: s.object({ key, unset: s.boolean() }),
      run: ({ key, scope }) =>
        apply((dir) => {
          unsetCliConfigValue(dir, key, { scope, expectedDid: activeDid() });
          return { key, unset: true };
        }),
    },
  });
}
