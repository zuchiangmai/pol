import { type FieldDescription, type FieldType, toJsonSchema } from "@pol/zu";
import { stepOf } from "./link.ts";
import type { WordValues } from "./refusal.ts";

export { type FieldDescription, type FieldType, toJsonSchema };

export type ActionErrorCode =
  | "invalid"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "offline"
  | "unavailable"
  | "external_failed"
  | "outcome_unknown"
  | "needs_approval";

/**
 * Why an action did not happen: `field` names the input at fault; `messageKey` is a source sentence (never raw error
 * text), said with `messageValues` for its placeholders; `nextStep` gives machine/CLI remediation guidance.
 */
export interface ActionError<C extends ActionErrorCode = ActionErrorCode> {
  readonly code: C;
  readonly field?: string;
  readonly retryable: boolean;
  readonly messageKey: string;
  readonly messageValues?: WordValues;
  readonly nextStep?: string;
}

/** What an action gives back instead of throwing: its data, or the error. */
export type ActionOutcome<T = void, E extends ActionError = ActionError> =
  | Readonly<{ ok: true; data: T }>
  | Readonly<{ ok: false; error: E }>;

/** Confirmation prompt shown before a sensitive command executes. */
export interface Prompt {
  readonly title: string;
  readonly rows: readonly (readonly [label: string, value: string])[];
  readonly yes: string;
}

/** A protocol `map` field description (`@pol/zu` svc.md) describing command `args` or `ret`. */
export interface MapFieldDescription extends FieldDescription {
  type: "map";
  fields?: { [name: string]: FieldDescription };
  req?: string[];
  doc?: string;
}

/**
 * What a command does: `read` only reads; `draft` makes something unpublished that no one else sees take effect;
 * `write` changes shared state or reaches outside, so an assistant needs a person's approval first.
 */
export type CommandEffect = "read" | "draft" | "write";

/** Whether `value` is a command effect. */
export function isCommandEffect(value: unknown): value is CommandEffect {
  return value === "read" || value === "draft" || value === "write";
}

/** Persisted outcome entry stored for an idempotent write command invocation. */
export interface IdempotencyEntry {
  readonly requestHash: string;
  readonly outcome: ActionOutcome<unknown>;
  readonly createdAt: number;
}

/** Full key + value record written into an `IdempotencyStore`. */
export interface IdempotencyRecord extends IdempotencyEntry {
  readonly app: string;
  readonly command: string;
  readonly key: string;
}

/** Persistence adapter for first-class command write idempotency keyed by `(app, command, key)`. */
export interface IdempotencyStore {
  get(app: string, command: string, key: string): IdempotencyEntry | undefined | Promise<IdempotencyEntry | undefined>;
  set(record: IdempotencyRecord): void | Promise<void>;
}

/** Execution context passed to a command invocation. */
export interface CommandEnv {
  readonly signal?: AbortSignal | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly idempotencyStore?: IdempotencyStore | undefined;
  readonly app?: string | undefined;
  readonly now?: (() => number) | undefined;
}

/** Alias for `CommandEnv` used by command dispatch callers. */
export type CommandContext = CommandEnv;

/** Confirmation policy for a command: `true` for default confirmation, or a prompt builder over typed `Args`. */
export type CommandConfirm<Args = Record<string, unknown>> = boolean | { confirm(args: Args): Prompt }["confirm"];

/** Static serializable metadata of a command without its runtime handler. */
export interface CommandDescriptor {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly args: MapFieldDescription;
  readonly ret?: MapFieldDescription;
  readonly errs?: Readonly<Record<string, string>>;
  readonly confirm?: boolean;
}

/** Map of command names to their static serializable metadata. */
export type CommandDescriptorMap = Readonly<Record<string, CommandDescriptor>>;

/** Shared metadata shape satisfied by both live `CommandSpec`s and precompiled `CommandDescriptor`s. */
export interface CommandMeta {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly args: MapFieldDescription;
  readonly ret?: MapFieldDescription;
  readonly errs?: Readonly<Record<string, string>>;
  readonly confirm?: unknown;
}

/** Runtime specification of a plugin command: schema metadata, confirmation policy, and async `ActionOutcome` handler. */
export interface CommandSpec<Args = Record<string, unknown>, Ret = unknown> {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly args: MapFieldDescription;
  readonly ret?: MapFieldDescription;
  readonly errs?: Readonly<Record<string, string>>;
  readonly confirm?: CommandConfirm<Args>;
  /** A short text for a model in place of the full result, which still goes to the page and `--json`. */
  toModelOutput?(result: Ret): string;
  run(args: Args, env?: CommandEnv): Promise<ActionOutcome<Ret>>;
}

/** Map of command names exposed on `model.commands`. */
export type CommandMap = Readonly<Record<string, CommandSpec>>;

/** JSON Schema tool definition generated from a command for MCP and AI tool-calling. */
export interface CommandToolJsonSchema {
  readonly name: string;
  readonly description: string;
  readonly effect: CommandEffect;
  readonly confirm?: boolean;
  readonly inputSchema: Record<string, unknown>;
  readonly outputSchema?: Record<string, unknown>;
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function isMapField(value: unknown): value is MapFieldDescription {
  return isPlainObject(value) && value.type === "map";
}

function isErrsMap(value: unknown): value is Readonly<Record<string, string>> {
  return isPlainObject(value) && Object.values(value).every((v) => typeof v === "string");
}

/** Whether `value` is a valid runtime `CommandSpec`. */
export function isCommandSpec(value: unknown): value is CommandSpec {
  if (!isPlainObject(value)) return false;
  if (typeof value.doc !== "string") return false;
  if (!isCommandEffect(value.effect)) return false;
  if (!isMapField(value.args)) return false;
  if (value.ret !== undefined && !isMapField(value.ret)) return false;
  if (value.errs !== undefined && !isErrsMap(value.errs)) return false;
  if (value.confirm !== undefined && typeof value.confirm !== "boolean" && typeof value.confirm !== "function") return false;
  if (value.toModelOutput !== undefined && typeof value.toModelOutput !== "function") return false;
  return typeof value.run === "function";
}

/** Whether `value` is a map of valid runtime `CommandSpec` entries. */
export function isCommandMap(value: unknown): value is CommandMap {
  return isPlainObject(value) && Object.values(value).every(isCommandSpec);
}

/** Extracts pure JSON-serializable `CommandDescriptor` metadata from a command spec. */
export function commandDescriptorOf(spec: CommandMeta): CommandDescriptor {
  return {
    doc: spec.doc,
    effect: spec.effect,
    args: JSON.parse(JSON.stringify(spec.args)) as MapFieldDescription,
    ...(spec.ret ? { ret: JSON.parse(JSON.stringify(spec.ret)) as MapFieldDescription } : {}),
    ...(spec.errs && Object.keys(spec.errs).length > 0 ? { errs: { ...spec.errs } } : {}),
    ...(spec.confirm ? { confirm: true } : {}),
  };
}

/** Extracts a pure JSON-serializable `CommandDescriptorMap` from a command map. */
export function commandDescriptorsOf(commands: Readonly<Record<string, CommandMeta>>): CommandDescriptorMap {
  return Object.fromEntries(Object.entries(commands).map(([name, spec]) => [name, commandDescriptorOf(spec)]));
}

/** Converts an app's commands (runtime `CommandMap` or precompiled `CommandDescriptorMap`) into MCP/AI JSON Schema tool specs. */
export function commandToolsJsonSchema(appName: string, commands: Readonly<Record<string, CommandMeta>>): CommandToolJsonSchema[] {
  return Object.entries(commands).map(([call, spec]) => {
    const errEntries = spec.errs ? Object.entries(spec.errs) : [];
    const description =
      errEntries.length > 0 ? `${spec.doc} (Errors: ${errEntries.map(([word, text]) => `${word}: ${text}`).join("; ")})` : spec.doc;
    return {
      name: `${appName}.${call}`,
      description,
      effect: spec.effect,
      ...(spec.confirm ? { confirm: true } : {}),
      inputSchema: toJsonSchema(spec.args),
      ...(spec.ret ? { outputSchema: toJsonSchema(spec.ret) } : {}),
    };
  });
}

const SAID: Readonly<Record<string, string>> = {
  offline: "You’re offline.",
  timeout: "The city’s server didn’t respond in time.",
  busy: "The city’s server is busy. It will try again automatically.",
  stale: "The city’s records just changed. Try again.",
  full: "You’ve used up your storage in this city.",
  big: "This is too large for the city to accept.",
  auth: "Sign in first.",
  unregistered: "This identity isn’t registered. Register it again first.",
  registering: "Registering with PLC. Try again in a moment.",
  bad: "This entry isn’t valid, so the city won’t accept it.",
  deny: "The city doesn’t accept this entry.",
  closed: "This city is closed and can only be viewed.",
  none: "The city doesn’t offer this.",
  broken: "Something went wrong here.",
  needs_approval: "This action needs confirmation.",
  outcome_unknown: "The city’s server didn’t respond in time.",
};

const CODE: Readonly<Record<string, ActionErrorCode>> = {
  offline: "offline",
  timeout: "offline",
  busy: "unavailable",
  registering: "unavailable",
  stale: "conflict",
  full: "unavailable",
  big: "invalid",
  bad: "invalid",
  none: "not_found",
  broken: "unavailable",
  needs_approval: "needs_approval",
  outcome_unknown: "outcome_unknown",
};

const BROKEN = "Something went wrong here.";

const SERVICE_FULL = "This service has reached its usage limit. Try again later.";

const wordOf = (err: object): string | undefined => {
  const word = (err as { readonly word?: unknown }).word;
  return typeof word === "string" && word !== "" ? word : undefined;
};

const nextStepOf = (err: object): string | undefined => {
  const nextStep = (err as { readonly nextStep?: unknown }).nextStep;
  return typeof nextStep === "string" && nextStep !== "" ? nextStep : undefined;
};

const fromService = (err: object): boolean => typeof (err as { readonly service?: unknown }).service === "string";

const wordsOf = (err: object): { readonly s: string; readonly values?: WordValues } | undefined => {
  const words = (err as { readonly words?: unknown }).words;
  if (typeof words !== "object" || words === null) return undefined;
  const s = (words as { readonly s?: unknown }).s;
  const values = (words as { readonly values?: unknown }).values;
  if (typeof s !== "string" || s === "") return undefined;
  return typeof values === "object" && values !== null && Object.keys(values).length > 0 ? { s, values: values as WordValues } : { s };
};

/**
 * The error an action reports for something thrown under it. A host's word (`auth`, `deny`, `offline`…) keeps its step:
 * a refusal or sign-in is `forbidden` and not retried, as is a word the software does not know; no network or a busy
 * host may be retried. A `refusal` keeps its source sentence. Anything else is a fault, said in one sentence: raw error
 * text never becomes the message key.
 */
export function actionErrorOf(err: unknown): ActionError {
  if (typeof err === "object" && err !== null) {
    const nextStep = nextStepOf(err);
    const word = wordOf(err);
    if (word !== undefined) {
      const step = stepOf(word);
      return {
        code: (Object.hasOwn(CODE, word) ? CODE[word] : undefined) ?? "forbidden",
        retryable: step === "wait" || step === "again",
        messageKey:
          word === "full" && fromService(err)
            ? SERVICE_FULL
            : ((Object.hasOwn(SAID, word) ? SAID[word] : undefined) ?? (SAID.deny as string)),
        ...(nextStep !== undefined ? { nextStep } : {}),
      };
    }
    const words = wordsOf(err);
    if (words) {
      return {
        code: "conflict",
        retryable: false,
        messageKey: words.s,
        ...(words.values ? { messageValues: words.values } : {}),
        ...(nextStep !== undefined ? { nextStep } : {}),
      };
    }
  }
  return { code: "unavailable", retryable: true, messageKey: BROKEN };
}
