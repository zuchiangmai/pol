const READS = new Set([
  "latest",
  "bodyScans",
  "fdTrials",
  "bikeRides",
  "bikeSeries",
  "searchMetrics",
  "metricsByCode",
  "reviews",
  "userMetrics",
  "sources",
  "batches",
  "batch",
  "counts",
  "chatSessions",
  "chatRead",
  "aiKey",
  "aiFindMetrics",
  "aiObservations",
  "aiSearchReports",
  "aiReadReport",
  "aiListReports",
  "syncJoinable",
]);

/** Holds writes and exports until the database's integrity check has run, while the first screen's reads go ahead. */
export interface CheckGate {
  /** Runs the check first when it is still due and `op` is not a plain read; returns what the check found wrong. */
  before(op: string): string[];
  /** Runs the check now if it is still due; returns what it found wrong. */
  run(): string[];
}

/** A gate around `check`, which runs at most once; `due` false means a recent check stands for this open. */
export function checkGate(check: () => string[], due: boolean): CheckGate {
  let pending = due;
  const run = () => {
    if (!pending) return [];
    pending = false;
    return check();
  };
  return { run, before: (op) => (READS.has(op) ? [] : run()) };
}
