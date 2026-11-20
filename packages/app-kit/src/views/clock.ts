// What 水钟 hands to its view (ctx.views.show("clock", log)), and what the
// view makes of it. V0.2's clock gave its view one api: list, probing,
// subscribe, probe, exportJson, exportCsv, clear. In pol it is split. The app
// (market/clock) only keeps the measurements on this device and answers the
// list; taking a measurement, probing the network, exporting and asking
// before clearing touch the page, so the view does them (packages/ui
// views/clock) and builds V0.2's api on top of this log.

/**
 * One measurement, in V0.2's shape (v02/lib/perf.js): a page opening
 * ("boot", from summarize) or a network probe ("probe"). The app keeps it as
 * it was given and does not read further than `kind` and `at`.
 */
export interface ClockEntry {
  readonly kind: "boot" | "probe";
  /** When: for a boot, the page's time origin; for a probe, when it ran. Milliseconds since 1970. */
  readonly at: number;
  readonly [field: string]: unknown;
}

/** What the app hands over: the measurements kept on this device, oldest first. */
export interface ClockLog {
  /** Answers at once; empty until the device's copy has been read. */
  list(): readonly ClockEntry[];
  /** Whether the opening of the page whose time origin is `at` is already counted. */
  has(at: number): boolean;
  subscribe(listener: () => void): () => void;
  /**
   * Keeps one measurement; the oldest go past CLOCK_KEEP. False when it is not
   * one, or when it is the opening of a page already counted in this run.
   */
  add(entry: ClockEntry): Promise<boolean>;
  /** Forgets every measurement on this device. */
  clear(): Promise<void>;
}

/** What V0.2's view was written against (sibian-os src/apps/clock/index.js), built by the view from a ClockLog. */
export interface ClockApi {
  list(): readonly ClockEntry[];
  probing(): boolean;
  subscribe(listener: () => void): () => void;
  probe(): Promise<ClockEntry | null>;
  exportJson(): void;
  exportCsv(): void;
  /** Asks first, on a sheet. */
  clear(): void;
}

/** The most measurements kept (V0.2's KEEP). */
export const CLOCK_KEEP = 400;
