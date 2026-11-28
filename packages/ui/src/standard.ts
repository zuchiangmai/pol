// The standard kit's sources (dsh's GlobalStandardProps, declared in dsh.ts):
// the kernel's services as they are read today, and the events that say a
// reading changed, made into sources. The kernel's services are not changed
// for this (zumind 0160 plan 5.4); the React layer puts these on the root with
// `ctx.slots.provideRoot` (service.ts), and every component gets `useMe`,
// `useApps`, `useLink`, and the keyed `useName(did)` and `useFile(cid, type)`.
// `useCity` is ui-city's (packages/client/ui-city), made with `sourceOf`.
//
// Each source is read again only on the events of what it reads, and keeps
// the same reference while the reading is the same: a record that arrives
// does not draw again every component on the page.

import { type Cell, cell, type Source } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import { appTitle } from "@pol/locale/words";
import type { Context, Events } from "cordis";
import type { AppEntry, LinkNow, Me } from "./dsh.ts";

/** Narrow structural faces of the optional device services this layer reads from `ctx`. */
interface KeyFace {
  did(): string | undefined;
}
interface AppsFace {
  list(): readonly {
    readonly id: string;
    readonly name: string;
    readonly title: string;
    readonly publisher: string;
    readonly enabled?: boolean;
  }[];
}
interface LinkFace {
  readonly state: LinkNow;
  readonly origin?: string;
}
interface NameFace {
  of(did: string): string | undefined;
}
interface FileFace {
  show(cid: string, type: string): Promise<{ readonly url: string; release(): void } | undefined>;
}

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

/**
 * A source over a reading: read now, again when one of `events` happens, and again when a component starts listening;
 * set only when the reading differs (`same`), so its snapshot is the same reference between changes. Listening is an
 * effect of `ctx`'s fiber. The services read are read as they are, also while they are still starting (not
 * strictly): this layer may come up while the kernel's rows are finishing theirs.
 */
export function sourceOf<T>(
  ctx: Context,
  read: () => T,
  events: readonly (keyof Events)[],
  same: (a: T, b: T) => boolean = sameJson,
): Source<T> {
  const value = cell(read());
  const again = (): void => {
    const next = read();
    if (!same(next, value.getSnapshot())) value.set(next);
  };
  for (const event of events) ctx.on(event, again);
  return {
    getSnapshot: value.getSnapshot,
    // Read again as a component starts listening: a service that was still coming up when this source was made
    // (the roster, which starts the installed apps first) has said nothing since.
    subscribe(listener) {
      const off = value.subscribe(listener);
      again();
      return off;
    },
  };
}

/** The three fixed sources of the standard kit this layer gives. */
export function standardSources(ctx: Context): {
  readonly me: Source<Me>;
  readonly apps: Source<readonly AppEntry[]>;
  readonly link: Source<LinkNow>;
} {
  const keys = (): KeyFace | undefined => ctx.get("keys", false) as KeyFace | undefined;
  const me = sourceOf(ctx, (): Me => ({ did: keys()?.did() }), ["keys/loaded"]);
  const apps = sourceOf(
    ctx,
    (): readonly AppEntry[] =>
      ((ctx.get("apps", false) as AppsFace | undefined)?.list() ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        title: appTitle(a.name, a.title),
        publisher: a.publisher,
        enabled: a.enabled !== false,
      })),
    ["apps/changed", "locale/change"],
  );
  const link = sourceOf(ctx, (): LinkNow => (ctx.get("link", false) as LinkFace | undefined)?.state ?? "down", ["link/state"]);
  return { me, apps, link };
}

const MAX_IDLE_NAMES = 64;

interface NameEntry {
  readonly value: Cell<string>;
  readonly source: Source<string>;
  listeners: number;
}

/**
 * `useName(did)`: what a person is called (ctx.names), else the end of their DID. One source for each person asked
 * for while mounted, refreshed on commit and when `names/changed` fires, and evicted once the last subscriber leaves.
 */
export function namesOf(ctx: Context, maxIdle = MAX_IDLE_NAMES): (did: string) => Source<string> {
  const limit = Math.max(1, maxIdle);
  const display = (did: string): string => (ctx.get("names", false) as NameFace | undefined)?.of(did) ?? shortName(did);
  const live = new Map<string, NameEntry>();
  let idle = 0;
  const trimIdle = (): void => {
    if (idle <= limit) return;
    for (const [key, entry] of live) {
      if (entry.listeners === 0) {
        live.delete(key);
        idle -= 1;
        if (idle <= limit) break;
      }
    }
  };
  ctx.on("names/changed", (did) => {
    const held = live.get(did);
    if (held && held.listeners > 0) held.value.set(display(did));
  });
  return (did) => {
    const existing = live.get(did);
    if (existing) return existing.source;
    const value = cell(display(did));
    const entry: NameEntry = {
      value,
      listeners: 0,
      source: {
        getSnapshot: () => (live.get(did) ?? entry).value.getSnapshot(),
        subscribe(listener) {
          const active = live.get(did);
          if (active && active !== entry) return active.source.subscribe(listener);
          if (entry.listeners === 0) {
            if (active === entry) idle -= 1;
            else live.set(did, entry);
          }
          entry.listeners += 1;
          const off = value.subscribe(listener);
          value.set(display(did));
          let done = false;
          return () => {
            if (done) return;
            done = true;
            off();
            entry.listeners -= 1;
            if (entry.listeners === 0 && live.get(did) === entry) {
              live.delete(did);
            }
          };
        },
      },
    };
    live.set(did, entry);
    idle += 1;
    trimIdle();
    return entry.source;
  };
}

/**
 * `useFile(cid, type)`: an address for a file, made from the bytes on this device (fetched from the host first when
 * they are not here: ctx.files.show). The address is made when a component first listens and released when the
 * last one stops; a file that could not be had is asked for again when ctx.files says it changed.
 */
export function filesOf(ctx: Context): (cid: string, type?: string) => Source<string | undefined> {
  const files = (): FileFace | undefined => ctx.get("files", false) as FileFace | undefined;
  const live = new Map<string, { readonly source: Source<string | undefined>; readonly retry: () => void }>();
  ctx.on("files/changed", (cid) => {
    for (const [key, held] of live) if (key.startsWith(`${cid}\u0000`)) held.retry();
  });
  ctx.on("link/state", (state, _was, origin) => {
    if (state !== "up") return;
    const here = (ctx.get("link", false) as LinkFace | undefined)?.origin;
    if (origin !== undefined && here !== undefined && origin !== here) return;
    for (const held of live.values()) held.retry();
  });
  return (cid, type = "application/octet-stream") => {
    const key = `${cid}\u0000${type}`;
    const held = live.get(key);
    if (held) return held.source;
    const url = cell<string | undefined>(undefined);
    let listeners = 0;
    let release: (() => void) | undefined;
    let asking = false;
    const ask = (): void => {
      if (asking || release || listeners === 0 || !cid || cid === "none") return;
      const svc = files();
      if (!svc) return;
      asking = true;
      void svc
        .show(cid, type)
        .then(
          (shown) => {
            if (!shown) return;
            if (listeners === 0) return shown.release();
            release = shown.release;
            url.set(shown.url);
          },
          () => undefined,
        )
        .finally(() => {
          asking = false;
        });
    };
    const source: Source<string | undefined> = {
      getSnapshot: url.getSnapshot,
      subscribe(listener) {
        listeners += 1;
        const off = url.subscribe(listener);
        ask();
        return () => {
          off();
          listeners -= 1;
          if (listeners > 0) return;
          release?.();
          release = undefined;
          url.set(undefined);
          live.delete(key);
        };
      },
    };
    live.set(key, { source, retry: ask });
    return source;
  };
}
