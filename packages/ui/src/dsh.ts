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
import type { PropsRenderSlots, SlotMap } from "@deepseek-ai/dsh-client-ui-slots";
import * as slots from "@deepseek-ai/dsh-client-ui-slots";
import * as cordis from "cordis";
import type { ReactNode } from "react";
import * as react from "react";
import * as jsxRuntime from "react/jsx-runtime";
import * as reactDom from "react-dom";
import * as reactDomClient from "react-dom/client";

export type { SlotRegistry, UiRendererService as UiRenderer } from "@deepseek-ai/dsh-client-ui-renderer/client";
export type { LocaleFace, SlotScopeAdapter } from "@deepseek-ai/dsh-client-ui-slots";

declare module "@deepseek-ai/dsh-client-ui-slots" {
  interface SlotMap {
    /** An app's own page, under the app's name; the owner says where in itself the app is. */
    "city.app": { kind: "keyed"; scope: "root"; owner: { readonly sub: string } };
    /** What lies over every page: the line at its foot, the sheets. */
    "city.overlay": { kind: "list"; scope: "root" };
    /** A resident's public page (/@name): their name, and the page within their site. */
    "shell.person": { kind: "list"; scope: "root"; owner: { readonly sub: string } };
  }
  /** pol's words are V0.2's language packs: any domain, keyed by its source sentences (v02/lib/i18n.js `domain`). */
  interface LocaleNamespaceMap {
    [domain: string]: string;
  }
}

/** A source as dsh's renderer binds one to a component's hook: a snapshot, and word that it changed. */
export interface Source<T> {
  getSnapshot(): T;
  subscribe(listener: () => void): () => void;
}

/** The hook a component gets for a source named in `inject().hooks`: `use<Name>(pick)`. */
export type SourceHook<T> = SnapshotSelectorHook<T>;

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
