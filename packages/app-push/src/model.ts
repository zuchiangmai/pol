import type { Source } from "@pol/app-kit/source";
import type { Manifest, PublishedApp } from "@pol/device";
import type { PushCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.push": PushModel;
  }
}

export const SUMMARY_MAX = 40;

export interface PushApp extends PublishedApp {
  readonly pending: boolean;
}

export interface Push {
  readonly city: string;
  readonly label: string;
  readonly loaded: boolean;
  readonly resident: boolean;
  readonly myName: string;
  readonly apps: readonly PushApp[];
  readonly services: readonly string[];
  readonly error: string | undefined;
}

export interface Code {
  readonly file: string;
  readonly size: number;
  readonly text: string;
  readonly manifest: Manifest | undefined;
}

export interface Details {
  readonly title: string;
  readonly summary: string;
  readonly category: string;
  readonly version: string;
  readonly color: string;
  readonly icon: string;
}

export interface NewApp extends Details {
  readonly name: string;
  readonly code: string;
}

export interface Change extends Details {
  readonly notes: string;
  readonly code?: string | undefined;
}

export interface PushModel {
  readonly sources: { readonly push: Source<Push> };
  readonly commands: PushCommands;
  inspect(file: { readonly name: string; readonly size: number; readonly text: string }): Promise<Code>;
  publish(app: NewApp): Promise<string>;
  release(id: string, change: Change): Promise<void>;
  withdraw(id: string, ok: boolean): Promise<void>;
}
