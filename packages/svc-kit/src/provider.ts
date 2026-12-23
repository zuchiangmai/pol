import { type Live, readLive } from "@pol/boot/config";
import type { Args, CallName, Description, Ret, TypedDescription, ValueMap } from "@pol/zu";

export type ServiceIssue =
  | {
      readonly kind: "budget";
      readonly scope: "personal" | "city" | "total";
      readonly status: "paused" | "held" | "pending" | "exhausted" | "insufficient";
    }
  | { readonly kind: "provider"; readonly status: number }
  | { readonly kind: "service_limit"; readonly scope: "personal" | "total"; readonly paused: boolean }
  | { readonly kind: "price" | "reservation" | "settlement" | "context" | "images" | "provider_setup" | "empty_answer" };

/** A failure with a word: one of svc.md's common words, or one of the call's own `errs`. */
export class SvcFailure extends Error {
  override name = "SvcFailure";
  readonly word: string;
  readonly issue?: ServiceIssue;
  constructor(word: string, text?: string, issue?: ServiceIssue) {
    super(text ?? word);
    this.word = word;
    if (issue) this.issue = issue;
  }
}

export interface CallContext {
  /** The DID that asks, from its authentication statement; undefined without one. */
  asker?: string;
  /** When invoked under a pass, the holder `did:key` that signed the statement. */
  holder?: string;
  /** When invoked under a pass, the CID string of the `cap/grant` pass record. */
  cap?: string;
  /** The city the call is made for. */
  to: string;
}

/**
 * Per-call access guard (after ricobank's _ward_): declared as data at the provider entry point rather than scattered
 * as ad-hoc `if` checks inside handlers, and enforced centrally before any handler runs.
 */
export interface CallWard {
  /** Role names declared by this ward, for auditing and inspection. */
  readonly roles?: readonly string[];
  /** Whether this asker may invoke the call. Without a statement, `asker` is undefined. */
  allows(asker: string | undefined): boolean;
  /** Optional denial sentence returned in `SvcFailure("deny", reason)`. */
  readonly reason?: string;
}

/** Per-call wards keyed by the calls of a service description. */
export type CallWards<S extends TypedDescription> = {
  readonly [C in CallName<S>]?: CallWard;
};

/** Declares a role-based call ward using a service's `is(asker, role)` predicate. */
export function ward<R extends string>(
  is: (asker: string | undefined, role: R) => boolean,
  roles: readonly [Live<R>, ...Live<R>[]],
  reason?: string,
): CallWard {
  const current = (): R[] => [...new Set(roles.map((r) => readLive(r)))];
  return {
    get roles() {
      return current();
    },
    allows: (asker) => current().some((r) => is(asker, r)),
    get reason() {
      return reason ?? `only ${current().join(" and ")}s may do this`;
    },
  };
}

export interface Provider {
  description: Description;
  /** Whether this asker may call the service. Default: anyone. Without a statement, `asker` is undefined. */
  allows?(asker: string | undefined): boolean;
  /** Per-call access wards declared alongside handlers, enforced by `call()` and by `svcCall` on HTTP. */
  readonly wards?: Readonly<Record<string, CallWard>>;
  call(call: string, input: ValueMap, ctx: CallContext): Promise<ValueMap>;
  watch?(call: string, input: ValueMap, ctx: CallContext, signal: AbortSignal): AsyncIterable<ValueMap>;
  readonly watches?: Readonly<Record<string, WatchHandler>>;
}

/**
 * One function for each call of a description, typed by it. The type checker refuses a missing call, a call the
 * description does not have, and an output it does not allow. The input reaching a function has been checked
 * against the call's `args` already (svcCall); its output is checked against `ret` after.
 */
export type Handlers<S extends TypedDescription> = {
  readonly [C in CallName<S>]: (input: Args<S, C>, ctx: CallContext) => Promise<Ret<S, C>>;
};

export type Watches<S extends TypedDescription> = {
  readonly [C in CallName<S>]?: (input: Args<S, C>, ctx: CallContext, signal: AbortSignal) => AsyncIterable<Ret<S, C>>;
};

export type WatchHandler = (input: ValueMap, ctx: CallContext, signal: AbortSignal) => AsyncIterable<ValueMap>;

function isWatchHandler(value: unknown): value is WatchHandler {
  return typeof value === "function";
}

type CallHandler = (input: ValueMap, ctx: CallContext) => Promise<ValueMap>;

function isCallHandler(value: unknown): value is CallHandler {
  return typeof value === "function";
}

/** A provider made of one function for each call, with optional service-level `allows` and per-call `wards`. */
export function provider<S extends TypedDescription>(
  description: S,
  handlers: Handlers<S>,
  allows?: (asker: string | undefined) => boolean,
  wards?: CallWards<S>,
  watches?: Watches<S>,
): Provider {
  const table = new Map<string, CallHandler>();
  for (const [call, fn] of Object.entries(handlers)) {
    if (isCallHandler(fn)) table.set(call, fn);
  }
  for (const call of Object.keys(description.calls)) {
    if (!table.has(call)) throw new Error(`service ${description.name}: no function for the call ${call}`);
  }
  const wardTable = new Map<string, CallWard>();
  if (wards) {
    for (const [call, guard] of Object.entries(wards) as [string, CallWard | undefined][]) {
      if (!guard) continue;
      if (!Object.hasOwn(description.calls, call)) throw new Error(`service ${description.name}: ward for unknown call ${call}`);
      wardTable.set(call, guard);
    }
  }
  const streams = new Map<string, WatchHandler>();
  for (const [call, watch] of Object.entries(watches ?? {})) {
    if (!table.has(call)) throw new Error(`service ${description.name}: watch for unknown call ${call}`);
    if (isWatchHandler(watch)) streams.set(call, watch);
  }
  let exposedWards: Readonly<Record<string, CallWard>> | undefined;
  if (wardTable.size > 0) {
    const map: Record<string, CallWard> = Object.create(null);
    for (const [call, guard] of wardTable.entries()) map[call] = guard;
    exposedWards = Object.freeze(map);
  }
  let exposedWatches: Readonly<Record<string, WatchHandler>> | undefined;
  if (streams.size > 0) {
    const map: Record<string, WatchHandler> = Object.create(null);
    for (const [call, stream] of streams.entries()) {
      map[call] = (input, ctx, signal) => {
        const guard = wardTable.get(call);
        if (guard && !guard.allows(ctx.asker)) throw new SvcFailure("deny", guard.reason);
        return stream(input, ctx, signal);
      };
    }
    exposedWatches = Object.freeze(map);
  }
  return {
    description,
    ...(allows ? { allows } : {}),
    ...(exposedWards ? { wards: exposedWards } : {}),
    ...(exposedWatches ? { watches: exposedWatches } : {}),
    ...(exposedWatches && {
      watch(call, input, ctx, signal) {
        const stream = Object.hasOwn(exposedWatches, call) ? exposedWatches[call] : undefined;
        if (!stream) throw new SvcFailure("none");
        return stream(input, ctx, signal);
      },
    }),
    call(call, input, ctx) {
      const fn = table.get(call);
      if (!fn) return Promise.reject(new SvcFailure("none"));
      const guard = wardTable.get(call);
      if (guard && !guard.allows(ctx.asker)) {
        return Promise.reject(new SvcFailure("deny", guard.reason ?? `${description.name}/${call}: caller is not allowed`));
      }
      return fn(input, ctx);
    },
  };
}
