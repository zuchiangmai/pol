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
import type { CardAvatar } from "@pol/app-kit";
import type { Source } from "@pol/app-kit/source";
import * as cordis from "cordis";
import type { ReactNode } from "react";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as reactDom from "react-dom";
import * as reactDomClient from "react-dom/client";
import type { ShellFactories, ShellKit } from "./index.ts";

export type { SlotRegistry, UiRendererService as UiRenderer } from "@deepseek-ai/dsh-client-ui-renderer/client";
export type { SlotScopeAdapter, StandardSourceBinding } from "@deepseek-ai/dsh-client-ui-slots";

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    main: { kind: "keyed"; scope: "root"; owner: { readonly sub: string } };
    "shell.overlay": { kind: "list"; scope: "root" };
  }
  interface GlobalStandardProps extends ShellKit {
    useMe: SnapshotSelectorHook<Me>;
    useCity: SnapshotSelectorHook<CityNow>;
    useApps: SnapshotSelectorHook<readonly AppEntry[]>;
    useLink: SnapshotSelectorHook<LinkNow>;
    useName: KeyedSnapshotSelectorHook<string>;
    useAvatar: KeyedSnapshotSelectorHook<CardAvatar | undefined>;
    useFile: (cid: string, type: string) => string | undefined;
    useTile: KeyedSnapshotSelectorHook<TileNow>;
    go: (address: string, options?: { readonly replace?: boolean }) => void;
    toast: (text: string, bad?: boolean) => void;
  }
  interface SlotScopeTargetMap {
    session: string;
  }
  interface SessionStandardProps {
    cityId: string;
  }
  interface SessionMaybeStandardProps {
    cityId: string | undefined;
  }
  interface SlotFactoryMap extends ShellFactories {}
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
  /** Confirmed domain handle of the city when known on this device. */
  readonly handle?: string;
  /**
   * What follows the name on the home page's title, as the city signed it (zumind 0180): "" when it has none;
   * undefined until the city's signed card is read here.
   */
  readonly tagline?: string;
  /** False until the city's chain has been read once. */
  readonly loaded: boolean;
  readonly resident: boolean;
  /** The offices the person holds here. */
  readonly roles: readonly string[];
  /**
   * When the city was closed, ms (zumind 0184), as its card on this device says; absent while it is open. A closed
   * city can be viewed and not changed: a page shows what it holds and no way to add, change or send anything, and
   * the shell's bar says so once (ui-city).
   */
  readonly closed?: number;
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
 * Draws a place by a name the compiler does not see: not narrowed to the places a registration declared (Embassy's
 * page hands its own one, market/embassy client/face.ts).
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
type BuiltinProcess = {
  getBuiltinModule?: (id: string) => { createRequire?: (url: string) => (specifier: string) => unknown } | undefined;
};
let resolvedRenderer: typeof Client | undefined;
let pendingRenderer: Promise<typeof Client> | undefined;

function buildRenderer(taken: Registration | undefined): typeof Client {
  if (!taken) throw new Error("dsh's renderer did not register itself");
  const built = taken.factory((specifier) => {
    if (Object.hasOwn(given, specifier)) return given[specifier];
    throw new Error(`dsh's renderer asked for ${specifier}, which pol does not give it`);
  }) as typeof Client;
  resolvedRenderer = built;
  return built;
}

function captureTables(): { readonly tables: Table[]; readonly before: (Table["__ModuleLoader__"] | undefined)[] } {
  const tables = [...new Set([globalThis as Table, (globalThis as { window?: Table }).window ?? (globalThis as Table)])];
  const before = tables.map((table) => table.__ModuleLoader__);
  return { tables, before };
}

function restoreTables(tables: readonly Table[], before: readonly (Table["__ModuleLoader__"] | undefined)[]): void {
  tables.forEach((table, i) => {
    const was = before[i];
    if (was === undefined) delete table.__ModuleLoader__;
    else table.__ModuleLoader__ = was;
  });
}

/** Returns dsh's renderer plugin synchronously when preloaded or running in Node, or `undefined` beforehand in browsers. */
export function peekRenderer(): typeof Client | undefined {
  if (resolvedRenderer) return resolvedRenderer;
  const proc = (globalThis as { process?: BuiltinProcess }).process;
  const makeRequire = typeof proc?.getBuiltinModule === "function" ? proc.getBuiltinModule("node:module")?.createRequire : undefined;
  if (typeof makeRequire !== "function") return undefined;
  const req = makeRequire(import.meta.url);
  const { tables, before } = captureTables();
  let taken: Registration | undefined;
  const stand = {
    load(registration: Registration): void {
      taken = registration;
    },
  };
  for (const table of tables) table.__ModuleLoader__ = stand;
  try {
    req("@deepseek-ai/dsh-client-ui-renderer/client");
  } finally {
    restoreTables(tables, before);
  }
  return buildRenderer(taken);
}

/** Loads dsh's renderer plugin once: `apply(ctx)` provides `slots` (the registry) and `uiRenderer` on the context it is given. */
export function loadRenderer(): Promise<typeof Client> {
  if (resolvedRenderer) return Promise.resolve(resolvedRenderer);
  if (!pendingRenderer) {
    pendingRenderer = (async () => {
      const { tables, before } = captureTables();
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
        restoreTables(tables, before);
      }
      return buildRenderer(taken);
    })().catch((err: unknown) => {
      pendingRenderer = undefined;
      throw err;
    });
  }
  return pendingRenderer;
}
