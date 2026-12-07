import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  defineCommands,
  recordCodeMap,
  resolvePersonSlug,
  resolveRecordSlug,
  s,
  shortCodeOfId,
} from "@pol/app-kit";
import {
  type AccountFilter,
  buildAccountRows,
  DEFAULT_MICROS_PER_SECOND,
  effectiveLeftMicros,
  estimateHours,
  hoursToGrantCents,
  MAX_GRANT_CENTS,
  MAX_GRANT_DAYS,
  MAX_GRANT_HOURS,
  MIN_GRANT_CENTS,
  MIN_GRANT_DAYS,
  MIN_GRANT_HOURS,
  microsToHours,
  type ZutalkAccountRow,
  type ZutalkCity,
  type ZutalkDesk,
  type ZutalkGrant,
  type ZutalkLiveQuota,
  type ZutalkMine,
  type ZutalkOverview,
} from "./model.ts";
import { isGrantDid } from "./units.ts";

export interface ZutalkGrantItem {
  readonly id: string;
  readonly code: string;
  readonly cid?: string;
  readonly by: string;
  readonly to: string;
  readonly toResident: boolean;
  readonly at: number;
  readonly cents: number;
  readonly hours: number;
  readonly until: number;
  readonly active: boolean;
  readonly pending: boolean;
  readonly mineToRevoke: boolean;
}

export interface ZutalkStatusOutput {
  readonly city?: ZutalkCity;
  readonly me: string;
  readonly resident: boolean;
  readonly can: boolean;
  readonly served: boolean;
  readonly activeCents: number;
  readonly activeRecipients: number;
  readonly leftMicros: number;
  readonly estimatedHours: number;
  readonly mine: ZutalkMine;
  readonly liveQuota?: ZutalkLiveQuota;
  readonly overview?: ZutalkOverview;
}

export interface ZutalkGrantsOutput {
  readonly grants: readonly ZutalkGrantItem[];
}

export interface ZutalkAccountSummary {
  readonly did: string;
  readonly resident: boolean;
  readonly coordinator: boolean;
  readonly liveSeconds: number;
  readonly liveMicros: number;
  readonly asyncSeconds: number;
  readonly asyncMicros: number;
  readonly aiCalls: number;
  readonly openLanes: number;
  readonly lastUsedAt: number;
  readonly monthlyLimitMicros: number;
  readonly monthlyUsedMicros: number;
  readonly monthlyLeftMicros: number;
  readonly grantTotalMicros: number;
  readonly grantUsedMicros: number;
  readonly grantLeftMicros: number;
  readonly totalLeftMicros: number;
  readonly grantCount: number;
}

export interface ZutalkAccountsOutput {
  readonly accounts: readonly ZutalkAccountSummary[];
}

export interface GrantZutalkOutput {
  readonly id: string;
  readonly code: string;
  readonly key: string;
  readonly to: string;
  readonly cents: number;
  readonly hours: number;
  readonly days: number;
  readonly until: number;
}

export interface RevokeZutalkOutput {
  readonly removed: boolean;
  readonly id: string;
  readonly code: string;
}

export interface RefreshZutalkOutput {
  readonly refreshed: boolean;
  readonly served: boolean;
  readonly hasLiveQuota: boolean;
  readonly hasOverview: boolean;
}

export interface ZutalkCommandOps {
  readDesk(): Promise<ZutalkDesk>;
  issueGrant(to: string, cents: number, days: number): Promise<{ readonly id: string; readonly key: string; readonly until: number }>;
  revokeGrant(id: string): Promise<{ readonly removed: boolean }>;
  refreshRemote(): Promise<void>;
}

const citySchema = s.object({
  id: s.string(),
  name: s.string(),
});

const mineSchema = s.object({
  cents: s.int(),
  count: s.int(),
  until: s.int(),
});

const grantSchema = s.object({
  id: s.doc(s.string(), "Composite grant record ID (by~key)"),
  code: s.doc(s.string(), "Deterministic short code for CLI addressing"),
  cid: s.optional(s.string()),
  by: s.string(),
  to: s.string(),
  toResident: s.boolean(),
  at: s.int(),
  cents: s.int(),
  hours: s.int(),
  until: s.int(),
  active: s.boolean(),
  pending: s.boolean(),
  mineToRevoke: s.boolean(),
});

const accountSchema = s.object({
  did: s.string(),
  resident: s.boolean(),
  coordinator: s.boolean(),
  liveSeconds: s.int(),
  liveMicros: s.int(),
  asyncSeconds: s.int(),
  asyncMicros: s.int(),
  aiCalls: s.int(),
  openLanes: s.int(),
  lastUsedAt: s.int(),
  monthlyLimitMicros: s.int(),
  monthlyUsedMicros: s.int(),
  monthlyLeftMicros: s.int(),
  grantTotalMicros: s.int(),
  grantUsedMicros: s.int(),
  grantLeftMicros: s.int(),
  totalLeftMicros: s.int(),
  grantCount: s.int(),
});

interface ZutalkCommandArgs {
  readonly status: Readonly<Record<string, never>>;
  readonly grants: {
    readonly to?: string;
    readonly activeOnly?: boolean;
    readonly limit?: number;
  };
  readonly accounts: {
    readonly filter?: AccountFilter;
    readonly limit?: number;
  };
  readonly grant: {
    readonly to: string;
    readonly cents?: number;
    readonly hours?: number;
    readonly days?: number;
  };
  readonly revoke: {
    readonly id: string;
  };
  readonly refresh: Readonly<Record<string, never>>;
}

interface ZutalkCommandRet {
  readonly status: ZutalkStatusOutput;
  readonly grants: ZutalkGrantsOutput;
  readonly accounts: ZutalkAccountsOutput;
  readonly grant: GrantZutalkOutput;
  readonly revoke: RevokeZutalkOutput;
  readonly refresh: RefreshZutalkOutput;
}

function keyOfGrant(grant: ZutalkGrant): string {
  const prefix = `${grant.by}~`;
  return grant.id.startsWith(prefix) ? grant.id.slice(prefix.length) : grant.id;
}

function serializeGrant(grant: ZutalkGrant, codes: ReadonlyMap<string, string>, rateMicros: number): ZutalkGrantItem {
  return {
    id: grant.id,
    code: codes.get(grant.id) ?? shortCodeOfId(grant.id, codes),
    ...(grant.cid !== undefined ? { cid: grant.cid } : {}),
    by: grant.by,
    to: grant.to,
    toResident: grant.toResident === true,
    at: grant.at,
    cents: grant.cents,
    hours: estimateHours(grant.cents, 1, rateMicros),
    until: grant.until,
    active: grant.active,
    pending: grant.pending,
    mineToRevoke: grant.mineToRevoke,
  };
}

function serializeAccount(row: ZutalkAccountRow): ZutalkAccountSummary {
  return {
    did: row.did,
    resident: row.resident,
    coordinator: row.coordinator,
    liveSeconds: row.liveSeconds,
    liveMicros: row.liveMicros,
    asyncSeconds: row.asyncSeconds,
    asyncMicros: row.asyncMicros,
    aiCalls: row.aiCalls,
    openLanes: row.openLanes,
    lastUsedAt: row.lastUsedAt,
    monthlyLimitMicros: row.monthlyLimitMicros,
    monthlyUsedMicros: row.monthlyUsedMicros,
    monthlyLeftMicros: row.monthlyLeftMicros,
    grantTotalMicros: row.grantTotalMicros,
    grantUsedMicros: row.grantUsedMicros,
    grantLeftMicros: row.grantLeftMicros,
    totalLeftMicros: row.totalLeftMicros,
    grantCount: row.grants.length,
  };
}

function matchesAccountFilter(row: ZutalkAccountRow, filter: AccountFilter): boolean {
  if (filter === "all") return true;
  if (filter === "live") return row.openLanes > 0;
  if (filter === "granted") return row.grants.length > 0;
  return row.liveSeconds > 0 || row.asyncSeconds > 0 || row.aiCalls > 0 || row.openLanes > 0 || row.monthlyUsedMicros > 0;
}

function resolveGrantTarget(target: string, grants: readonly ZutalkGrant[], codes: ReadonlyMap<string, string>): ZutalkGrant | undefined {
  const trimmed = target.trim();
  if (trimmed === "") return undefined;
  const bySlug = resolveRecordSlug(trimmed, grants, (g) => g.id, undefined, codes);
  if (bySlug) return bySlug;
  return grants.find((g) => keyOfGrant(g) === trimmed || g.cid === trimmed);
}

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly field?: string },
): ActionOutcome<never> {
  const base = actionErrorOf(err);
  const inferred: ActionErrorCode | undefined =
    overrides?.code ??
    (base.messageKey.includes("Only coordinators") || base.messageKey.includes("Only the coordinator") ? "forbidden" : undefined);
  return {
    ok: false,
    error: {
      ...base,
      ...(inferred !== undefined ? { code: inferred } : {}),
      ...(overrides?.field !== undefined ? { field: overrides.field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

export function zutalkCommands(ops: ZutalkCommandOps) {
  return defineCommands<ZutalkCommandArgs, ZutalkCommandRet>({
    status: {
      doc: "Show the current user's ZuTalk caption quota summary and local city grant totals.",
      effect: "read",
      args: s.object({}),
      ret: s.object({
        city: s.optional(citySchema),
        me: s.string(),
        resident: s.boolean(),
        can: s.boolean(),
        served: s.boolean(),
        activeCents: s.int(),
        activeRecipients: s.int(),
        leftMicros: s.int(),
        estimatedHours: s.number(),
        mine: mineSchema,
        liveQuota: s.optional(s.object({})),
        overview: s.optional(s.object({})),
      }),
      async run(): Promise<ActionOutcome<ZutalkStatusOutput>> {
        try {
          const desk = await ops.readDesk();
          const rateMicros = desk.liveQuota?.microsPerSecond ?? desk.overview?.microsPerSecond ?? DEFAULT_MICROS_PER_SECOND;
          const leftMicros = effectiveLeftMicros(desk);
          const estimatedHours = Number(microsToHours(leftMicros, 1, rateMicros).toFixed(2));
          return {
            ok: true,
            data: {
              ...(desk.city ? { city: desk.city } : {}),
              me: desk.me,
              resident: desk.resident,
              can: desk.can,
              served: desk.served === true,
              activeCents: desk.activeCents,
              activeRecipients: desk.activeRecipients,
              leftMicros,
              estimatedHours,
              mine: desk.mine,
              ...(desk.liveQuota ? { liveQuota: desk.liveQuota } : {}),
              ...(desk.overview ? { overview: desk.overview } : {}),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry zutalk.status.");
        }
      },
    },
    grants: {
      doc: "List coordinator-signed ZuTalk caption quota grants in the current city.",
      effect: "read",
      args: s.object({
        to: s.optional(s.doc(s.string(256), "Filter grants by recipient DID or u-code")),
        activeOnly: s.optional(s.doc(s.boolean(), "Only include active (unexpired) grants")),
        limit: s.optional(s.doc(s.int(), "Maximum number of grants to return")),
      }),
      ret: s.object({
        grants: s.array(grantSchema),
      }),
      async run(args): Promise<ActionOutcome<ZutalkGrantsOutput>> {
        try {
          const desk = await ops.readDesk();
          const rateMicros = desk.liveQuota?.microsPerSecond ?? desk.overview?.microsPerSecond ?? DEFAULT_MICROS_PER_SECOND;
          const codes = recordCodeMap(desk.grants.map((g) => g.id));
          let list = desk.grants;
          if (args.activeOnly === true) {
            list = list.filter((g) => g.active);
          }
          if (args.to !== undefined && args.to.trim() !== "") {
            const did = resolvePersonSlug(args.to.trim(), desk.residents) ?? args.to.trim();
            list = list.filter((g) => g.to === did);
          }
          if (args.limit !== undefined) {
            list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          return {
            ok: true,
            data: {
              grants: list.map((g) => serializeGrant(g, codes, rateMicros)),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry zutalk.grants.");
        }
      },
    },
    accounts: {
      doc: "List ZuTalk quota and usage summaries per resident and grant recipient.",
      effect: "read",
      args: s.object({
        filter: s.optional(s.doc(s.oneOf("all", "used", "granted", "live"), "Filter accounts by usage or grant status")),
        limit: s.optional(s.doc(s.int(), "Maximum number of account rows to return")),
      }),
      ret: s.object({
        accounts: s.array(accountSchema),
      }),
      async run(args): Promise<ActionOutcome<ZutalkAccountsOutput>> {
        try {
          const desk = await ops.readDesk();
          const rows = buildAccountRows({
            residents: desk.residents,
            coordinators: desk.coordinators ?? [],
            grants: desk.grants,
            overview: desk.overview,
          });
          const filter = args.filter ?? "all";
          let filtered = rows.filter((row) => matchesAccountFilter(row, filter));
          if (args.limit !== undefined) {
            filtered = filtered.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          return {
            ok: true,
            data: {
              accounts: filtered.map(serializeAccount),
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry zutalk.accounts.");
        }
      },
    },
    grant: {
      doc: "Allocate extra ZuTalk caption quota to a resident or external DID (coordinators only).",
      effect: "write",
      args: s.object({
        to: s.doc(s.text(256), "Recipient DID or u-code"),
        cents: s.optional(s.doc(s.int(), `Grant amount in cents (${MIN_GRANT_CENTS}..${MAX_GRANT_CENTS}; alternative to hours)`)),
        hours: s.optional(
          s.doc(s.int(), `Grant amount in whole 1-lane hours (${MIN_GRANT_HOURS}..${MAX_GRANT_HOURS}; alternative to cents)`),
        ),
        days: s.optional(s.doc(s.int(), `Validity duration in days (${MIN_GRANT_DAYS}..${MAX_GRANT_DAYS}, default 30)`)),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        key: s.string(),
        to: s.string(),
        cents: s.int(),
        hours: s.int(),
        days: s.int(),
        until: s.int(),
      }),
      errs: {
        invalid: "Recipient DID, amount, or duration is out of range.",
        forbidden: "Only coordinators can allocate caption quota",
      },
      async run(args): Promise<ActionOutcome<GrantZutalkOutput>> {
        try {
          const desk = await ops.readDesk();
          const target = resolvePersonSlug(args.to.trim(), desk.residents) ?? args.to.trim();
          if (!isGrantDid(target)) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "to",
                retryable: false,
                messageKey: "Enter a valid DID.",
                nextStep: "Pass a valid did:zu:... or did:web:... recipient via --to.",
              },
            };
          }
          const rateMicros = desk.liveQuota?.microsPerSecond ?? desk.overview?.microsPerSecond ?? DEFAULT_MICROS_PER_SECOND;
          let cents: number;
          if (args.cents !== undefined) {
            cents = args.cents;
          } else if (args.hours !== undefined) {
            if (!Number.isSafeInteger(args.hours) || args.hours < MIN_GRANT_HOURS || args.hours > MAX_GRANT_HOURS) {
              return {
                ok: false,
                error: {
                  code: "invalid",
                  field: "hours",
                  retryable: false,
                  messageKey: `Enter whole hours between ${MIN_GRANT_HOURS} and ${MAX_GRANT_HOURS}`,
                  nextStep: `Pass --hours between ${MIN_GRANT_HOURS} and ${MAX_GRANT_HOURS}, or --cents between ${MIN_GRANT_CENTS} and ${MAX_GRANT_CENTS}.`,
                },
              };
            }
            cents = hoursToGrantCents(args.hours, rateMicros);
          } else {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "cents",
                retryable: false,
                messageKey: `Enter whole hours between ${MIN_GRANT_HOURS} and ${MAX_GRANT_HOURS}`,
                nextStep: `Pass --hours (${MIN_GRANT_HOURS}..${MAX_GRANT_HOURS}) or --cents (${MIN_GRANT_CENTS}..${MAX_GRANT_CENTS}).`,
              },
            };
          }
          if (!Number.isSafeInteger(cents) || cents < MIN_GRANT_CENTS || cents > MAX_GRANT_CENTS) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "cents",
                retryable: false,
                messageKey: `Grant amount must be between ${MIN_GRANT_CENTS} and ${MAX_GRANT_CENTS} cents.`,
                nextStep: `Pass --cents between ${MIN_GRANT_CENTS} and ${MAX_GRANT_CENTS} (or --hours between ${MIN_GRANT_HOURS} and ${MAX_GRANT_HOURS}).`,
              },
            };
          }
          const days = args.days ?? 30;
          if (!Number.isSafeInteger(days) || days < MIN_GRANT_DAYS || days > MAX_GRANT_DAYS) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "days",
                retryable: false,
                messageKey: `Validity must be between ${MIN_GRANT_DAYS} and ${MAX_GRANT_DAYS} days.`,
                nextStep: `Pass --days between ${MIN_GRANT_DAYS} and ${MAX_GRANT_DAYS}.`,
              },
            };
          }
          const issued = await ops.issueGrant(target, cents, days);
          const nextDesk = await ops.readDesk();
          const codes = recordCodeMap(nextDesk.grants.map((g) => g.id));
          const code = codes.get(issued.id) ?? shortCodeOfId(issued.id, codes);
          return {
            ok: true,
            data: {
              id: issued.id,
              code,
              key: issued.key,
              to: target,
              cents,
              hours: estimateHours(cents, 1, rateMicros),
              days,
              until: issued.until,
            },
          };
        } catch (err) {
          return fail(err, "Verify coordinator permissions and retry zutalk.grant.");
        }
      },
    },
    revoke: {
      doc: "Withdraw a ZuTalk caption quota grant by short code, key, or full record ID (issuing coordinator only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Grant short code, record key, CID, or full by~key ID"),
      }),
      ret: s.object({
        removed: s.boolean(),
        id: s.string(),
        code: s.string(),
      }),
      errs: {
        not_found: "Grant not found.",
        forbidden: "Only the coordinator who issued this grant can withdraw it",
      },
      async run({ id }): Promise<ActionOutcome<RevokeZutalkOutput>> {
        try {
          const desk = await ops.readDesk();
          const codes = recordCodeMap(desk.grants.map((g) => g.id));
          const target = resolveGrantTarget(id, desk.grants, codes);
          if (!target) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Grant not found.",
                nextStep: "Run zutalk.grants to inspect grant codes and IDs.",
              },
            };
          }
          const code = codes.get(target.id) ?? shortCodeOfId(target.id, codes);
          const { removed } = await ops.revokeGrant(target.id);
          if (!removed) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Grant not found.",
                nextStep: "Run zutalk.grants to inspect grant codes and IDs.",
              },
            };
          }
          return {
            ok: true,
            data: { removed: true, id: target.id, code },
          };
        } catch (err) {
          return fail(err, "Verify you are the coordinator who issued this grant and retry zutalk.revoke.");
        }
      },
    },
    refresh: {
      doc: "Refresh live ZuTalk quota and coordinator overview from the city's svc.zutalk service.",
      effect: "write",
      args: s.object({}),
      ret: s.object({
        refreshed: s.boolean(),
        served: s.boolean(),
        hasLiveQuota: s.boolean(),
        hasOverview: s.boolean(),
      }),
      async run(): Promise<ActionOutcome<RefreshZutalkOutput>> {
        try {
          await ops.refreshRemote();
          const desk = await ops.readDesk();
          return {
            ok: true,
            data: {
              refreshed: true,
              served: desk.served === true,
              hasLiveQuota: desk.liveQuota !== null,
              hasOverview: desk.overview !== null,
            },
          };
        } catch (err) {
          return fail(err, "Check network connectivity to the city host and retry zutalk.refresh.");
        }
      },
    },
  });
}

export type ZutalkCommands = ReturnType<typeof zutalkCommands>;
