import type { Handlers } from "./handlers.ts";

type OpSpec = { kind: "read" } | { kind: "write"; db: "main" | "lib"; fkOff?: true } | { kind: "heavy"; reads?: true };

const read: OpSpec = { kind: "read" };
const main: OpSpec = { kind: "write", db: "main" };
const lib: OpSpec = { kind: "write", db: "lib" };
const fkOff: OpSpec = { kind: "write", db: "main", fkOff: true };
const heavy: OpSpec = { kind: "heavy" };
const dump: OpSpec = { kind: "heavy", reads: true };

export const OPS: Record<keyof Handlers, OpSpec> = {
  latest: read,
  history: read,
  recentDays: read,
  bodyScans: read,
  fdTrials: read,
  bikeRides: read,
  fitRides: read,
  fitBase: read,
  dynamoTests: read,
  dynamoSeries: read,
  bikeSeries: read,
  searchMetrics: read,
  metricsByCode: read,
  enterManual: fkOff,
  editManual: fkOff,
  removeManual: fkOff,
  ingest: main,
  exportCounts: read,
  exportRows: read,
  importApple: heavy,
  importRoom: main,
  eraseRoomStay: fkOff,
  roomStays: read,
  roomLatest: read,
  roomSeries: read,
  roomNights: read,
  roomReport: read,
  roomFirst: read,
  setRoomFirst: main,
  importLink: fkOff,
  reviews: read,
  userMetrics: read,
  nextAt: read,
  blobSeen: read,
  aliasCodes: read,
  blobKept: read,
  pendingOf: read,
  renameReview: main,
  ingestOcr: heavy,
  confirmReview: fkOff,
  discardReview: fkOff,
  sources: read,
  batches: read,
  batch: read,
  eraseBatch: fkOff,
  eraseSource: fkOff,
  meals: read,
  mealAccounts: read,
  lastMeal: read,
  importMeals: main,
  leaveMealOut: main,
  counts: read,
  exportPlain: dump,
  chatSessions: read,
  chatRead: read,
  chatAdd: main,
  chatErase: main,
  chatEraseAll: main,
  aiKey: read,
  aiSetKey: main,
  aiFindMetrics: read,
  aiObservations: read,
  aiSearchReports: read,
  aiReadReport: read,
  aiListReports: read,
  libList: read,
  libUsable: read,
  libWasReset: read,
  libResetSeen: lib,
  libAdd: heavy,
  libRemove: lib,
  libMine: dump,
  libFlags: read,
  libSetFlag: lib,
  libWithdrawn: read,
  sleepNights: read,
  sleepSummary: read,
  sleepPage: read,
  getSettings: read,
  cvdRecord: read,
  cvdSurvey: main,
  setSettings: main,
  libSubs: read,
  libSubSet: main,
  libPacks: read,
  libCatalog: read,
  libSaveCatalog: lib,
  libPackBegin: lib,
  libPackFile: lib,
  libPackMembers: read,
  libPackDone: lib,
  libPackState: lib,
  libPackDrop: lib,
  libPackRemove: lib,
  libSearch: read,
  libRead: read,
  syncInventory: read,
  syncJoinable: read,
  syncImportStatus: read,
  syncExport: dump,
  syncMerge: heavy,
  mergeBackup: heavy,
};

const BY_NAME: Readonly<Record<string, OpSpec>> = OPS;

export const opSpec = (op: string): OpSpec | undefined => (Object.hasOwn(BY_NAME, op) ? BY_NAME[op] : undefined);

export const writes = (op: string): boolean => {
  const spec = opSpec(op);
  return !!spec && spec.kind !== "read" && !(spec.kind === "heavy" && spec.reads);
};

export function dumps(op: string): boolean {
  const spec = opSpec(op);
  return spec?.kind === "heavy" && !!spec.reads;
}

export type Topic = "data" | "chat";

const ALL: readonly Topic[] = ["data", "chat"];
const BOTH = new Set(["syncMerge", "mergeBackup"]);
const PULLS = new Set(["importLink", "importRoom", "importMeals"]);

const SEEN = /^(?:cvd\.nudge|stamp)\./;

const onlySeen = (args: unknown): boolean =>
  Object.keys((args as { values?: Record<string, unknown> } | null | undefined)?.values ?? {}).every((key) => SEEN.test(key));

export function topicsOf(
  op: string | undefined,
  { mine = false, value, args }: { mine?: boolean; value?: unknown; args?: unknown } = {},
): readonly Topic[] {
  if (op === undefined || BOTH.has(op)) return ALL;
  if (!writes(op) || op.startsWith("lib") || op === "aiSetKey") return [];
  if (op.startsWith("chat")) return mine ? [] : ["chat"];
  if (mine && op === "setSettings" && onlySeen(args)) return [];
  if (PULLS.has(op) && (value as { written?: unknown } | null | undefined)?.written === 0) return [];
  return ["data"];
}
