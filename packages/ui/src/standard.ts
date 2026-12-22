import { type CardAvatar, type Cell, cell, type Source, sameData } from "@pol/app-kit";
import { shortName } from "@pol/contract/names";
import { appTitle } from "@pol/locale/words";
import type { Context, Events } from "cordis";
import type { AppEntry, LinkNow, Me } from "./dsh.ts";

declare module "cordis" {
  interface Events {
    "ui-identity/settled"(): void;
  }
}

interface KeyFace {
  did(): string | undefined;
}
interface AppsFace {
  list(): readonly {
    readonly id: string;
    readonly name: string;
    readonly title: string;
    readonly publisher: string;
    readonly icon?: string;
    readonly color?: string;
    readonly uiKey?: string;
    readonly client?: boolean;
    readonly for?: readonly string[];
    readonly desk?: boolean;
    readonly enabled?: boolean;
  }[];
}
interface LinkFace {
  readonly state: LinkNow;
  readonly origin?: string;
}
interface NameFace {
  of(did: string): string | undefined;
  avatar?(did: string): CardAvatar | undefined;
}
interface FileFace {
  show(
    cid: string,
    type: string,
    options?: { readonly signal?: AbortSignal },
  ): Promise<{ readonly url: string; release(): void } | undefined>;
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
  services: readonly string[] = [],
): Source<T> {
  const value = cell(read());
  const again = (): void => {
    const next = read();
    if (!same(next, value.getSnapshot())) value.set(next);
  };
  for (const event of events) ctx.on(event, again);
  if (services.length > 0) {
    const watched = new Set(services);
    ctx.on("internal/service", (name) => {
      if (watched.has(name)) again();
    });
  }
  return {
    getSnapshot: value.getSnapshot,
    subscribe(listener) {
      const off = value.subscribe(listener);
      again();
      return off;
    },
  };
}

function isIdentityHydrating(ctx: Context): boolean {
  const raw: unknown = ctx.get("uiIdentity", false);
  if (typeof raw !== "object" || raw === null || !("hydrating" in raw) || typeof raw.hydrating !== "function") return false;
  return raw.hydrating() === true;
}

export function standardSources(ctx: Context): {
  readonly me: Source<Me>;
  readonly apps: Source<readonly AppEntry[]>;
  readonly link: Source<LinkNow>;
} {
  const keys = (): KeyFace | undefined => ctx.get("keys", false) as KeyFace | undefined;
  const me = sourceOf(
    ctx,
    (): Me => {
      const did = keys()?.did();
      return did === undefined && isIdentityHydrating(ctx) ? { did: undefined, loading: true } : { did };
    },
    ["keys/loaded", "keys/unloaded", "ui-identity/settled"],
    sameJson,
    ["keys", "uiIdentity"],
  );
  const apps = sourceOf(
    ctx,
    (): readonly AppEntry[] =>
      ((ctx.get("apps", false) as AppsFace | undefined)?.list() ?? []).map((a) => ({
        id: a.id,
        name: a.name,
        title: a.uiKey && a.uiKey !== a.name ? a.title : appTitle(a.name, a.title),
        publisher: a.publisher,
        ...(a.icon ? { icon: a.icon } : {}),
        ...(a.color ? { color: a.color } : {}),
        ...(a.uiKey ? { uiKey: a.uiKey } : {}),
        ...(a.client !== undefined ? { client: a.client } : {}),
        ...(a.for ? { for: a.for } : {}),
        ...(a.desk !== undefined ? { desk: a.desk } : {}),
        enabled: a.enabled !== false,
      })),
    ["apps/changed", "locale/change"],
    sameJson,
    ["apps"],
  );
  const link = sourceOf(ctx, (): LinkNow => (ctx.get("link", false) as LinkFace | undefined)?.state ?? "down", ["link/state"], sameJson, [
    "link",
  ]);
  return { me, apps, link };
}

const MAX_IDLE_NAMES = 64;

interface NameEntry {
  readonly value: Cell<string>;
  readonly source: Source<string>;
  listeners: number;
}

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
  ctx.on("internal/service", (name) => {
    if (name !== "names") return;
    for (const [did, held] of live) {
      if (held.listeners > 0) held.value.set(display(did));
    }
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

interface AvatarEntry {
  readonly value: Cell<CardAvatar | undefined>;
  readonly source: Source<CardAvatar | undefined>;
  listeners: number;
}

export function avatarsOf(ctx: Context, maxIdle = MAX_IDLE_NAMES): (did: string) => Source<CardAvatar | undefined> {
  const limit = Math.max(1, maxIdle);
  const current = (did: string): CardAvatar | undefined => (ctx.get("names", false) as NameFace | undefined)?.avatar?.(did);
  const live = new Map<string, AvatarEntry>();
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
  const setIfChanged = (entry: AvatarEntry, next: CardAvatar | undefined): void => {
    if (!sameData(entry.value.getSnapshot(), next)) entry.value.set(next);
  };
  ctx.on("names/changed", (did) => {
    const held = live.get(did);
    if (held && held.listeners > 0) setIfChanged(held, current(did));
  });
  ctx.on("internal/service", (name) => {
    if (name !== "names") return;
    for (const [did, held] of live) {
      if (held.listeners > 0) setIfChanged(held, current(did));
    }
  });
  return (did) => {
    const existing = live.get(did);
    if (existing) return existing.source;
    const value = cell(current(did));
    const entry: AvatarEntry = {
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
          setIfChanged(entry, current(did));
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

const FILE_IDLE_MS = 15_000;
const FILE_IDLE_MAX = 64;

export function filesOf(
  ctx: Context,
  idleMs = FILE_IDLE_MS,
  maxIdle = FILE_IDLE_MAX,
): (cid: string, type?: string) => Source<string | undefined> {
  const files = (): FileFace | undefined => ctx.get("files", false) as FileFace | undefined;
  interface FileEntry {
    readonly source: Source<string | undefined>;
    readonly retry: () => void;
    readonly drop: () => void;
    readonly isIdle: () => boolean;
  }
  const live = new Map<string, FileEntry>();
  const idleOrder: string[] = [];
  const touchIdle = (key: string): void => {
    const at = idleOrder.indexOf(key);
    if (at >= 0) idleOrder.splice(at, 1);
    idleOrder.push(key);
    while (idleOrder.length > maxIdle) {
      const oldest = idleOrder.shift();
      if (oldest === undefined) break;
      const entry = live.get(oldest);
      if (entry?.isIdle()) entry.drop();
    }
  };
  const untouchIdle = (key: string): void => {
    const at = idleOrder.indexOf(key);
    if (at >= 0) idleOrder.splice(at, 1);
  };
  ctx.effect(
    () => () => {
      for (const entry of [...live.values()]) entry.drop();
      idleOrder.length = 0;
    },
    "ui.files",
  );
  ctx.on("files/changed", (cid) => {
    for (const [key, held] of live) if (key.startsWith(`${cid}\u0000`)) held.retry();
  });
  ctx.on("internal/service", (name) => {
    if (name === "files") for (const held of live.values()) held.retry();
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
    let askAbort: AbortController | undefined;
    let idleTimer: ReturnType<typeof setTimeout> | undefined;
    const clearIdle = (): void => {
      if (idleTimer !== undefined) {
        clearTimeout(idleTimer);
        idleTimer = undefined;
      }
      untouchIdle(key);
    };
    const drop = (): void => {
      clearIdle();
      askAbort?.abort();
      askAbort = undefined;
      asking = false;
      release?.();
      release = undefined;
      url.set(undefined);
      if (live.get(key)?.source === source) live.delete(key);
    };
    const ask = (): void => {
      if (asking || release || listeners === 0 || !cid || cid === "none") return;
      const svc = files();
      if (!svc) return;
      const controller = new AbortController();
      askAbort = controller;
      asking = true;
      void svc
        .show(cid, type, { signal: controller.signal })
        .then(
          (shown) => {
            if (!shown) return;
            if (controller.signal.aborted || listeners === 0) return shown.release();
            release = shown.release;
            url.set(shown.url);
          },
          () => undefined,
        )
        .finally(() => {
          if (askAbort === controller) {
            askAbort = undefined;
            asking = false;
          }
        });
    };
    const source: Source<string | undefined> = {
      getSnapshot: url.getSnapshot,
      subscribe(listener) {
        clearIdle();
        listeners += 1;
        const off = url.subscribe(listener);
        ask();
        return () => {
          off();
          listeners -= 1;
          if (listeners > 0) return;
          if (idleMs > 0 && release !== undefined) {
            touchIdle(key);
            idleTimer = setTimeout(() => {
              idleTimer = undefined;
              if (listeners === 0) drop();
            }, idleMs);
            return;
          }
          drop();
        };
      },
    };
    live.set(key, { source, retry: ask, drop, isIdle: () => listeners === 0 });
    return source;
  };
}
