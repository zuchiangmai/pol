// DeepSeek Harness's React renderer (@deepseek-ai/dsh-client-ui-renderer),
// loaded as it ships. Its browser file is not an ES module: it hands a
// factory to dsh's module table (window.__ModuleLoader__) and asks that table
// for React, the slot registry and Cordis. pol has no such table, so this file
// stands in for it once: it takes the factory and gives it pol's own modules.
// The Cordis it gets is pol's (vendor/cordis), not dsh's fork (zumind 0109).

import * as slots from "@deepseek-ai/dsh-client-ui-slots";
import type { Context } from "cordis";
import * as cordis from "cordis";
import type { ReactNode } from "react";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as reactDom from "react-dom";
import * as reactDomClient from "react-dom/client";

/** A source as dsh's renderer binds one to a component's hook: a snapshot, and word that it changed. */
export interface Source<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

/** The hook a component gets for a source named in `inject().hooks`: `use<Name>(pick)`. */
export type SourceHook<T> = <R>(pick: (value: T) => R) => R;

/** What a component with declared children draws them with. */
export type RenderSlot = (name: string, owner?: object, options?: { entryKey?: string; fallback?: ReactNode }) => ReactNode;

/**
 * dsh's slot registry, as far as pol uses it. Its own types check every slot
 * against a table merged in by declaration; pol's slots are few and named
 * here, so the registry is used through this narrower face.
 */
export interface Registry {
  register(
    options: {
      readonly name: string;
      readonly key?: string;
      readonly id?: string;
      readonly order?: number;
      readonly children?: Readonly<Record<string, { readonly kind: string; readonly scope: string }>>;
      readonly inject?: () => object;
    },
    component: (props: never) => ReactNode,
  ): () => void;
  /** Runs `callback` once `slot` is declared, and again whenever it is declared anew. */
  inject(slot: string, callback: () => () => void): () => void;
  /** Says what a scope other than the root is bound to. dsh's renderer wraps the whole tree in its session scope. */
  installScope(scope: "session", adapter: { readonly current: Source<object>; bindingSource(): Source<object> }): void;
  /** Installs the words: an entry registered with `locale` gets that domain's `t`, anew whenever the revision moves. */
  installLocale(face: LocaleFace): void;
  /** Calls `listener` when an entry crashes while drawing; what it returns stops that. */
  onEntryError(
    listener: (
      key: string,
      registration: { readonly registrant?: string | undefined },
      error: unknown,
      info: { abdicated: boolean },
    ) => void,
  ): () => void;
}

/** The words, as dsh's renderer reads them: a domain's `t`, and a revision that moves when the words change. */
export interface LocaleFace extends Source<{ readonly revision: number }> {
  bind(domain: string): (source: string, values?: Readonly<Record<string, unknown>>) => string;
}

export interface UiRenderer {
  /** Draws the registered root into `container`; what it returns takes it away. */
  mount(container: HTMLElement): () => void;
}

interface DshRenderer {
  /** Provides `slots` (the registry) and `uiRenderer` on the context it is given. */
  apply(ctx: Context): void;
}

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

/** dsh's renderer plugin. */
export const renderer = taken.factory((specifier) => {
  if (Object.hasOwn(given, specifier)) return given[specifier];
  throw new Error(`dsh's renderer asked for ${specifier}, which pol does not give it`);
}) as DshRenderer;
