const READS = new Set([
  "latest",
  "bodyScans",
  "fdTrials",
  "bikeRides",
  "bikeSeries",
  "dynamoTests",
  "dynamoSeries",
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
  "libList",
  "libUsable",
  "libPacks",
  "libSubs",
  "sleepNights",
  "sleepSummary",
  "sleepPage",
  "getSettings",
  "cvdRecord",
  "libWithdrawn",
  "libFlags",
  "libMine",
  "libCatalog",
  "libPackMembers",
  "libRead",
  "libSearch",
  "libWasReset",
  "syncJoinable",
]);

export interface CheckGate {
  before(op: string): string[];
  run(): string[];
}

export function checkGate(check: () => string[], due: boolean): CheckGate {
  let pending = due;
  const run = () => {
    if (!pending) return [];
    pending = false;
    return check();
  };
  return { run, before: (op) => (READS.has(op) ? [] : run()) };
}
