import { DeckArticles, DeckMaterials, FileMaterials, Materials } from "./archive.ts";

export const RECORD_ACCESS = {
  PUBLIC: "public",
  PRIVATE: "private",
  COORDINATORS: "coordinators",
  RESTRICTED: "restricted",
} as const;

export type RecordAccessLevel = (typeof RECORD_ACCESS)[keyof typeof RECORD_ACCESS];

export const PRIVATE_RECORD_EXACT = ["me"] as const;
export const PRIVATE_RECORD_PREFIXES = ["me/"] as const;
export const RESTRICTED_RECORD_PREFIXES = ["dm/", "mail/", "circle/"] as const;

export const ARCHIVE_PRIVATE_RECORD_TYPES = [Materials.type, FileMaterials.type, DeckMaterials.type, DeckArticles.type] as const;

export const NON_PUBLIC_REACH_RECORD_TYPES = [
  "arc/pref",
  "clock/log",
  "demos/bots",
  "demos/connectors",
  "demos/deleted-tasks",
  "demos/local-receipts",
  "demos/memories",
  "demos/routines",
  "demos/tasks",
  "desk/account",
  "desk/note",
  "desk/recent",
  "echo/cache",
  "echo/note",
  "echo/pref",
  "embassy/invite",
  "ev/ticket",
  "events/draft",
  "events/marks",
  "events/pref",
  "garden/draft",
  "garden/local",
  "garden/studio",
  "health/scratch",
  "health/secret",
  "live/pass",
  "local/history",
  "pod-r2/config",
  "pod/draft",
  "pod/kit",
  "post/account",
  "post/draft",
  "post/slot",
  "spaces/venue",
  "who/seat",
] as const;

const ARCHIVE_PRIVATE_TYPE_SET: ReadonlySet<string> = new Set(ARCHIVE_PRIVATE_RECORD_TYPES);

export interface RecordAccessInput {
  readonly by?: string;
  readonly type?: string;
  readonly key?: string;
  readonly city?: string;
  readonly body?: Record<string, unknown>;
  readonly inSharedChannel?: boolean;
}

export interface ClassifiedRecordAccess {
  readonly level: RecordAccessLevel;
  readonly readers: ReadonlySet<string> | "public";
  readonly coordinatorAccess: boolean;
  readonly label: string;
}

export type RecordAccessPolicy = (input: RecordAccessInput) => ClassifiedRecordAccess | undefined;

function cleanDid(value: unknown): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim();
  return trimmed !== "" ? trimmed : undefined;
}

function extractDidStrings(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  const out: string[] = [];
  for (const item of value) {
    if (typeof item === "string") {
      const trimmed = item.trim();
      if (trimmed.startsWith("did:")) out.push(trimmed);
    }
  }
  return out;
}

function extractSingleDid(value: unknown): string[] {
  if (typeof value !== "string") return [];
  const trimmed = value.trim();
  return trimmed.startsWith("did:") ? [trimmed] : [];
}

function authorOnly(by: string | undefined, type: string | undefined): ClassifiedRecordAccess {
  return {
    level: RECORD_ACCESS.PRIVATE,
    readers: new Set(by ? [by] : []),
    coordinatorAccess: false,
    label: `${type ?? "record"} (${by ?? "private"})`,
  };
}

function archiveRecordAccessPolicy(input: RecordAccessInput): ClassifiedRecordAccess | undefined {
  const by = cleanDid(input.by);
  const type = cleanDid(input.type);
  const body = input.body;
  if (body?.private !== true && body?.visibility !== "private") return undefined;

  const hasEventRef = typeof body.event === "string" && body.event.trim() !== "";
  const city = cleanDid(input.city);
  const cityAuthored = city !== undefined && by === city;
  if (input.inSharedChannel === true || hasEventRef || cityAuthored) {
    return {
      level: RECORD_ACCESS.COORDINATORS,
      readers: new Set(by ? [by] : []),
      coordinatorAccess: true,
      label: `${type ?? "arc"} (${by ?? "coordinators"})`,
    };
  }
  return authorOnly(by, type);
}

function privateReachPolicy(input: RecordAccessInput): ClassifiedRecordAccess {
  return authorOnly(cleanDid(input.by), cleanDid(input.type));
}

const policyEntries: Array<readonly [string, RecordAccessPolicy]> = [
  ...ARCHIVE_PRIVATE_RECORD_TYPES.map((type): readonly [string, RecordAccessPolicy] => [type, archiveRecordAccessPolicy]),
  ...NON_PUBLIC_REACH_RECORD_TYPES.map((type): readonly [string, RecordAccessPolicy] => [type, privateReachPolicy]),
];

export const RECORD_ACCESS_POLICIES: ReadonlyMap<string, RecordAccessPolicy> = new Map(policyEntries);

export function isArchivePrivateCapableType(type: string | undefined): boolean {
  return type !== undefined && ARCHIVE_PRIVATE_TYPE_SET.has(type);
}

export function resolveRecordAccess(input: RecordAccessInput): ClassifiedRecordAccess {
  const by = cleanDid(input.by);
  const type = cleanDid(input.type);
  const body = input.body;

  if (
    type !== undefined &&
    (PRIVATE_RECORD_EXACT.some((exact) => type === exact) || PRIVATE_RECORD_PREFIXES.some((prefix) => type.startsWith(prefix)))
  ) {
    return authorOnly(by, type);
  }

  if (type !== undefined) {
    const policy = RECORD_ACCESS_POLICIES.get(type);
    const resolved = policy?.(input);
    if (resolved) return resolved;
  }

  if (body?.visibility === "private" || body?.private === true) {
    return authorOnly(by, type);
  }

  const explicitReaders = [
    ...extractDidStrings(body?.readers),
    ...extractDidStrings(body?.recipients),
    ...extractSingleDid(body?.recipient),
  ];
  const memberDids = extractDidStrings(body?.members);
  const isRestrictedVisibility = body?.visibility === "restricted" || body?.visibility === "circle";
  const isRestrictedType = type !== undefined && RESTRICTED_RECORD_PREFIXES.some((prefix) => type.startsWith(prefix));

  if (isRestrictedVisibility || isRestrictedType) {
    const toDid = extractSingleDid(body?.to);
    const all = new Set<string>([...(by ? [by] : []), ...explicitReaders, ...memberDids, ...toDid]);
    return {
      level: RECORD_ACCESS.RESTRICTED,
      readers: all,
      coordinatorAccess: false,
      label: `${type ?? "record"} (${by ?? "restricted"})`,
    };
  }

  if (explicitReaders.length > 0) {
    const all = new Set<string>([...(by ? [by] : []), ...explicitReaders]);
    return {
      level: RECORD_ACCESS.RESTRICTED,
      readers: all,
      coordinatorAccess: false,
      label: `${type ?? "record"} (${by ?? "restricted"})`,
    };
  }

  return {
    level: RECORD_ACCESS.PUBLIC,
    readers: "public",
    coordinatorAccess: false,
    label: `${type ?? "record"} (${by ?? "public"})`,
  };
}

export function canReadRecordAccess(
  scope: Pick<ClassifiedRecordAccess, "readers" | "coordinatorAccess">,
  reader: string | undefined,
  isCoordinator?: (did: string) => boolean,
): boolean {
  if (scope.readers === "public") return true;
  if (!reader) return false;
  if (scope.readers.has(reader)) return true;
  return scope.coordinatorAccess && isCoordinator?.(reader) === true;
}
