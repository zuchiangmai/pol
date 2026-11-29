import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    "model.clock": ClockModel;
  }
}

/** The most measurements kept. */
export const CLOCK_KEEP = 400;

/**
 * One measurement, as client/perf.ts sums it up: a page opening ("boot") or a network test ("probe"). The app
 * keeps it as it was given and reads no further than `kind` and `at`.
 */
export interface ClockEntry {
  readonly kind: "boot" | "probe";
  /** When: for a boot, the page's time origin; for a probe, when it ran. Milliseconds since 1970. */
  readonly at: number;
  readonly [field: string]: unknown;
}

export interface ClockModel {
  /** The measurements kept on this device, oldest first; empty until the device's copy has been read. */
  readonly sources: { readonly log: Source<readonly ClockEntry[]> };
  /**
   * Keeps one measurement; the oldest go past CLOCK_KEEP. False when it is not one, or when it is the opening of a
   * page already counted in this run of the app (a clear does not count it again).
   */
  add(entry: ClockEntry): Promise<boolean>;
  /** Forgets every measurement on this device. */
  clear(): Promise<void>;
}
