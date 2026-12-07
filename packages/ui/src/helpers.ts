import { type ActionError, type ActionOutcome, actionErrorOf, type CommandSpec } from "@pol/contract/outcome";
import { cameFrom, SHIPPED_APPS } from "@pol/contract/routes";
import { sayError } from "@pol/locale/said";
import { clockOpts, domain, fmt } from "@pol/locale/words";

export { defineStore } from "@deepseek-ai/dsh-client-store";
export { sayError, sentence, withSaid } from "@pol/locale/said";
export { fmt } from "@pol/locale/words";
export { VERSION as PAGE_VERSION } from "./version.ts";

const tOs = domain("os");
const tShell = domain("pol-shell");

/** Options passed when binding a `CommandMap` for a client UI plugin. */
export interface BindCommandsOptions {
  readonly toast?: ((text: string, bad?: boolean) => void) | undefined;
  readonly onError?: ((message: string, error: ActionError) => void) | undefined;
}

/** Per-invocation options accepted by a UI-bound command function. */
export interface BoundCallOptions {
  readonly signal?: AbortSignal | undefined;
  readonly idempotencyKey?: string | undefined;
  readonly toast?: ((text: string, bad?: boolean) => void) | undefined;
  readonly silent?: boolean | undefined;
}

/** UI-callable wrapper for a single `CommandSpec`: omits `args` when all arguments are optional. */
export type BoundCommand<Args, Ret> = [Record<never, never>] extends [Args]
  ? (args?: Args, options?: BoundCallOptions) => Promise<ActionOutcome<Ret>>
  : (args: Args, options?: BoundCallOptions) => Promise<ActionOutcome<Ret>>;

/** Mapped record of UI-callable command functions produced by `bindCommands`. */
export type BoundCommands<C extends Readonly<Record<string, CommandSpec>>> = {
  readonly [K in keyof C]: C[K] extends CommandSpec<infer Args, infer Ret> ? BoundCommand<Args, Ret> : never;
};

function localizeActionError(localeDomain: string, error: ActionError): ActionError {
  const carrier = Object.assign(new Error(error.messageKey), {
    words: {
      s: error.messageKey,
      ...(error.messageValues ? { values: error.messageValues } : {}),
    },
  });
  const localized = sayError(localeDomain, carrier);
  const message =
    localized !== null && typeof localized === "object" && typeof (localized as { message?: unknown }).message === "string"
      ? (localized as { message: string }).message
      : error.messageKey;
  return {
    ...error,
    messageKey: message,
  };
}

/**
 * Wraps each command in `commands` into a direct UI function (`cmds.post({ text }) -> Promise<ActionOutcome<Ret>>`)
 * that localizes `!res.ok` errors through `sayError` and optionally surfaces toast feedback without manual `withSaid` tables.
 */
export function bindCommands<C extends Readonly<Record<string, CommandSpec>>>(
  commands: C,
  localeDomain: string,
  options: BindCommandsOptions = {},
): BoundCommands<C> {
  const out: Record<string, unknown> = {};
  for (const [name, spec] of Object.entries(commands)) {
    out[name] = async (rawArgs?: Record<string, unknown>, callOpts?: BoundCallOptions): Promise<ActionOutcome<unknown>> => {
      const notify = (localized: ActionError): void => {
        if (callOpts?.silent) return;
        const toast = callOpts?.toast ?? options.toast;
        if (toast) toast(localized.messageKey, true);
        options.onError?.(localized.messageKey, localized);
      };
      try {
        const env =
          callOpts?.signal !== undefined || callOpts?.idempotencyKey !== undefined
            ? {
                ...(callOpts.signal !== undefined ? { signal: callOpts.signal } : {}),
                ...(callOpts.idempotencyKey !== undefined ? { idempotencyKey: callOpts.idempotencyKey } : {}),
              }
            : undefined;
        const res = await spec.run(rawArgs ?? {}, env);
        if (res.ok) return res;
        const localized = localizeActionError(localeDomain, res.error);
        notify(localized);
        return { ok: false, error: localized };
      } catch (err) {
        const localized = localizeActionError(localeDomain, actionErrorOf(err));
        notify(localized);
        return { ok: false, error: localized };
      }
    };
  }
  return Object.freeze(out) as BoundCommands<C>;
}

/** What the back button says it does. */
export const backTitle = (state: unknown): string => (cameFrom(state) === undefined ? tOs("Back to Home") : tOs("Back"));

/** What a person calls one of pol's shipped apps (SHIPPED_APPS) in their language: the name in the app's own manifest. */
export const v02AppTitle = (name: string): string => {
  const title = SHIPPED_APPS.get(name);
  return title === undefined ? name : domain(name)(title, { $ctx: "manifest.name" });
};

/** A time formatted relative to `now` in the user's language (for example, "Today 21:24", "Yesterday 21:24", or "Nov 16, 21:24"). */
export function clockOf(at: number, now: number): string {
  const clock = fmt.time(at);
  const day = (ms: number): number => {
    const d = new Date(ms);
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  };
  const days = Math.round((day(now) - day(at)) / 86_400_000);
  if (days === 0) return tShell("Today {time}", { time: clock });
  if (days === 1) return tShell("Yesterday {time}", { time: clock });
  return fmt.dateTime(at, { month: "short", day: "numeric", ...clockOpts() });
}
