// Starting a tree from a profile (ARCHITECTURE.md "Boot, bundles, and profiles"): compose the
// layers, hand the rows to the loader, wait until it settles, then check the
// required rows. Only a profile starts pol; there is no other entry point.

import type { Entry } from "@cordisjs/loader";
import { Context, type FiberState } from "cordis";
import { type ModuleTable, PolLoader } from "./loader.ts";
import { type Composition, compose, type Layer } from "./rows.ts";

export type TreeKind = "host" | "device" | "page";

/**
 * The rows that make a usable tree. Fixed here, not in a profile: the software
 * decides what its frame is, not a layer of configuration (dsh app-boot). A
 * listed row that is missing or disabled does not stop the start; one that is
 * enabled and does not activate does.
 */
const DEVICE = ["keys", "services", "env", "confirm", "data", "link", "store", "sync", "files", "projections"] as const;

export const REQUIRED = {
  host: ["http", "did", "auth", "records", "sync", "blobs", "cities", "svc"],
  device: DEVICE,
  // The device's page: the device's frame, and the rows that draw it (packages/bundle-page), as dsh's
  // requiredClientEntryNames are: the renderer, the words its entries are given, the layout that occupies `root`,
  // and the city its session scope is (the renderer draws nothing without one).
  page: [...DEVICE, "ui-renderer", "locale", "ui-layout", "ui-city"],
} as const satisfies Record<TreeKind, readonly string[]>;

export interface Profile {
  readonly name: string;
  readonly kind: TreeKind;
  readonly layers: readonly Layer[];
}

export interface App {
  readonly ctx: Context;
  readonly loader: PolLoader;
  readonly composition: Composition;
  dispose(): Promise<void>;
}

/** One row that did not activate, and why. */
export interface Failure {
  readonly id: string;
  readonly required: boolean;
  readonly reason: string;
}

export class BootError extends Error {
  override name = "BootError";
  readonly failures: readonly Failure[];
  constructor(failures: readonly Failure[]) {
    super(`${failures.length} required row(s) did not activate:\n${failures.map((f) => `  ${f.id}: ${f.reason}`).join("\n")}`);
    this.failures = failures;
  }
}

// FiberState is a const enum in vendor/cordis; its values cannot be read here.
const ACTIVE = 2 as FiberState.ACTIVE;

export interface BootOptions {
  /** For a tree without Node's module resolution, such as the device page. */
  readonly modules?: ModuleTable;
}

/** Starts the tree a profile describes, with any overlays on top (a city's patch, `--patch` files). */
export async function boot(profile: Profile, overlays: readonly Layer[] = [], options: BootOptions = {}): Promise<App> {
  const composition = compose([...profile.layers, ...overlays]);
  const ctx = new Context();
  await ctx.plugin(PolLoader, options.modules ? { modules: options.modules } : {});
  const loader = ctx.get("loader");
  if (!(loader instanceof PolLoader)) throw new Error("the loader did not start");
  for (const warning of composition.warnings) ctx.logger("boot").warn(warning);

  await loader.root.update(structuredClone(composition.rows));
  await loader.await();

  const failures = await audit(loader, REQUIRED[profile.kind]);
  for (const failure of failures.filter((f) => !f.required)) ctx.logger("boot").warn(`${failure.id}: ${failure.reason}`);
  const fatal = failures.filter((f) => f.required);
  if (fatal.length > 0) {
    await ctx.fiber.dispose();
    throw new BootError(fatal);
  }
  return { ctx, loader, composition, dispose: async () => void (await ctx.fiber.dispose()) };
}

/** The services an app's model is provided as (packages/device views.ts): a row waiting for one waits for its app. */
const MODEL = "model.";

/**
 * Every enabled row that is not active, required or not. A row that waits only for apps' models is not one: it is
 * an app's interface (dsh's way, an interface plugin injects its object layer's service), and it comes up with its
 * app; what went wrong with the app is the app's own row's to say.
 */
export async function audit(loader: PolLoader, required: readonly string[]): Promise<Failure[]> {
  const failures: Failure[] = [];
  for (const entry of loader.entries()) {
    const failure = await failureOfEntry(loader, entry, required);
    if (failure) failures.push(failure);
  }
  return failures;
}

/** The row `id` as audit sees it: why it is enabled and not active, or undefined when it is active or disabled. */
export async function failureOf(loader: PolLoader, id: string): Promise<Failure | undefined> {
  return failureOfEntry(loader, loader.resolve(id), []);
}

const isActive = (entry: Entry): boolean => entry.innerFiber?.state === ACTIVE;

async function failureOfEntry(loader: PolLoader, entry: Entry, required: readonly string[]): Promise<Failure | undefined> {
  if (entry.options.group || entry.options.disabled) return undefined;
  if (isActive(entry)) return undefined;
  const error: unknown = await entry.innerFiber?.await().then(
    () => undefined,
    (e: unknown) => e,
  );
  // A row still loading when asked (just turned on) may have become active meanwhile.
  if (error === undefined && isActive(entry)) return undefined;
  const missing = missingFor(entry, loader);
  if (!(error instanceof Error) && missing.length > 0 && missing.every((name) => name.startsWith(MODEL))) return undefined;
  return { id: entry.options.id, required: required.includes(entry.options.id), reason: reasonOf(entry, error, missing) };
}

/** What the row declares, and what its plugin declares in its own `inject`, that the tree does not have. */
function missingFor(entry: Entry, loader: PolLoader): string[] {
  const declared = new Set([...Object.keys(entry.inject), ...Object.keys(entry.innerFiber?.inject ?? {})]);
  return [...declared].filter((name) => loader.ctx.get(name) === undefined);
}

function reasonOf(entry: Entry, error: unknown, missing: readonly string[]): string {
  if (error instanceof Error) return error.message;
  if (missing.length > 0) return `waiting for ${missing.join(", ")}`;
  return entry.innerFiber ? "not active" : "did not load; see the log";
}
