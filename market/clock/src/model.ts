import type { Source } from "@pol/app-kit";
import type { ClockCommands } from "./commands.ts";

declare module "cordis" {
  interface Context {
    "model.clock": ClockModel;
  }
}

export const CLOCK_KEEP = 400;

export interface ClockEntry {
  readonly kind: "boot" | "probe";
  readonly at: number;
  readonly [field: string]: unknown;
}

export interface ClockModel {
  readonly sources: {
    readonly log: Source<readonly ClockEntry[]>;
    readonly probing: Source<boolean>;
  };
  readonly commands: ClockCommands;
  add(entry: ClockEntry): Promise<boolean>;
  clear(): Promise<void>;
}
