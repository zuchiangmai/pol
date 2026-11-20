// What 水钟's two sides share (packages/ui/README.md): the object layer
// (index.ts, log.ts) keeps the measurements on this device and hands the page
// this model; the interface plugin (client/) measures the page, probes the
// network, exports and asks before clearing, all of which touch the page.

import type { Source } from "@pol/app-kit";

declare module "cordis" {
  interface Context {
    /** 水钟's model, provided by the door for the app (packages/device views.ts show). */
    "model.clock": ClockModel;
  }
}

/** The most measurements kept (V0.2's KEEP). */
export const CLOCK_KEEP = 400;

/**
 * One measurement, in V0.2's shape (client/perf.ts): a page opening ("boot") or a network test ("probe"). The app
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
