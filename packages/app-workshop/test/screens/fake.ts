// A stand-in for what the workshop reads through its ctx, filled from
// screens/data.ts: the city and its listings, the apps on this device, what
// came with pol, the city services, the person. The records themselves are
// not made: readCity, marketOf and readSite are replaced in the tests that
// use this (screens.test.tsx), and answer from the store below.

import type { AppStatus, Shipped } from "@pol/apps";
import type { City } from "@pol/contract/city";
import type { Listing, Market } from "@pol/contract/market";
import type { ServiceStatus } from "@pol/device";
import type { Context } from "cordis";
import * as data from "./data.ts";

export interface Shape {
  /** The city the device lives in; "" for none. */
  readonly city?: string;
  readonly market?: Market;
  /** The market of a city other than the device's. */
  readonly other?: Market;
  readonly coordinator?: boolean;
  readonly apps?: readonly AppStatus[];
  readonly shipped?: readonly Shipped[];
  /** The city's listings are never read: the page waits. */
  readonly loading?: boolean;
  /** Reading the listings fails with this. */
  readonly error?: string;
  readonly me?: string | undefined;
  /** The page serves a catalogue of the apps that came with pol, which cannot be fetched. */
  readonly unreachable?: boolean;
}

/** What the replaced readCity, marketOf and readSite answer from. */
export interface FakeStore {
  town(did: string): City;
  site(did: string): { readonly card: { readonly body: { readonly name: string } } | undefined };
  write(record: { readonly type: string; readonly key: string; readonly to: string; readonly body: unknown }): Promise<void>;
  readonly written: { readonly type: string; readonly key: string; readonly body: unknown }[];
}

export interface Fake {
  readonly ctx: Context;
  readonly store: FakeStore;
  /** The workshop's config. */
  readonly config: { city: string; label: string; catalog: string; followAfterMs: number };
  /** Calls the listeners of an event, as the tree would. */
  emit(event: string, ...args: unknown[]): void;
  /** What the plugin registered and showed. */
  readonly drawn: Map<string, (props: Readonly<Record<string, unknown>>) => unknown>;
  readonly shown: Map<string, unknown>;
  readonly provided: Map<string, unknown>;
  dispose(): void;
}

export function fake(shape: Shape = {}): Fake {
  const city = shape.city ?? data.CITY;
  const apps: AppStatus[] = [...(shape.apps ?? data.APPS)];
  const listeners = new Map<string, ((...args: unknown[]) => unknown)[]>();
  const disposers: (() => void)[] = [];
  const drawn = new Map<string, (props: Readonly<Record<string, unknown>>) => unknown>();
  const shown = new Map<string, unknown>();
  const provided = new Map<string, unknown>();
  const written: FakeStore["written"] = [];
  const store: FakeStore = {
    town: () => data.town(shape.coordinator ?? false),
    site: (did) => ({ card: data.NAMES[did] === undefined ? undefined : { body: { name: data.NAMES[did] as string } } }),
    async write(record) {
      written.push(record);
    },
    written,
  };
  const marketFor = (to: string): Market => (to === city ? (shape.market ?? data.MARKET) : (shape.other ?? data.EMPTY_MARKET));
  const services = {
    get: (name: string): unknown =>
      ({
        keys: { did: () => ("me" in shape ? shape.me : data.ME) },
      })[name],
  };
  const ctx = {
    effect(fn: () => () => void) {
      const off = fn();
      disposers.push(off);
      return off;
    },
    on(event: string, fn: (...args: unknown[]) => unknown) {
      listeners.set(event, [...(listeners.get(event) ?? []), fn]);
      return () =>
        listeners.set(
          event,
          (listeners.get(event) ?? []).filter((f) => f !== fn),
        );
    },
    get: services.get,
    provide(name: string, value: unknown) {
      provided.set(name, value);
      return () => provided.delete(name);
    },
    logger: () => ({ warn: () => {}, info: () => {}, debug: () => {} }),
    views: {
      register(slot: string, fn: (props: Readonly<Record<string, unknown>>) => unknown) {
        drawn.set(slot, fn);
      },
      show(view: string, api: unknown) {
        shown.set(view, api);
      },
      refresh() {},
    },
    store,
    projections: {
      register(unit: { readonly key: string }) {
        const isListings = unit.key.startsWith("listings:");
        const snap = isListings ? Object.assign([], { market: marketFor(unit.key.replace(/^listings:/, "")) }) : [];
        const status =
          isListings && shape.loading
            ? { ready: false }
            : isListings && shape.error !== undefined
              ? { ready: true, error: shape.error }
              : { ready: true };
        return {
          getSnapshot: () => snap,
          subscribe: () => () => {},
          status: { getSnapshot: () => status, subscribe: () => () => {} },
          settled() {
            if (isListings) {
              if (shape.loading) return new Promise(() => {});
              if (shape.error !== undefined) return Promise.reject(new Error(shape.error));
              return Promise.resolve(snap);
            }
            return Promise.resolve([]);
          },
          dispose() {},
        };
      },
    },
    apps: {
      list: () => [...apps],
      installed: (id: string) => apps.find((a) => a.id === id),
      shipped: () => [...(shape.shipped ?? data.SHIPPED)],
      follow: async () => {},
      setEnabled: async () => {},
      applyDefaults: async () => {},
      install: async () => {},
      uninstall: async () => {},
      update: async () => {},
    },
    services: { list: (): ServiceStatus[] => [...data.SERVICES] },
  };
  return {
    ctx: ctx as unknown as Context,
    store,
    config: { city, label: data.LABEL, catalog: shape.unreachable ? "http://page.invalid/market/index.json" : "", followAfterMs: 0 },
    emit(event, ...args) {
      for (const fn of listeners.get(event) ?? []) fn(...args);
    },
    drawn,
    shown,
    provided,
    dispose() {
      for (const off of disposers.splice(0)) off();
    },
  };
}

/** The listings a stand-in market holds, for a test that looks one up. */
export const listingOf = (market: Market, id: string): Listing | undefined => market.listings.find((l) => l.id === id);
