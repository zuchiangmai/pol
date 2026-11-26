// Services (specs/svc.md): what a host does for applications besides keeping
// records. Descriptions and their field descriptions, checking an input or an
// output against them, the bounds within which a description may change,
// turning a description into JSON Schema for AI (zumind 0095), and calling a
// host's services with fetch.

import type { BlobRef } from "./blob.ts";
import { Cid, DRISL } from "./cid.ts";
import { decode, encode, type Value, type ValueMap } from "./drisl.ts";

export type FieldType = "boolean" | "integer" | "string" | "bytes" | "link" | "blob" | "list" | "map" | "any";

export interface FieldDescription extends ValueMap {
  type: FieldType;
}

export interface CallDescription extends ValueMap {}

export interface Description extends ValueMap {
  $type: "svc";
  v: 1;
  name: string;
  calls: { [call: string]: CallDescription };
}

const NAME = /^[a-z][a-z0-9-]{0,31}$/;
const CALL = /^[a-z0-9-]{1,32}$/;
const TYPES: readonly FieldType[] = ["boolean", "integer", "string", "bytes", "link", "blob", "list", "map", "any"];

export function isServiceName(name: string): boolean {
  return NAME.test(name);
}

export function isCallName(name: string): boolean {
  return CALL.test(name);
}

function isMap(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v) && !(v instanceof Uint8Array) && !Cid.isCid(v);
}

/** Why a field description is not one, or undefined. */
function fieldProblem(f: unknown, at: string): string | undefined {
  if (!isMap(f)) return `${at} is not a map`;
  if (typeof f.type !== "string" || !TYPES.includes(f.type as FieldType)) return `${at}.type is not a type`;
  if (f.doc !== undefined && typeof f.doc !== "string") return `${at}.doc is not a string`;
  if (f.type === "list" && f.items !== undefined) return fieldProblem(f.items, `${at}.items`);
  if (f.type === "map") {
    if (f.fields !== undefined) {
      if (!isMap(f.fields)) return `${at}.fields is not a map`;
      for (const [name, sub] of Object.entries(f.fields)) {
        const p = fieldProblem(sub, `${at}.fields.${name}`);
        if (p) return p;
      }
    }
    if (f.req !== undefined && (!Array.isArray(f.req) || !f.req.every((r) => typeof r === "string")))
      return `${at}.req is not a list of names`;
  }
  return undefined;
}

/** Why `value` is not a description, or undefined when it is one. */
export function descriptionProblem(value: unknown): string | undefined {
  if (!isMap(value)) return "not a map";
  if (value.$type !== "svc") return "$type is not svc";
  if (value.v !== 1) return "v is not 1";
  if (typeof value.name !== "string" || !isServiceName(value.name)) return "name is not a service name";
  if (value.doc !== undefined && typeof value.doc !== "string") return "doc is not a string";
  if (!isMap(value.calls) || Object.keys(value.calls).length === 0) return "calls is not a map with at least one entry";
  for (const [call, d] of Object.entries(value.calls)) {
    if (!isCallName(call)) return `${call} is not a call name`;
    if (!isMap(d)) return `calls.${call} is not a map`;
    for (const side of ["args", "ret"] as const) {
      if (d[side] === undefined) continue;
      const p = fieldProblem(d[side], `calls.${call}.${side}`);
      if (p) return p;
      if ((d[side] as Record<string, unknown>).type !== "map") return `calls.${call}.${side} is not of type map`;
    }
    if (d.errs !== undefined) {
      if (!isMap(d.errs)) return `calls.${call}.errs is not a map`;
      for (const [word, text] of Object.entries(d.errs)) {
        if (!isCallName(word) || typeof text !== "string") return `calls.${call}.errs.${word} is not a word with a sentence`;
      }
    }
  }
  return undefined;
}

/** The CID a host states for the description it follows. */
export function descriptionCid(d: Description): Cid {
  return Cid.of(DRISL, encode(d));
}

function isBlobRef(v: Value): boolean {
  return (
    isMap(v) &&
    v.$type === "blob" &&
    Cid.isCid(v.ref) &&
    typeof v.mime === "string" &&
    v.mime.length > 0 &&
    (typeof v.size === "bigint" || (typeof v.size === "number" && Number.isSafeInteger(v.size) && v.size >= 0))
  );
}

/** Why `value` does not follow the field description, or undefined. Fields not described are ignored, as svc.md says. */
export function valueProblem(f: FieldDescription, value: Value, at = "input"): string | undefined {
  switch (f.type) {
    case "any":
      return undefined;
    case "boolean":
      return typeof value === "boolean" ? undefined : `${at} is not a boolean`;
    case "integer":
      return typeof value === "bigint" || (typeof value === "number" && Number.isSafeInteger(value))
        ? undefined
        : `${at} is not an integer`;
    case "string":
      return typeof value === "string" ? undefined : `${at} is not a string`;
    case "bytes":
      return value instanceof Uint8Array ? undefined : `${at} is not bytes`;
    case "link":
      return Cid.isCid(value) ? undefined : `${at} is not a link`;
    case "blob":
      return isBlobRef(value) ? undefined : `${at} is not a blob reference`;
    case "list": {
      if (!Array.isArray(value)) return `${at} is not a list`;
      if (f.items === undefined) return undefined;
      for (let i = 0; i < value.length; i++) {
        const p = valueProblem(f.items as FieldDescription, value[i] as Value, `${at}[${i}]`);
        if (p) return p;
      }
      return undefined;
    }
    case "map": {
      if (!isMap(value)) return `${at} is not a map`;
      for (const name of (f.req as string[] | undefined) ?? []) if (!(name in value)) return `${at}.${name} is missing`;
      const fields = (f.fields as { [k: string]: FieldDescription } | undefined) ?? {};
      for (const [name, sub] of Object.entries(fields)) {
        if (!(name in value)) continue;
        const p = valueProblem(sub, value[name] as Value, `${at}.${name}`);
        if (p) return p;
      }
      return undefined;
    }
  }
}

const EMPTY_MAP: FieldDescription = { type: "map" };

/** The input a call takes: its `args`, or an empty map. */
export function argsOf(d: Description, call: string): FieldDescription {
  return ((d.calls[call] as CallDescription | undefined)?.args as FieldDescription | undefined) ?? EMPTY_MAP;
}

/** The output a call gives back: its `ret`, or an empty map. */
export function retOf(d: Description, call: string): FieldDescription {
  return ((d.calls[call] as CallDescription | undefined)?.ret as FieldDescription | undefined) ?? EMPTY_MAP;
}

// ------------------------------------------------------- types from a description
//
// After AT Protocol's lex-cli (bluesky-social/atproto, packages/lex-cli), which writes TypeScript types from Lexicon
// documents. Here the types are read from the description itself: written with `service()`, a description keeps its
// literal shape, and the input and output of each call follow from it. There is no generated file to keep in step,
// and the description stays the one the host states by CID. The checks above still run on every call: a type says
// what this code sends and expects, not what another host or device sends.

/** A field description as written in code: readonly, so that literals fit. */
export type FieldShape =
  | { readonly type: "boolean" | "integer" | "string" | "bytes" | "link" | "blob" | "any"; readonly doc?: string }
  | { readonly type: "list"; readonly items?: FieldShape; readonly doc?: string }
  | {
      readonly type: "map";
      readonly fields?: { readonly [name: string]: FieldShape };
      readonly req?: readonly string[];
      readonly doc?: string;
    };

/** The `args` or `ret` of a call: always a map. */
export type MapShape = Extract<FieldShape, { readonly type: "map" }>;

/** A call as written in code. */
export interface CallShape {
  readonly doc?: string;
  readonly args?: MapShape;
  readonly ret?: MapShape;
  readonly errs?: { readonly [word: string]: string };
}

/**
 * A description as written in code. A part written apart from it, to be shared by several (as the `state` call of
 * keyed services), keeps its literal shape with `as const satisfies CallShape` (or `FieldShape`).
 */
export interface ServiceShape {
  readonly $type: "svc";
  readonly v: 1;
  readonly name: string;
  readonly doc?: string;
  readonly calls: { readonly [call: string]: CallShape };
}

declare const SHAPE: unique symbol;

/** A description that carries its literal shape for the type checker; at run time it is the description alone. */
export type TypedDescription<S extends ServiceShape = ServiceShape> = Description & { readonly [SHAPE]?: S };

function isTypedDescription<S extends ServiceShape>(shape: S): shape is S & TypedDescription<S> {
  return descriptionProblem(shape) === undefined;
}

/**
 * A description, checked once when the module loads, typed by its literal shape. A description that is not one
 * throws here rather than when a host loads it.
 */
export function service<const S extends ServiceShape>(shape: S): TypedDescription<S> {
  const problem = descriptionProblem(shape);
  if (problem || !isTypedDescription(shape)) throw new Error(`service ${shape.name}: not a description: ${problem}`);
  return shape;
}

/** The shape a description was written with: from `service()`, or a literal shape itself. */
type ShapeOf<S> = S extends { readonly [SHAPE]?: infer T } ? Exclude<T, undefined> : S;

type Flat<T> = { [K in keyof T]: T[K] } & {};

type FieldsOf<F> = F extends { readonly fields: infer P extends { readonly [name: string]: FieldShape } } ? P : Record<never, never>;
type ReqOf<F> = F extends { readonly req: infer R extends readonly string[] } ? R[number] : never;

/** A map's value: the names in `req` are required, other described fields optional, fields not described absent. */
type MapValue<F> = Flat<
  { -readonly [K in Extract<keyof FieldsOf<F>, ReqOf<F>>]: FieldValue<FieldsOf<F>[K]> } & {
    -readonly [K in Exclude<keyof FieldsOf<F>, ReqOf<F>>]?: FieldValue<FieldsOf<F>[K]>;
  } & { -readonly [K in Exclude<ReqOf<F>, keyof FieldsOf<F>>]: Value }
>;

/**
 * The value a field description admits, as `valueProblem` reads it. An integer is a number, or a bigint beyond what a
 * number holds exactly (as `decode` gives it back); `any` is any value of the data model.
 */
export type FieldValue<F> = F extends { readonly type: "boolean" }
  ? boolean
  : F extends { readonly type: "integer" }
    ? number | bigint
    : F extends { readonly type: "string" }
      ? string
      : F extends { readonly type: "bytes" }
        ? Uint8Array
        : F extends { readonly type: "link" }
          ? Cid
          : F extends { readonly type: "blob" }
            ? BlobRef
            : F extends { readonly type: "list"; readonly items: infer I }
              ? FieldValue<I>[]
              : F extends { readonly type: "list" }
                ? Value[]
                : F extends { readonly type: "map" }
                  ? MapValue<F>
                  : Value;

type CallsOf<S> = ShapeOf<S> extends { readonly calls: infer C } ? C : never;

/** The names of a service's calls. */
export type CallName<S> = Extract<keyof CallsOf<S>, string>;

type CallOf<S, C extends string> = C extends keyof CallsOf<S> ? CallsOf<S>[C] : never;

/** A call that takes or gives nothing: an empty map, and no field in it. */
export type EmptyMap = { [name: string]: never };

/** The input of a call: its `args`, or an empty map. */
export type Args<S, C extends CallName<S>> = CallOf<S, C> extends { readonly args: infer A } ? FieldValue<A> : EmptyMap;

/** The output of a call: its `ret`, or an empty map. */
export type Ret<S, C extends CallName<S>> = CallOf<S, C> extends { readonly ret: infer R } ? FieldValue<R> : EmptyMap;

/** The words a call may fail with: the common ones and its own `errs`. */
export type ErrWord<S, C extends CallName<S>> =
  | keyof typeof COMMON_ERRORS
  | (CallOf<S, C> extends { readonly errs: infer E } ? Extract<keyof E, string> : never);

type Intersect<U> = (U extends unknown ? (x: U) => void : never) extends (x: infer I) => void ? I : never;

/**
 * `call` as one overload for each call of the description. Overloads, not one generic signature, so that a client
 * of a service is also a client of any service that has some of its calls (as KeyedService in app-kit).
 */
export type CallFunction<S> = Intersect<{ [C in CallName<S>]: (call: C, input: Args<S, C>) => Promise<Ret<S, C>> }[CallName<S>]>;

/** A service as its user calls it: only the calls of its description, with their input and output. */
export interface ServiceClient<S> {
  readonly call: CallFunction<S>;
}

// ------------------------------------------------------- changing a description

/** Why `next` is not a change of `prev` within the bounds of svc.md "Changing a Description", or undefined. */
export function changeProblem(prev: Description, next: Description): string | undefined {
  if (prev.name !== next.name) return "the name differs: a new name is a new service";
  const field = (a: FieldDescription, b: FieldDescription | undefined, at: string): string | undefined => {
    if (!b) return `${at} was removed`;
    if (a.type !== b.type) return `${at} changed its type`;
    const reqA = [...((a.req as string[] | undefined) ?? [])].sort().join();
    const reqB = [...((b.req as string[] | undefined) ?? [])].sort().join();
    if (reqA !== reqB) return `${at}.req changed`;
    const fa = (a.fields as { [k: string]: FieldDescription } | undefined) ?? {};
    const fb = (b.fields as { [k: string]: FieldDescription } | undefined) ?? {};
    for (const [n, sub] of Object.entries(fa)) {
      const p = field(sub, fb[n], `${at}.${n}`);
      if (p) return p;
    }
    if (a.items !== undefined) return field(a.items as FieldDescription, b.items as FieldDescription | undefined, `${at}.items`);
    return undefined;
  };
  for (const [call, a] of Object.entries(prev.calls)) {
    const b = next.calls[call];
    if (!b) return `call ${call} was removed`;
    for (const side of ["args", "ret"] as const) {
      const p = field(
        (a[side] as FieldDescription | undefined) ?? EMPTY_MAP,
        (b[side] as FieldDescription | undefined) ?? EMPTY_MAP,
        `${call}.${side}`,
      );
      if (p) return p;
    }
    for (const word of Object.keys((a.errs as ValueMap | undefined) ?? {})) {
      if (!(word in ((b.errs as ValueMap | undefined) ?? {}))) return `${call}.errs.${word} was removed`;
    }
  }
  return undefined;
}

// ------------------------------------------------------------ JSON Schema

/** A field description as JSON Schema (zumind 0095): same expressiveness, `doc` as description. */
export function toJsonSchema(f: FieldDescription): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  switch (f.type) {
    case "boolean":
    case "integer":
    case "string":
      out.type = f.type;
      break;
    case "bytes":
      Object.assign(out, { type: "object", properties: { $bytes: { type: "string" } }, required: ["$bytes"], additionalProperties: false });
      break;
    case "link":
      Object.assign(out, { type: "object", properties: { $link: { type: "string" } }, required: ["$link"], additionalProperties: false });
      break;
    case "blob":
      Object.assign(out, {
        type: "object",
        properties: {
          $type: { const: "blob" },
          ref: { type: "object", properties: { $link: { type: "string" } }, required: ["$link"] },
          mime: { type: "string", minLength: 1 },
          size: { type: "integer", minimum: 0 },
        },
        required: ["$type", "ref", "mime", "size"],
      });
      break;
    case "list":
      out.type = "array";
      if (f.items !== undefined) out.items = toJsonSchema(f.items as FieldDescription);
      break;
    case "map": {
      out.type = "object";
      const fields = (f.fields as { [k: string]: FieldDescription } | undefined) ?? {};
      out.properties = Object.fromEntries(Object.entries(fields).map(([k, v]) => [k, toJsonSchema(v)]));
      if (f.req !== undefined) out.required = f.req;
      break;
    }
    case "any":
      break;
  }
  if (typeof f.doc === "string") out.description = f.doc;
  return out;
}

// ----------------------------------------------------------------- calling

/** The words every call may fail with, and their statuses (svc.md "A Call"). */
export const COMMON_ERRORS = { bad: 400, deny: 403, none: 404, big: 413, full: 429, busy: 503 } as const;

/** The word for a failure that carries none of its own, from its status: the table above read the other way. */
function wordOfStatus(status: number): string {
  if (status >= 500) return "busy";
  for (const [word, code] of Object.entries(COMMON_ERRORS)) if (code === status) return word;
  return "deny";
}

export class SvcError extends Error {
  override name = "SvcError";
  readonly err: string;
  readonly status: number;
  constructor(err: string, status: number, text?: string) {
    super(text ?? err);
    this.err = err;
    this.status = status;
  }
}

export interface CallOptions {
  /** The city, for a host that runs several. */
  to?: string;
  /** An Authorization header value, from authorize() in auth.ts. */
  authorization?: string;
  fetch?: typeof fetch;
}

function svcUrl(host: string, path: string, to?: string): string {
  const url = `${host.replace(/\/$/, "")}/.well-known/${path}`;
  return to === undefined ? url : `${url}?to=${encodeURIComponent(to)}`;
}

async function answer(res: Response): Promise<ValueMap> {
  const body = new Uint8Array(await res.arrayBuffer());
  let value: Value;
  try {
    value = decode(body);
  } catch {
    // An answer that is not DRISL is not the service speaking: a proxy in front of the host, or a host in
    // trouble. Its status says what it means; "deny" is for a word that is not known, not for no word at all.
    throw new SvcError(res.ok ? "bad" : wordOfStatus(res.status), res.status, new TextDecoder().decode(body).trim());
  }
  if (!isMap(value)) throw new SvcError("bad", res.status, "the answer is not a map");
  if (res.ok) return value;
  // "Software treats a word it does not know as deny": the word is kept as sent; callers compare.
  throw new SvcError(
    typeof value.err === "string" ? value.err : "deny",
    res.status,
    typeof value.text === "string" ? value.text : undefined,
  );
}

/** GET zu-svc: the services the asker may call, with the CID of each description. */
export async function listServices(
  host: string,
  options: CallOptions = {},
): Promise<{ svcs: Record<string, Cid>; blocks: Record<string, ValueMap> }> {
  const f = options.fetch ?? fetch;
  const res = await f(
    svcUrl(host, "zu-svc", options.to),
    options.authorization ? { headers: { authorization: options.authorization } } : {},
  );
  const a = await answer(res);
  const svcs: Record<string, Cid> = {};
  for (const [name, entry] of Object.entries(isMap(a.svcs) ? a.svcs : {}))
    if (isMap(entry) && Cid.isCid(entry.spec)) svcs[name] = Cid.fromBytes(entry.spec.bytes);
  const blocks: Record<string, ValueMap> = {};
  for (const [id, block] of Object.entries(isMap(a.blocks) ? a.blocks : {})) {
    // a description sent along is used only if it is the one its CID names
    if (isMap(block) && Cid.parse(id).matches(encode(block))) blocks[id] = block;
  }
  return { svcs, blocks };
}

/** POST zu-svc/<service>/<call>: the output, or an SvcError with the word the host gave. */
export async function callService(
  host: string,
  service: string,
  call: string,
  input: ValueMap,
  options: CallOptions = {},
): Promise<ValueMap> {
  if (!isServiceName(service) || !isCallName(call)) throw new SvcError("bad", 0, "not a service and call name");
  const f = options.fetch ?? fetch;
  const headers: Record<string, string> = { "content-type": "application/cbor" };
  if (options.authorization) headers.authorization = options.authorization;
  const res = await f(svcUrl(host, `zu-svc/${service}/${call}`, options.to), { method: "POST", headers, body: encode(input).slice() });
  return answer(res);
}
