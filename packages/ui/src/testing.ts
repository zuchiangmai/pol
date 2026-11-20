// For a view's test. A component registered after DeepSeek Harness is drawn
// with the props its registration would give it: `hookOf` makes a selector
// hook of a source (or of a plain value), as dsh's renderer does, and
// `standardKit` is the standard kit with nothing behind it, each member a
// test may give its own; a member added later is answered here and breaks no
// test. `standInOs` is for 健康's tests alone (legacy-health).

import type { Source } from "@pol/app-kit/source";
import { useSyncExternalStore } from "react";
import type { SourceHook, StandardKit } from "./dsh.ts";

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

export { standInOs } from "./legacy-health/testing.ts";
