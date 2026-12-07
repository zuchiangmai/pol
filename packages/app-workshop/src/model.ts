import type { Source } from "@pol/app-kit";
import type { AppStatus, Shipped } from "@pol/apps";
import type { Listing } from "@pol/contract/market";
import type { WorkshopCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.workshop": WorkshopModel;
  }
}

export const POL = "pol";

export const OWN: ReadonlySet<string> = new Set(["installed", "system", "app"]);

export interface Standing {
  readonly resident: boolean;
  readonly roles: ReadonlySet<string>;
}

export interface Cities {
  readonly home: string;
  readonly label: string;
  readonly shown: string;
  readonly known: readonly string[];
}

export interface Market {
  readonly city: string;
  readonly read: boolean;
  readonly loading: boolean;
  readonly error: string | undefined;
  readonly listings: readonly Listing[];
  readonly defaults: ReadonlySet<string>;
  readonly desk: ReadonlySet<string>;
  readonly takenDown: ReadonlySet<string>;
  readonly down: readonly Listing[];
  readonly optional: ReadonlyMap<string, readonly string[]>;
  readonly standing: Standing | undefined;
  readonly coordinator: boolean;
  readonly names: ReadonlyMap<string, string>;
}

export interface Device {
  readonly apps: readonly AppStatus[];
  readonly shipped: readonly Shipped[];
  readonly services: ReadonlySet<string>;
}

export type LinkOpen =
  | { readonly status: "installed" }
  | { readonly status: "confirm"; readonly listing: Listing }
  | { readonly status: "blocked"; readonly listing: Listing; readonly missingServices: readonly string[] }
  | { readonly status: "missing" };

export interface WorkshopModel {
  readonly sources: {
    readonly cities: Source<Cities>;
    readonly market: Source<Market>;
    readonly device: Source<Device>;
  };
  readonly commands: WorkshopCommands;
  open(): Promise<void>;
  openForLink(target: { readonly id?: string; readonly name?: string }): Promise<LinkOpen>;
  visit(city: string): Promise<void>;
  install(id: string): Promise<void>;
  uninstall(id: string): Promise<void>;
  setEnabled(id: string, on: boolean): Promise<void>;
  update(id: string): Promise<void>;
  setDefault(id: string, on: boolean): Promise<void>;
  setDesk(id: string, on: boolean): Promise<void>;
  setDown(id: string, on: boolean): Promise<void>;
}
