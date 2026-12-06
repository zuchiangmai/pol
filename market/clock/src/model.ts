import type { Source } from "@pol/app-kit";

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
  readonly sources: { readonly log: Source<readonly ClockEntry[]> };
  add(entry: ClockEntry): Promise<boolean>;
  clear(): Promise<void>;
}
