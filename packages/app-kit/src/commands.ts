import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CommandConfirm,
  type CommandDescriptor,
  type CommandDescriptorMap,
  type CommandEffect,
  type CommandEnv,
  type CommandMap,
  type CommandMeta,
  type CommandSpec,
  type CommandToolJsonSchema,
  commandDescriptorOf,
  commandDescriptorsOf,
  commandToolsJsonSchema,
  isCommandMap,
  isCommandSpec,
  type MapFieldDescription,
  type Prompt,
  toJsonSchema,
} from "@pol/contract/outcome";
import { MALFORMED } from "@pol/contract/refusal";
import { Cid, descriptionProblem, type FieldDescription, type Value, valueProblem } from "@pol/zu";
import type { ObjectSchema, Schema } from "./schema.ts";

export {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CommandConfirm,
  type CommandDescriptor,
  type CommandDescriptorMap,
  type CommandEffect,
  type CommandEnv,
  type CommandMap,
  type CommandMeta,
  type CommandSpec,
  type CommandToolJsonSchema,
  commandDescriptorOf,
  commandDescriptorsOf,
  commandToolsJsonSchema,
  isCommandMap,
  isCommandSpec,
  type MapFieldDescription,
  type Prompt,
  toJsonSchema,
};

type EmptyArgs = Readonly<Record<never, never>>;
type ResolvedArgs<T> = unknown extends T ? EmptyArgs : T;

/** Authoring input for a single command passed to `defineCommands({...})`. */
export interface CommandDefinition<Args = EmptyArgs, Ret = unknown> {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly args?: Schema<Args> | undefined;
  readonly ret?: Schema<unknown> | MapFieldDescription | undefined;
  readonly errs?: Readonly<Record<string, string>> | undefined;
  readonly confirm?: CommandConfirm<Args> | undefined;
  readonly run: (args: Args, env?: CommandEnv) => Promise<ActionOutcome<Ret>>;
}

const COMMAND_NAME = /^[a-z][a-zA-Z0-9-]{0,31}$/;

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Cid.isCid(value)) return false;
  const proto: unknown = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSchemaObject(value: unknown): value is Schema<unknown> {
  return value !== null && typeof value === "object" && typeof (value as { is?: unknown }).is === "function";
}

function toSvcWord(raw: string): string {
  const kebab = raw
    .replace(/([a-z0-9])([A-Z])/g, "$1-$2")
    .replace(/_/g, "-")
    .toLowerCase()
    .replace(/[^a-z0-9-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return (kebab || "cmd").slice(0, 32);
}

function resolveMapField(raw: Schema<unknown> | MapFieldDescription | undefined, label: string): MapFieldDescription | undefined {
  if (raw === undefined) return undefined;
  if (isSchemaObject(raw)) {
    const field = raw.field;
    if (!field || (field as { type?: unknown }).type !== "map") {
      throw new Error(`${label} must be an object schema (s.object(...)) producing a map field description`);
    }
    return field as MapFieldDescription;
  }
  if ((raw as { type?: unknown }).type !== "map") {
    throw new Error(`${label} must have type "map"`);
  }
  return raw;
}

function toDrislCandidate(value: unknown): Value {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "bigint" ||
    typeof value === "string" ||
    value instanceof Uint8Array ||
    Cid.isCid(value)
  ) {
    return value;
  }
  if (Array.isArray(value)) {
    return value.map((item) => toDrislCandidate(item));
  }
  if (isPlainRecord(value)) {
    const out: Record<string, Value> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = toDrislCandidate(v);
    }
    return out;
  }
  return null;
}

function extractFaultyField(problem: string): string | undefined {
  if (!problem.startsWith("input.")) return undefined;
  const rest = problem.slice("input.".length);
  const token = /^([^\s.[\]]+)/.exec(rest)?.[1];
  return token && token.length > 0 ? token : undefined;
}

function findFailedShapeField(schema: Schema<unknown> | undefined, candidate: unknown): string | undefined {
  if (!schema || !isPlainRecord(candidate)) return undefined;
  const shape = (schema as Partial<ObjectSchema<unknown>>).shape;
  if (!shape) return undefined;
  for (const [key, prop] of Object.entries(shape)) {
    if (!prop.is(candidate[key])) return key;
  }
  return undefined;
}

function docOfField(argsField: MapFieldDescription, fieldName: string | undefined): string | undefined {
  if (fieldName === undefined) return undefined;
  const sub: FieldDescription | undefined = argsField.fields?.[fieldName];
  return sub && typeof sub.doc === "string" && sub.doc !== "" ? sub.doc : undefined;
}

function validateCommandSpecs(specs: Record<string, CommandSpec>): void {
  const entries = Object.entries(specs);
  if (entries.length === 0) return;
  const calls: Record<string, Record<string, unknown>> = {};
  for (const [name, spec] of entries) {
    if (!COMMAND_NAME.test(name)) {
      throw new Error(`command "${name}" must match /^[a-z][a-zA-Z0-9-]{0,31}$/`);
    }
    if (spec.doc.trim() === "") {
      throw new Error(`command "${name}" requires a non-empty doc description`);
    }
    const callKey = toSvcWord(name);
    const errs = spec.errs ? Object.fromEntries(Object.entries(spec.errs).map(([word, text]) => [toSvcWord(word), text])) : undefined;
    calls[callKey] = {
      doc: spec.doc,
      args: spec.args,
      ...(spec.ret ? { ret: spec.ret } : {}),
      ...(errs && Object.keys(errs).length > 0 ? { errs } : {}),
    };
  }
  const problem = descriptionProblem({ $type: "svc", v: 1, name: "commands", calls });
  if (problem !== undefined) {
    throw new Error(`invalid command description: ${problem}`);
  }
}

/**
 * Declares an app's CLI/MCP/GUI commands from `s.object(...)` schemas: validates `args` with both `@pol/zu`
 * `valueProblem` and `schema.is` at the boundary, catches thrown `refusal()` / link errors via `actionErrorOf`,
 * and verifies every command's `FieldDescription` against `descriptionProblem`.
 */
export function defineCommands<A extends { readonly [K in keyof A]: unknown }, R extends { readonly [K in keyof A]: unknown }>(
  defs: {
    readonly [K in keyof A]: {
      readonly doc: string;
      readonly effect: CommandEffect;
      readonly args?: Schema<A[K]> | undefined;
      readonly ret?: Schema<unknown> | MapFieldDescription | undefined;
      readonly errs?: Readonly<Record<string, string>> | undefined;
      readonly confirm?: CommandConfirm<NoInfer<ResolvedArgs<A[K]>>> | undefined;
      readonly run: (args: NoInfer<ResolvedArgs<A[K]>>, env?: CommandEnv) => Promise<ActionOutcome<R[K]>>;
    };
  },
): { readonly [K in keyof A]: CommandSpec<ResolvedArgs<A[K]>, R[K]> } {
  const out: Record<string, CommandSpec> = {};
  for (const [name, def] of Object.entries(defs) as [string, CommandDefinition<unknown, unknown>][]) {
    const argsSchema = def.args;
    const argsField: MapFieldDescription = argsSchema
      ? (resolveMapField(argsSchema, `command "${name}" args`) as MapFieldDescription)
      : { type: "map" };
    const retField = resolveMapField(def.ret, `command "${name}" ret`);

    const spec: CommandSpec<unknown, unknown> = {
      doc: def.doc,
      effect: def.effect,
      args: argsField,
      ...(retField ? { ret: retField } : {}),
      ...(def.errs ? { errs: { ...def.errs } } : {}),
      ...(def.confirm !== undefined ? { confirm: def.confirm } : {}),
      async run(rawArgs: unknown, env?: CommandEnv): Promise<ActionOutcome<unknown>> {
        const candidate: unknown = rawArgs === undefined ? {} : rawArgs;
        if (!isPlainRecord(candidate)) {
          return {
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: MALFORMED,
              nextStep: "Pass an arguments object matching the command schema (input is not a map).",
            },
          };
        }
        const vp = valueProblem(argsField, toDrislCandidate(candidate), "input");
        if (vp !== undefined) {
          const field = extractFaultyField(vp);
          return {
            ok: false,
            error: {
              code: "invalid",
              ...(field !== undefined ? { field } : {}),
              retryable: false,
              messageKey: MALFORMED,
              nextStep:
                field !== undefined ? `Pass a valid "${field}" argument (${vp}).` : `Pass arguments matching the command schema (${vp}).`,
            },
          };
        }
        if (argsSchema && !argsSchema.is(candidate)) {
          const field = findFailedShapeField(argsSchema, candidate);
          const fieldDoc = docOfField(argsField, field);
          return {
            ok: false,
            error: {
              code: "invalid",
              ...(field !== undefined ? { field } : {}),
              retryable: false,
              messageKey: MALFORMED,
              nextStep:
                field !== undefined
                  ? `Pass a valid "${field}" argument${fieldDoc ? ` (${fieldDoc})` : ""}.`
                  : "Pass arguments matching the command schema.",
            },
          };
        }
        try {
          return await def.run(candidate, env);
        } catch (err) {
          return { ok: false, error: actionErrorOf(err) };
        }
      },
    };
    out[name] = Object.freeze(spec);
  }
  validateCommandSpecs(out);
  return Object.freeze(out) as { readonly [K in keyof A]: CommandSpec<ResolvedArgs<A[K]>, R[K]> };
}
