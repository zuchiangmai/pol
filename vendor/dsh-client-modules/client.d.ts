import type { DshClientModuleManifest as ClientBundleRegistration } from "./src/client-module.ts";

export type { ClientBundleRegistration };

export interface WebBootRelease {
  version: string;
  commit?: string;
}

export interface WebBootEntry {
  id: string;
  url: string;
  rev: string;
  inject?: string[];
  immediately?: boolean;
  external?: string[];
}

export interface WebBootBatch {
  phase: "bootstrap" | "application";
  url: string;
  rev: string;
  entries: string[];
}

export interface WebBootGraph {
  rev: string;
  release?: WebBootRelease;
  entries: WebBootEntry[];
  batches: WebBootBatch[];
}

export interface BootModuleRow extends Pick<WebBootEntry, "id" | "url" | "rev"> {
  initialUrl: string;
  inject: string[];
  external: string[];
  isolation: { readonly script: boolean; readonly style: boolean };
}

export interface BootManifest extends Pick<WebBootGraph, "rev" | "release"> {
  modules: BootModuleRow[];
  plugins: { id: string; inject: string[]; immediately: boolean }[];
}

export interface ClientBootstrapModule {
  id: string;
  exports: Record<string, unknown>;
}

export interface ClientModuleLoaderTarget {
  mode: "queue" | "live";
  pendingQueue: ClientBundleRegistration[];
  load(registration: ClientBundleRegistration): void;
  create(options: ClientModuleCreateOptions): ClientModuleSystem;
}

export interface ClientModuleCreateOptions {
  boot: unknown;
  staticModules: readonly ClientBundleRegistration[];
  loadBundle?: (url: string) => Promise<void>;
  resolveAsset?: (reference: string) => string;
}

export interface ClientModuleSystem {
  readonly manifest: BootManifest;
  import(specifier: string): Promise<unknown>;
  prefetch(id: string): Promise<void>;
  importError(id: string): Error | undefined;
  invalidate(id: string, rev?: string): void;
  dispose(): Promise<void>;
}

export declare function createClientModuleSystem(
  target: ClientModuleLoaderTarget,
  bootstrapModule: ClientBootstrapModule,
  options: ClientModuleCreateOptions,
): ClientModuleSystem;

export declare function parseBootManifest(wire: unknown): BootManifest;
export declare function comboReference(ids: readonly string[], rev: string, sourceMap?: boolean): string;

export interface ClientReleaseChange {
  readonly page: WebBootRelease | undefined;
  readonly previous: WebBootRelease | undefined;
  readonly host: WebBootRelease | undefined;
}

export declare class ReleaseChangeGate {
  constructor(page: WebBootRelease | undefined);
  readonly matches: boolean;
  readonly change: {
    getSnapshot(): ClientReleaseChange | undefined;
    subscribe(listener: () => void): () => void;
  };
  observe(release: WebBootRelease | undefined): boolean;
  dismiss(): void;
}

export declare class DocumentStyles {
  constructor(container: HTMLElement, system: ClientModuleSystem);
  mount(): void;
  dispose(): void;
}
