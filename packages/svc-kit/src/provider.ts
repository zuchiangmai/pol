// What a city's service is to the host's registry (specs/svc.md): a Provider
// that answers each call of its description, the typed way to make one
// (provider), and the failure with a word a call ends in (SvcFailure). The
// registry in @pol/host loads providers and turns an SvcFailure into the
// answer; each service package builds its provider with these.

import type { Args, CallName, Description, Ret, TypedDescription, ValueMap } from "@pol/zu";

/** A failure with a word: one of svc.md's common words, or one of the call's own `errs`. */
export class SvcFailure extends Error {
  override name = "SvcFailure";
  readonly word: string;
  constructor(word: string, text?: string) {
    super(text ?? word);
    this.word = word;
  }
}

export interface CallContext {
  /** The DID that asks, from its authentication statement; undefined without one. */
  asker?: string;
  /** The city the call is made for. */
  to: string;
}

export interface Provider {
  description: Description;
  /** Whether this asker may call the service. Default: anyone. Without a statement, `asker` is undefined. */
  allows?(asker: string | undefined): boolean;
  call(call: string, input: ValueMap, ctx: CallContext): Promise<ValueMap>;
}

/**
 * One function for each call of a description, typed by it. The type checker refuses a missing call, a call the
 * description does not have, and an output it does not allow. The input reaching a function has been checked
 * against the call's `args` already (svcCall); its output is checked against `ret` after.
 */
export type Handlers<S extends TypedDescription> = {
  readonly [C in CallName<S>]: (input: Args<S, C>, ctx: CallContext) => Promise<Ret<S, C>>;
};

type CallHandler = (input: ValueMap, ctx: CallContext) => Promise<ValueMap>;

function isCallHandler(value: unknown): value is CallHandler {
  return typeof value === "function";
}

/** A provider made of one function for each call. */
export function provider<S extends TypedDescription>(
  description: S,
  handlers: Handlers<S>,
  allows?: (asker: string | undefined) => boolean,
): Provider {
  const table = new Map<string, CallHandler>();
  for (const [call, fn] of Object.entries(handlers)) {
    if (isCallHandler(fn)) table.set(call, fn);
  }
  for (const call of Object.keys(description.calls)) {
    if (!table.has(call)) throw new Error(`service ${description.name}: no function for the call ${call}`);
  }
  return {
    description,
    ...(allows ? { allows } : {}),
    call(call, input, ctx) {
      const fn = table.get(call);
      if (!fn) return Promise.reject(new SvcFailure("none"));
      return fn(input, ctx);
    },
  };
}
