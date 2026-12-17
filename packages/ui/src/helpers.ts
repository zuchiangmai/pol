import { cell, type Source, type UnwrappedCommands, unwrapCommands } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import { type ActionError, type ActionOutcome, actionErrorOf, type CommandSpec } from "@pol/contract/outcome";
import { cameFrom, SHIPPED_APPS } from "@pol/contract/routes";
import { sayError } from "@pol/locale/said";
import { clockOpts, domain, fmt } from "@pol/locale/words";
import type { Context } from "cordis";

export { defineStore } from "@deepseek-ai/dsh-client-store";
export { sayError, sentence, withSaid } from "@pol/locale/said";
export { fmt } from "@pol/locale/words";
export {
  drawOrientedImageOnCanvas,
  type PrepareCameraImageOptions,
  type PreparedCameraImage,
  prepareCameraImageBlob,
} from "./camera-photo.ts";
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

/**
 * Combines `bindCommands` and `unwrapCommands`: localizes `!res.ok` errors via `sayError`,
 * surfaces optional toast feedback, and resolves directly to `data` or throws an `OutcomeError`.
 */
export function bindUnwrappedCommands<C extends Readonly<Record<string, CommandSpec>>>(
  commands: C,
  localeDomain: string,
  options: BindCommandsOptions = {},
): UnwrappedCommands<BoundCommands<C>> {
  return unwrapCommands(bindCommands(commands, localeDomain, options));
}

/** Share a model read across mounted UI selectors. Detached readers always read the source directly. */
export function shareSnapshot<T>(source: Source<T>): Source<T> {
  const watch = () => {
    const revision = cell(0);
    const stop = source.subscribe(() => revision.set(revision.getSnapshot() + 1));
    return { revision, stop, readers: 0 };
  };
  let active: ReturnType<typeof watch> | undefined;
  let cached: { revision: number; value: T } | undefined;
  return {
    getSnapshot() {
      if (!active) return source.getSnapshot();
      const revision = active.revision.getSnapshot();
      if (cached?.revision !== revision) cached = { revision, value: source.getSnapshot() };
      return cached.value;
    },
    subscribe(listener) {
      active ??= watch();
      const group = active;
      group.readers += 1;
      const off = group.revision.subscribe(listener);
      let released = false;
      return () => {
        if (released) return;
        released = true;
        off();
        group.readers -= 1;
        if (group.readers > 0) return;
        active = undefined;
        cached = undefined;
        group.stop();
      };
    },
  };
}

/** Snapshot of the device `names` service exposed to UI components via `namesCell`. */
export interface NamesSnapshot {
  of(did: string, fallback?: string): string;
  handle(did: string): string | undefined;
  didOfHandle(handle: string): string | undefined;
  known(): readonly string[];
}

interface NameServiceLike {
  of(did: string): string | undefined;
  handle?(did: string): string | undefined;
  didOfHandle?(handle: string): string | undefined;
  known?(): readonly string[];
}

/**
 * Reactive `Source` backed by `ctx.get("names", false)` that refreshes on `"names/changed"` and late `"names"` service startup.
 * Pass an optional `project` mapper when a plugin needs a custom view shape.
 */
export function namesCell(ctx: Context): Source<NamesSnapshot>;
export function namesCell<T>(ctx: Context, project: (names: NamesSnapshot) => T): Source<T>;
export function namesCell<T = NamesSnapshot>(ctx: Context, project?: (names: NamesSnapshot) => T): Source<T> {
  const service = (): NameServiceLike | undefined => ctx.get("names", false) as NameServiceLike | undefined;
  const read = (): T => {
    const svc = service();
    const snap: NamesSnapshot = {
      of: (did, fallback) => {
        if (did !== "" && !did.startsWith("did:")) return did;
        return svc?.of(did) ?? (fallback && fallback !== "" ? fallback : shortName(did));
      },
      handle: (did) => (did === "" ? undefined : svc?.handle?.(did)),
      didOfHandle: (handle) => svc?.didOfHandle?.(handle),
      known: () => svc?.known?.() ?? [],
    };
    return (project ? project(snap) : snap) as T;
  };
  const out = cell<T>(read());
  ctx.on("names/changed", () => out.set(read()));
  ctx.on("internal/service", (name) => {
    if (name === "names") out.set(read());
  });
  return out;
}

/** Reference-counted object URL lease returned by `ObjectUrlPool.acquire`. */
export interface ObjectUrlLease {
  readonly url: string;
  release(): void;
}

/** Reference-counted object URL pool that revokes URLs on final release or fiber disposal. */
export interface ObjectUrlPool {
  acquire(key: string, data: Blob | Uint8Array | (() => Blob | Uint8Array), type?: string): ObjectUrlLease;
  get(key: string): string | undefined;
  readonly size: number;
  dispose(): void;
}

interface EffectHost {
  effect(fn: () => () => void, label?: string): unknown;
}

/**
 * Creates a reference-counted `URL.createObjectURL` pool keyed by string.
 * When `ctx` is provided, every remaining URL is automatically revoked when `ctx`'s fiber disposes.
 */
export function createObjectUrlPool(ctx?: EffectHost, label = "ui.object-urls"): ObjectUrlPool {
  const held = new Map<string, { readonly url: string; count: number }>();

  const toBlob = (raw: Blob | Uint8Array, type: string): Blob => {
    if (raw instanceof Blob) return raw;
    const copy = new Uint8Array(raw.byteLength);
    copy.set(raw);
    return new Blob([copy], { type });
  };

  const dispose = (): void => {
    for (const entry of held.values()) URL.revokeObjectURL(entry.url);
    held.clear();
  };

  if (ctx) {
    ctx.effect(() => dispose, label);
  }

  return {
    acquire(key, data, type = "application/octet-stream") {
      let entry = held.get(key);
      if (!entry) {
        const resolved = typeof data === "function" ? data() : data;
        entry = { url: URL.createObjectURL(toBlob(resolved, type)), count: 0 };
        held.set(key, entry);
      }
      entry.count += 1;
      let released = false;
      const owned = entry;
      return {
        url: owned.url,
        release() {
          if (released) return;
          released = true;
          owned.count -= 1;
          if (owned.count > 0 || held.get(key) !== owned) return;
          held.delete(key);
          URL.revokeObjectURL(owned.url);
        },
      };
    },
    get(key) {
      return held.get(key)?.url;
    },
    get size() {
      return held.size;
    },
    dispose,
  };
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
