// For a view's test. A component registered after DeepSeek Harness is drawn
// with the props its registration would give it: `hookOf` makes a selector
// hook of a source (or of a plain value), as dsh's renderer does, and
// `standardKit` is the standard kit with nothing behind it, each member a
// test may give its own. A view that came with pol and was not rewritten yet
// gets `standInOs`: an `os` that answers everything such a view may ask
// (os.ts). A test gives only the members it looks at; a member added later is
// answered here and breaks no test.

import type { Source } from "@pol/app-kit/source";
import { useSyncExternalStore } from "react";
import type { SourceHook, StandardKit } from "./dsh.ts";
import type { OsCity, ViewOs } from "./os.ts";

const still = (): (() => void) => () => {};

/** A selector hook over `source`, as dsh's renderer binds a source given in `inject().hooks`; a plain value never changes. */
export function hookOf<T>(source: Source<T> | T): SourceHook<T> {
  const s: Source<T> =
    source !== null && typeof source === "object" && "getSnapshot" in source && "subscribe" in source
      ? (source as Source<T>)
      : { getSnapshot: () => source as T, subscribe: still };
  return (pick) => pick(useSyncExternalStore(s.subscribe, s.getSnapshot));
}

/**
 * The standard kit (dsh.ts GlobalStandardProps) as a view's test gives it: nobody here, no city, no apps; `over` for
 * the rest. With it, `renderSlot` for a component that declared no places (dsh gives every component one).
 */
export function standardKit(over: Partial<StandardKit> = {}): StandardKit & { readonly renderSlot: object } {
  return {
    renderSlot: () => null,
    useMe: hookOf({ did: undefined }),
    useCity: hookOf({ did: "", name: "", loaded: true, resident: false, roles: [] }),
    useApps: hookOf([]),
    useLink: hookOf("up" as const),
    useName: ((did: string, pick?: unknown) => {
      const name = did.length > 10 ? `…${did.slice(-6)}` : did;
      return typeof pick === "function" ? (pick as (v: string) => unknown)(name) : name;
    }) as StandardKit["useName"],
    useFile: () => undefined,
    useTile: ((_name: string, pick?: unknown) =>
      typeof pick === "function" ? (pick as (v: undefined) => unknown)(undefined) : undefined) as StandardKit["useTile"],
    usePanelInfo: hookOf({
      activePanelId: null,
      app: null,
      rest: "",
      missing: null,
      path: "/",
      search: "",
      hash: "",
      from: undefined,
      move: 0,
      moved: false,
      y: 0,
    }),
    go: () => {},
    toast: () => {},
    renderFactorySlot: () => null,
    ...over,
  };
}

const none = (): (() => void) => () => {};

/** A city in V0.2's shape with nobody in it; a test spreads its own fields over it. */
export const EMPTY_CITY: OsCity = {
  id: "did:zu:city",
  name: "测试城",
  about: "",
  founder: "",
  at: 0,
  home: "",
  logo: "",
  members: new Set(),
  count: 0,
  pending: 0,
  founded: false,
  steward: false,
  visa: false,
  inviter: false,
  applied: false,
  declined: null,
  member: false,
  visiting: true,
  role: "",
  manages: false,
  delisted: new Set(),
  featured: "",
  defaults: [],
  pins: new Map(),
  apps: new Map(),
};

export function standInOs(over: Partial<Omit<ViewOs, "city">> & { readonly city?: Partial<ViewOs["city"]> } = {}): ViewOs {
  const { city, ...rest } = over;
  return {
    app: "app",
    manifest: { id: "app", name: "app", reads: [], frame: "own" },
    me: () => ({ id: "did:zu:me", name: "me" }),
    name: (did, fallback) => fallback ?? did,
    who: (did) => did,
    seat: () => null,
    title: () => "app",
    toast: () => {},
    go: () => {},
    sheet: () => () => {},
    file: async () => undefined,
    onBatch: none,
    versionOf: () => 0,
    circle: { on: none },
    waiting: () => {},
    unread: () => {},
    ...rest,
    city: {
      now: () => null,
      list: () => [],
      go: () => {},
      ready: () => true,
      watch: none,
      on: none,
      get: () => null,
      role: () => "",
      can: () => false,
      members: () => [],
      count: () => 0,
      seats: () => [],
      all: () => new Map(),
      programs: () => [],
      host: () => null,
      tag: () => "",
      key: () => null,
      keyNow: async () => null,
      recheck: async () => null,
      differ: () => {},
      ...city,
    },
  };
}
