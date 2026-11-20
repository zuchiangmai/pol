// DeepSeek Harness's React renderer (@deepseek-ai/dsh-client-ui-renderer),
// loaded as it ships. Its browser file is not an ES module: it hands a
// factory to dsh's module table (window.__ModuleLoader__) and asks that table
// for React, the slot registry and Cordis. pol has no such table, so this file
// stands in for it once: it takes the factory and gives it pol's own modules.
// The Cordis it gets is pol's (vendor/cordis), not dsh's fork (zumind 0109).
//
// The types are dsh's own: the tsconfigs map `@deepseek-ai/cordis` to pol's
// Cordis, so `ctx.slots` is dsh's SlotRegistry and `ctx.uiRenderer` its mount
// face, and pol's slots merge into dsh's SlotMap here. This is the one file
// in pol that imports dsh's packages.

import type { SnapshotSelectorHook } from "@deepseek-ai/dsh-client-store";
import type * as Client from "@deepseek-ai/dsh-client-ui-renderer/client";
import type {
  ComposedProps,
  EntryKeyOf,
  FactoryComponentPropsOf,
  GlobalStandardProps,
  KeyedSnapshotSelectorHook,
  PropsRenderFactories,
  PropsRenderSlots,
  SlotFactoryMap,
  SlotMap,
} from "@deepseek-ai/dsh-client-ui-slots";
import * as slots from "@deepseek-ai/dsh-client-ui-slots";
import type { Source } from "@pol/app-kit/source";
import type { CityBarProps, CityMarkFace } from "@pol/ui-city/model";
import type { PanelInfo } from "@pol/ui-layout/panel";
import * as cordis from "cordis";
import type { ReactNode } from "react";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as reactDom from "react-dom";
import * as reactDomClient from "react-dom/client";

export type { SlotRegistry, UiRendererService as UiRenderer } from "@deepseek-ai/dsh-client-ui-renderer/client";
export type { LocaleFace, SlotScopeAdapter, StandardSourceBinding } from "@deepseek-ai/dsh-client-ui-slots";

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    /**
     * A page, by key, as dsh's ui-layout dispatches its main area (declared by the layout's frame, packages/client
     * ui-layout): an app's page under the app's short name, a page of the shell under its key ("shell.home"). The
     * owner says where in itself the page is (for an app, the part of the address after the app). Which entry draws
     * an address is ctx.layout's (entriesAt).
     */
    main: { kind: "keyed"; scope: "root"; owner: { readonly sub: string } };
    /** What lies over every page, as dsh's ui-layout's overlay: a list, each entry drawn over the page. */
    "shell.overlay": { kind: "list"; scope: "root" };
    /** A resident's public page (/@name): their name, and the page within their site (packages/ui pages.tsx declares it). */
    "shell.person": { kind: "list"; scope: "root"; owner: { readonly sub: string } };
  }
  /**
   * What every component is given, whatever it is registered into (dsh's global seat): who is here, the apps, the
   * way to the host, a person's name, a file to show (the React layer, service.ts from standard.ts); the city this
   * page is in (ui-city); and two actions, to move to an address and to say a line at the foot of the page (ui-layout).
   */
  interface GlobalStandardProps {
    /** The person on this device. */
    useMe: SnapshotSelectorHook<Me>;
    /** The city this page is in, as this device holds it. Given by ui-city. */
    useCity: SnapshotSelectorHook<CityNow>;
    /** The apps installed here, each with its name in the person's words. */
    useApps: SnapshotSelectorHook<readonly AppEntry[]>;
    /** How the way to the city's host stands. */
    useLink: SnapshotSelectorHook<LinkNow>;
    /** What a person is called (`useName(did)`): their name, or the end of their DID while none is known. */
    useName: KeyedSnapshotSelectorHook<string>;
    /** An address an <img>, <audio> or <a> can show for a file (`useFile(cid, mediaType)`); undefined until it can be had. */
    useFile: (cid: string, type: string) => string | undefined;
    /** What an app says on its desktop tile (`useTile(app's name)`): a count, its line, a dot; undefined when it says nothing. */
    useTile: KeyedSnapshotSelectorHook<TileNow>;
    /** Where the page is: the address, the page it is, the move it came by (dsh's usePanelInfo). Given by ui-layout. */
    usePanelInfo: SnapshotSelectorHook<PanelInfo>;
    /** Moves to an address of this page, as a link in the page would: pol's (/workshop) or V0.2's (/events/abc). Given by ui-layout. */
    go: (address: string) => void;
    /** Says one line at the foot of the page; `bad` for bad news, which stays longer. Given by ui-layout. */
    toast: (text: string, bad?: boolean) => void;
  }
  /** The city a session-scoped area is bound to (ui-city): dsh's session is the city this page shows, by its DID. */
  interface SlotScopeTargetMap {
    session: string;
  }
  /** What a component in a session-scoped place is given (ui-city): the DID of the city it is bound to. */
  interface SessionStandardProps {
    cityId: string;
  }
  /** The same in a place where a city may be bound or not: undefined while none is. */
  interface SessionMaybeStandardProps {
    cityId: string | undefined;
  }
  /**
   * dsh's reusable Component Factories (its ui-slots README): a part one plugin defines with its own sources and
   * words, which any component draws with `renderFactorySlot(name, props)`; with the plugin away, the fallback.
   */
  interface SlotFactoryMap {
    /**
     * A page's bar (ui-city): the way back, the page's picture and name, and at its end the city's mark, which says how
     * the way to the city stands and opens the city's sheet.
     */
    "city.bar": { scope: "root"; props: CityBarProps; inject: CityMarkFace; locale: "pol-shell" };
    /** The line under a page's bar (ui-city): the device and the city filling in each other's records, or no way to the city. */
    "city.line": { scope: "root"; inject: CityMarkFace };
    /** The desktop's city button (ui-city): the city's mark and name, how the person stands there, the word; opens the city's sheet. */
    "city.button": { scope: "root"; inject: CityMarkFace; locale: "pol-shell" };
  }
  /** pol's words are V0.2's language packs: any domain, keyed by its source sentences (v02/lib/i18n.js `domain`). */
  interface LocaleNamespaceMap {
    [domain: string]: string;
  }
}

/** The person on this device: their DID; undefined while no identity is unlocked. */
export interface Me {
  readonly did: string | undefined;
}

/** The city this page is in, as this device holds it. Its DID is empty when the page is in none. */
export interface CityNow {
  readonly did: string;
  readonly name: string;
  /** False until the city's chain has been read once. */
  readonly loaded: boolean;
  readonly resident: boolean;
  /** The offices the person holds here. */
  readonly roles: readonly string[];
}

/** An app installed here: its short name, and its name in the person's words. */
export interface AppEntry {
  readonly id: string;
  readonly name: string;
  readonly title: string;
  readonly publisher: string;
  readonly enabled: boolean;
}

/**
 * What an app says on its desktop tile: how many things wait for the person (`waiting`, with the tile's own line
 * `label`), and whether something is not yet seen (`unread`). From the app's model (its `tile` source), or from what a
 * view not rewritten yet told V0.2's os (os.waiting, os.unread).
 */
export interface TileNow {
  readonly waiting: number;
  readonly label: string;
  readonly unread: boolean;
}

/** How the way to the city's host stands (packages/device link.ts). */
export type LinkNow = "up" | "retrying" | "down";

/** A source as dsh's renderer binds one to a component's hook: a snapshot, and word that it changed (@pol/app-kit). */
export type { Source };

/** The hook a component gets for a source named in `inject().hooks`: `use<Name>(pick)`. */
export type SourceHook<T> = SnapshotSelectorHook<T>;

/**
 * What a component registered into `main` is given (dsh's composed props, not written out by hand): the standard
 * kit, the owner's `sub`, its registration's inject face with each source in `hooks` as a selector hook
 * `use<Name>`, and `t` when the registration names a `locale`. `Face` is what its `inject()` returns.
 */
export type MainProps<Face extends object, Domain extends string | undefined = undefined> = ComposedProps<
  "main",
  string,
  never,
  undefined,
  Face,
  never,
  Domain
>;

/**
 * What a component registered into slot `K` is given: as MainProps, for any slot, with the children it declared
 * (`Children`, drawn with renderSlot) and its `t` when the registration names a `locale`.
 */
export type EntryProps<
  K extends keyof SlotMap & string,
  Face extends object,
  Children extends keyof SlotMap & string = never,
  Domain extends string | undefined = undefined,
> = ComposedProps<K, EntryKeyOf<K>, Children, undefined, Face, never, Domain>;

/** What a component registered as factory `F` is given (dsh's FactoryComponentPropsOf): the caller's props, its own share, the standard kit. */
export type FactoryProps<F extends keyof SlotFactoryMap & string> = FactoryComponentPropsOf<F>;

/** What every registered component is given beside its own share: the standard kit, and the way to draw a component factory. */
export type StandardKit = GlobalStandardProps & PropsRenderFactories;

/** What a component that declared these children draws them with. */
export type RenderSlotOf<S extends keyof SlotMap & string> = PropsRenderSlots<S>["renderSlot"];

/**
 * What a view that came with pol (views/) draws the places it left with. Its places are named in its folder's
 * index.ts, data the compiler does not see, and its props are V0.2's: so this one is not narrowed to them.
 */
export type RenderSlot = (name: string, owner?: object, options?: { entryKey?: string; fallback?: ReactNode }) => ReactNode;

interface Registration {
  readonly id: string;
  factory(require: (specifier: string) => unknown): unknown;
}

const given: Readonly<Record<string, unknown>> = {
  react,
  "react-dom": reactDom,
  "react-dom/client": reactDomClient,
  "react/jsx-runtime": jsxRuntime,
  "@deepseek-ai/dsh-client-ui-slots": slots,
  "@deepseek-ai/cordis": cordis,
};

type Table = { __ModuleLoader__?: { load(registration: Registration): void } };
// The file reaches for `window`; in a browser that is the global object, in a test's DOM it may be another.
const tables = [...new Set([globalThis as Table, (globalThis as { window?: Table }).window ?? (globalThis as Table)])];
const before = tables.map((table) => table.__ModuleLoader__);
let taken: Registration | undefined;
const stand = {
  load(registration: Registration): void {
    taken = registration;
  },
};
for (const table of tables) table.__ModuleLoader__ = stand;
try {
  await import("@deepseek-ai/dsh-client-ui-renderer/client");
} finally {
  tables.forEach((table, i) => {
    const was = before[i];
    if (was === undefined) delete table.__ModuleLoader__;
    else table.__ModuleLoader__ = was;
  });
}
if (!taken) throw new Error("dsh's renderer did not register itself");

/** dsh's renderer plugin: `apply(ctx)` provides `slots` (the registry) and `uiRenderer` on the context it is given. */
export const renderer = taken.factory((specifier) => {
  if (Object.hasOwn(given, specifier)) return given[specifier];
  throw new Error(`dsh's renderer asked for ${specifier}, which pol does not give it`);
}) as typeof Client;
