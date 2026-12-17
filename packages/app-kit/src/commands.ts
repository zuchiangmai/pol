import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CommandConfirm,
  type CommandContext,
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
  type IdempotencyEntry,
  type IdempotencyRecord,
  type IdempotencyStore,
  isCommandMap,
  isCommandSpec,
  type MapFieldDescription,
  type Prompt,
  toJsonSchema,
} from "@pol/contract/outcome";
import { MALFORMED } from "@pol/contract/refusal";
import { Cid, descriptionProblem, type FieldDescription, fromHex, sha256, toHex, utf8, type Value, valueProblem } from "@pol/zu";
import { unwrapOutcome } from "./outcome.ts";
import type { ObjectSchema, Schema } from "./schema.ts";
import { clockNow } from "./time.ts";

export {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CommandConfirm,
  type CommandContext,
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
  type IdempotencyEntry,
  type IdempotencyRecord,
  type IdempotencyStore,
  isCommandMap,
  isCommandSpec,
  type MapFieldDescription,
  type Prompt,
  toJsonSchema,
};

export type CommandProgressEvent = Readonly<Record<string, unknown>>;

export interface CommandRunContext extends CommandEnv {
  readonly emit?: ((event: CommandProgressEvent) => void) | undefined;
}

export type NextStepResolver = string | ((code: ActionErrorCode, error: ActionError) => string | undefined);

/** Options passed to `defineCommands` for app scoping and write-idempotency persistence. */
export interface DefineCommandsOptions {
  readonly app?: string | undefined;
  readonly idempotencyStore?: IdempotencyStore | undefined;
  readonly now?: (() => number) | undefined;
  readonly nextStep?: NextStepResolver | undefined;
}

const DEFAULT_NEXT_STEP: Readonly<Record<ActionErrorCode, string>> = {
  invalid: "Fix the input arguments and retry.",
  forbidden: "Sign in with a resident account and retry.",
  not_found: "Check the ID and retry.",
  conflict: "Refresh state and retry.",
  offline: "Reconnect to the city host and retry.",
  unavailable: "Reconnect to the city host and retry.",
  external_failed: "Check the external service and retry.",
  outcome_unknown: "Check state before retrying.",
  needs_approval: "Confirm the action and retry.",
};

/** Returns the default CLI/agent remediation guidance for an `ActionErrorCode`. */
export function defaultNextStepFor(code: ActionErrorCode): string {
  return DEFAULT_NEXT_STEP[code];
}

function resolveNextStep(error: ActionError, fallback?: NextStepResolver): string {
  if (error.nextStep !== undefined && error.nextStep !== "") return error.nextStep;
  const resolved = typeof fallback === "function" ? fallback(error.code, error) : fallback;
  if (resolved !== undefined && resolved !== "") return resolved;
  return DEFAULT_NEXT_STEP[error.code];
}

function attachExplicitNextStep<T>(outcome: ActionOutcome<T>, fallback?: NextStepResolver): ActionOutcome<T> {
  if (outcome.ok || fallback === undefined) return outcome;
  if (outcome.error.nextStep !== undefined && outcome.error.nextStep !== "") return outcome;
  const resolved = typeof fallback === "function" ? fallback(outcome.error.code, outcome.error) : fallback;
  if (resolved === undefined || resolved === "") return outcome;
  return { ok: false, error: { ...outcome.error, nextStep: resolved } };
}

function catchCommandError(err: unknown, fallback?: NextStepResolver): ActionOutcome<never> {
  const base = actionErrorOf(err);
  const nextStep = resolveNextStep(base, fallback);
  return {
    ok: false,
    error: base.nextStep === nextStep ? base : { ...base, nextStep },
  };
}

/** Runs `fn`, returning `{ ok: true, data }` or converting any thrown error into an `ActionOutcome` with a `nextStep`. */
export async function runCommand<T>(fn: () => Promise<T> | T, fallbackNextStep?: NextStepResolver): Promise<ActionOutcome<T>> {
  try {
    return { ok: true, data: await fn() };
  } catch (err) {
    return catchCommandError(err, fallbackNextStep);
  }
}

type AnyCommandFn = (...args: never[]) => Promise<ActionOutcome<unknown>>;
type AnyCommandEntry = CommandSpec | AnyCommandFn;

/** Extracts the argument type of a `CommandSpec` or bound command function. */
export type CommandArgs<S> =
  S extends CommandSpec<infer Args, infer _Ret>
    ? Args
    : S extends (args: infer Args, ...rest: never[]) => Promise<ActionOutcome<unknown>>
      ? Exclude<Args, undefined>
      : never;

/** Extracts the success payload type of a `CommandSpec` or bound command function. */
export type CommandData<S> =
  S extends CommandSpec<infer _Args, infer Ret> ? Ret : S extends (...args: never[]) => Promise<ActionOutcome<infer Ret>> ? Ret : never;

/** Direct async callable that unwraps a command's `ActionOutcome<Ret>` into `Promise<Ret>`. */
export type UnwrappedCommand<Args, Ret, Opts = CommandRunContext> = [Record<never, never>] extends [Args]
  ? (args?: Args, opts?: Opts) => Promise<Ret>
  : (args: Args, opts?: Opts) => Promise<Ret>;

type UnwrapBoundEntry<F> = F extends (args: infer Args, opts?: infer Opts) => Promise<ActionOutcome<infer Ret>>
  ? undefined extends Args
    ? (args?: Exclude<Args, undefined>, opts?: Opts) => Promise<Ret>
    : UnwrappedCommand<Args, Ret, Opts>
  : never;

/** Mapped record of throwing async command callers produced by `unwrapCommands`. */
export type UnwrappedCommands<C extends Readonly<Record<string, AnyCommandEntry>>> = {
  readonly [K in keyof C]: C[K] extends CommandSpec<infer Args, infer Ret>
    ? UnwrappedCommand<Args, Ret, CommandRunContext>
    : UnwrapBoundEntry<C[K]>;
};

/**
 * Wraps a `CommandMap` (or UI-bound command map) so each command resolves directly to its `data`
 * or throws an `OutcomeError` via `unwrapOutcome`.
 */
export function unwrapCommands<C extends Readonly<Record<string, AnyCommandEntry>>>(commands: C, app?: string): UnwrappedCommands<C> {
  const out: Record<string, unknown> = {};
  for (const [name, entry] of Object.entries(commands)) {
    if (typeof entry === "function") {
      const call = entry as (args?: Record<string, unknown>, opts?: unknown) => Promise<ActionOutcome<unknown>>;
      out[name] = (rawArgs?: Record<string, unknown>, opts?: unknown): Promise<unknown> => unwrapOutcome(call(rawArgs, opts));
    } else {
      out[name] = (rawArgs?: Record<string, unknown>, env?: CommandRunContext): Promise<unknown> => {
        const resolvedEnv = app !== undefined && env?.app === undefined ? { ...env, app } : env;
        return unwrapOutcome(entry.run(rawArgs ?? {}, resolvedEnv));
      };
    }
  }
  return Object.freeze(out) as UnwrappedCommands<C>;
}

const IDEMPOTENCY_CONFLICT_MESSAGE = "Idempotency key already used with different input.";
const TAG_BYTES = "__pol_bytes__";
const TAG_BIGINT = "__pol_bigint__";
const TAG_CID = "__pol_cid__";
const TAG_OBJECT = "__pol_obj__";
const RESERVED_TAGS = new Set<string>([TAG_BYTES, TAG_BIGINT, TAG_CID, TAG_OBJECT]);

export function isFinalizedOutcome(outcome: ActionOutcome<unknown>): boolean {
  return outcome.ok;
}

function canonicalString(value: unknown): string {
  if (value === null) return "null";
  if (typeof value === "boolean" || typeof value === "string") return JSON.stringify(value);
  if (typeof value === "number") return Number.isFinite(value) ? (Object.is(value, -0) ? "0" : JSON.stringify(value)) : "null";
  if (typeof value === "bigint") return `bigint:${JSON.stringify(value.toString())}`;
  if (value instanceof Uint8Array) return `bytes:${JSON.stringify(toHex(value))}`;
  if (Cid.isCid(value)) return `cid:${JSON.stringify(value.toString())}`;
  if (Array.isArray(value)) return `[${value.map((item) => canonicalString(item)).join(",")}]`;
  if (isPlainRecord(value)) {
    const keys = Object.keys(value)
      .filter((k) => value[k] !== undefined)
      .sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalString(value[k])}`).join(",")}}`;
  }
  return "null";
}

/** Computes a deterministic SHA-256 hex digest of a command's canonical arguments object. */
export function hashCommandInput(input: Readonly<Record<string, unknown>>): string {
  return toHex(sha256(utf8(canonicalString(input))));
}

function encodeJsonValue(value: unknown): unknown {
  if (value instanceof Uint8Array) return { [TAG_BYTES]: toHex(value) };
  if (typeof value === "bigint") return { [TAG_BIGINT]: value.toString() };
  if (Cid.isCid(value)) return { [TAG_CID]: value.toString() };
  if (Array.isArray(value)) return value.map((item) => encodeJsonValue(item));
  if (isPlainRecord(value)) {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value)) {
      if (v !== undefined) out[k] = encodeJsonValue(v);
    }
    const keys = Object.keys(out);
    if (keys.length === 1 && keys[0] !== undefined && RESERVED_TAGS.has(keys[0])) {
      return { [TAG_OBJECT]: out };
    }
    return out;
  }
  return value;
}

function decodeJsonRecord(record: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(record)) {
    out[k] = decodeJsonValue(v);
  }
  return out;
}

function decodeJsonValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map((item) => decodeJsonValue(item));
  if (isPlainRecord(value)) {
    const keys = Object.keys(value);
    if (keys.length === 1) {
      const wrapped = value[TAG_OBJECT];
      if (isPlainRecord(wrapped)) return decodeJsonRecord(wrapped);
      const bytesHex = value[TAG_BYTES];
      if (typeof bytesHex === "string") return fromHex(bytesHex);
      const bigText = value[TAG_BIGINT];
      if (typeof bigText === "string") return BigInt(bigText);
      const cidText = value[TAG_CID];
      if (typeof cidText === "string") return Cid.parse(cidText);
    }
    return decodeJsonRecord(value);
  }
  return value;
}

/** Serializes an `ActionOutcome` to JSON text while preserving `Uint8Array`, `bigint`, `Cid`, and `void` payloads. */
export function serializeActionOutcome(outcome: ActionOutcome<unknown>): string {
  return JSON.stringify(encodeJsonValue(outcome));
}

function isActionError(value: unknown): value is ActionError {
  return (
    isPlainRecord(value) && typeof value.code === "string" && typeof value.retryable === "boolean" && typeof value.messageKey === "string"
  );
}

/** Deserializes an `ActionOutcome` previously encoded by `serializeActionOutcome`. */
export function deserializeActionOutcome(raw: string): ActionOutcome<unknown> {
  const parsed = decodeJsonValue(JSON.parse(raw));
  if (isPlainRecord(parsed) && parsed.ok === true) {
    return { ok: true, data: parsed.data };
  }
  if (isPlainRecord(parsed) && parsed.ok === false && isActionError(parsed.error)) {
    return { ok: false, error: parsed.error };
  }
  throw new Error("Invalid serialized ActionOutcome payload.");
}

/** Creates an in-memory `IdempotencyStore` with atomic first-write-wins semantics. */
export function createMemoryIdempotencyStore(): IdempotencyStore {
  const entries = new Map<string, IdempotencyEntry>();
  const keyOf = (app: string, command: string, key: string): string => `${app}\0${command}\0${key}`;
  return {
    get(app, command, key) {
      return entries.get(keyOf(app, command, key));
    },
    set(record) {
      const k = keyOf(record.app, record.command, record.key);
      if (entries.has(k)) return;
      entries.set(k, {
        requestHash: record.requestHash,
        outcome: record.outcome,
        createdAt: record.createdAt,
      });
    },
  };
}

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
  readonly nextStep?: NextStepResolver | undefined;
  readonly toModelOutput?: ((result: NoInfer<Ret>) => string) | undefined;
  readonly run: (args: Args, env?: CommandRunContext) => Promise<ActionOutcome<Ret>>;
}

/** Longest text an assistant reads from one command result before it is cut with a hint. */
export const MODEL_PREVIEW_CHARS = 4000;

/** Bounds a command result for an assistant: text over `max` characters is cut and ends with the count left out and `hint`. */
export function modelPreview(text: string, hint: string, max = MODEL_PREVIEW_CHARS): string {
  const chars = [...text];
  if (chars.length <= max) return text;
  return `${chars.slice(0, max).join("")}\n… ${chars.length - max} more characters not shown. ${hint}`;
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

function extractFaultyField(problem: string, prefix = "input."): string | undefined {
  if (!problem.startsWith(prefix)) return undefined;
  const rest = problem.slice(prefix.length);
  const token = /^([^\s.[\]]+)/.exec(rest)?.[1];
  return token && token.length > 0 ? token : undefined;
}

interface BoundaryMessages {
  readonly nonMap: string;
  readonly valueMismatch: (problem: string, field: string | undefined) => string;
  readonly shapeMismatch: (field: string | undefined, fieldDoc: string | undefined) => string;
}

function validateBoundaryMap(
  candidate: unknown,
  fieldDesc: MapFieldDescription,
  schema: Schema<unknown> | undefined,
  at: "input" | "output",
  messages: BoundaryMessages,
): ActionOutcome<never> | undefined {
  if (!isPlainRecord(candidate)) {
    return {
      ok: false,
      error: {
        code: "invalid",
        retryable: false,
        messageKey: MALFORMED,
        nextStep: messages.nonMap,
      },
    };
  }
  const vp = valueProblem(fieldDesc, toDrislCandidate(candidate), at);
  if (vp !== undefined) {
    const field = extractFaultyField(vp, `${at}.`);
    return {
      ok: false,
      error: {
        code: "invalid",
        ...(field !== undefined ? { field } : {}),
        retryable: false,
        messageKey: MALFORMED,
        nextStep: messages.valueMismatch(vp, field),
      },
    };
  }
  if (schema && !schema.is(candidate)) {
    const field = findFailedShapeField(schema, candidate);
    const fieldDoc = docOfField(fieldDesc, field);
    return {
      ok: false,
      error: {
        code: "invalid",
        ...(field !== undefined ? { field } : {}),
        retryable: false,
        messageKey: MALFORMED,
        nextStep: messages.shapeMismatch(field, fieldDoc),
      },
    };
  }
  return undefined;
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
      readonly nextStep?: NextStepResolver | undefined;
      readonly toModelOutput?: ((result: NoInfer<R[K]>) => string) | undefined;
      readonly run: (args: NoInfer<ResolvedArgs<A[K]>>, env?: CommandRunContext) => Promise<ActionOutcome<R[K]>>;
    };
  },
  options?: DefineCommandsOptions,
): { readonly [K in keyof A]: CommandSpec<ResolvedArgs<A[K]>, R[K]> } {
  const defaultStore = options?.idempotencyStore ?? createMemoryIdempotencyStore();
  const inFlight = new Map<string, Promise<void>>();
  const out: Record<string, CommandSpec> = {};
  for (const [name, def] of Object.entries(defs) as [string, CommandDefinition<unknown, unknown>][]) {
    const argsSchema = def.args;
    const argsField: MapFieldDescription = argsSchema
      ? (resolveMapField(argsSchema, `command "${name}" args`) as MapFieldDescription)
      : { type: "map" };
    const retSchema = isSchemaObject(def.ret) ? def.ret : undefined;
    const retField = resolveMapField(def.ret, `command "${name}" ret`);
    const fallbackNextStep = def.nextStep ?? options?.nextStep;

    const executeValidated = async (candidate: unknown, env?: CommandRunContext): Promise<ActionOutcome<unknown>> => {
      let outcome: ActionOutcome<unknown>;
      try {
        outcome = await def.run(candidate, env);
      } catch (err) {
        return catchCommandError(err, fallbackNextStep);
      }
      if (outcome.ok && retField) {
        const retError = validateBoundaryMap(outcome.data, retField, retSchema, "output", {
          nonMap: `Command "${name}" returned non-object data violating its ret schema.`,
          valueMismatch: (vp, field) =>
            field !== undefined
              ? `Command "${name}" returned invalid "${field}" output (${vp}).`
              : `Command "${name}" returned data violating its ret schema (${vp}).`,
          shapeMismatch: (field, fieldDoc) =>
            field !== undefined
              ? `Command "${name}" returned invalid "${field}" output${fieldDoc ? ` (${fieldDoc})` : ""}.`
              : `Command "${name}" returned data violating its ret schema.`,
        });
        if (retError) return retError;
      }
      return attachExplicitNextStep(outcome, fallbackNextStep);
    };

    const spec: CommandSpec<unknown, unknown> = {
      doc: def.doc,
      effect: def.effect,
      args: argsField,
      ...(retField ? { ret: retField } : {}),
      ...(def.errs ? { errs: { ...def.errs } } : {}),
      ...(def.confirm !== undefined ? { confirm: def.confirm } : {}),
      ...(def.toModelOutput ? { toModelOutput: def.toModelOutput } : {}),
      async run(rawArgs: unknown, env?: CommandRunContext): Promise<ActionOutcome<unknown>> {
        const candidateRaw: unknown = rawArgs === undefined ? {} : rawArgs;
        if (!isPlainRecord(candidateRaw)) {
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
        const candidate: Readonly<Record<string, unknown>> = candidateRaw;
        const argsError = validateBoundaryMap(candidate, argsField, argsSchema, "input", {
          nonMap: "Pass an arguments object matching the command schema (input is not a map).",
          valueMismatch: (vp, field) =>
            field !== undefined ? `Pass a valid "${field}" argument (${vp}).` : `Pass arguments matching the command schema (${vp}).`,
          shapeMismatch: (field, fieldDoc) =>
            field !== undefined
              ? `Pass a valid "${field}" argument${fieldDoc ? ` (${fieldDoc})` : ""}.`
              : "Pass arguments matching the command schema.",
        });
        if (argsError) return argsError;
        const rawKey = spec.effect !== "read" ? env?.idempotencyKey?.trim() : undefined;
        const idemKey = rawKey && rawKey.length > 0 ? rawKey : undefined;
        if (!idemKey) {
          return executeValidated(candidate, env);
        }
        const store = env?.idempotencyStore ?? defaultStore;
        const appName = env?.app ?? options?.app ?? "";
        const flightKey = `${appName}\0${name}\0${idemKey}`;
        while (inFlight.has(flightKey)) {
          await inFlight.get(flightKey);
        }
        let releaseFlight!: () => void;
        const gate = new Promise<void>((resolve) => {
          releaseFlight = resolve;
        });
        inFlight.set(flightKey, gate);
        try {
          const requestHash = hashCommandInput(candidate);
          const existing = await store.get(appName, name, idemKey);
          if (existing) {
            if (existing.requestHash === requestHash) return existing.outcome;
            return {
              ok: false,
              error: {
                code: "conflict",
                retryable: false,
                messageKey: IDEMPOTENCY_CONFLICT_MESSAGE,
                nextStep: "Reuse the original arguments for this idempotency key or generate a new idempotency key.",
              },
            };
          }
          const outcome = await executeValidated(candidate, env);
          if (isFinalizedOutcome(outcome)) {
            const createdAt = (env?.now ?? options?.now ?? clockNow)();
            await store.set({
              app: appName,
              command: name,
              key: idemKey,
              requestHash,
              outcome,
              createdAt,
            });
          }
          return outcome;
        } finally {
          if (inFlight.get(flightKey) === gate) inFlight.delete(flightKey);
          releaseFlight();
        }
      },
    };
    out[name] = Object.freeze(spec);
  }
  validateCommandSpecs(out);
  return Object.freeze(out) as { readonly [K in keyof A]: CommandSpec<ResolvedArgs<A[K]>, R[K]> };
}
