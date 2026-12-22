import {
  type ActionOutcome,
  ARCHIVE_TEXT_LIMIT,
  type CommandData,
  type CommandDefinition,
  defineCommands,
  recordCodeMap,
  refused,
  resolvePersonSlug,
  resolveRecordSlug,
  runCommand,
  type Schema,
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
  type ZutalkDesk,
  type ZutalkGrant,
} from "./model.ts";
import { isGrantDid } from "./units.ts";

export interface SaveToArchiveInput {
  readonly job?: string;
  readonly text?: string;
  readonly title?: string;
  readonly channel?: string;
  readonly private?: boolean;
}

export interface ZutalkCommandOps {
  readDesk(): Promise<ZutalkDesk>;
  issueGrant(to: string, cents: number, days: number): Promise<{ readonly id: string; readonly key: string; readonly until: number }>;
  revokeGrant(id: string): Promise<{ readonly removed: boolean }>;
  refreshRemote(): Promise<void>;
  saveToArchive?: (input: SaveToArchiveInput) => Promise<{
    readonly archiveId: string;
    readonly code: string;
    readonly channelId: string;
    readonly title: string;
    readonly private: boolean;
    readonly demosHref: string;
  }>;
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

function keyOfGrant(grant: ZutalkGrant): string {
  const prefix = `${grant.by}~`;
  return grant.id.startsWith(prefix) ? grant.id.slice(prefix.length) : grant.id;
}

function serializeGrant(grant: ZutalkGrant, codes: ReadonlyMap<string, string>, rateMicros: number) {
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

function serializeAccount(row: ZutalkAccountRow) {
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

async function runCoordinatorOp<T>(fn: () => Promise<T>, nextStep: string) {
  const res = await runCommand(fn, nextStep);
  if (res.ok) return res;
  const forbidden = res.error.messageKey.includes("Only coordinators") || res.error.messageKey.includes("Only the coordinator");
  return forbidden ? { ok: false as const, error: { ...res.error, code: "forbidden" as const } } : res;
}

function cmd<Args = Readonly<Record<never, never>>, Ret = unknown>(
  def: Omit<CommandDefinition<Args, Ret>, "run"> & { readonly run: (args: NoInfer<Args>) => Promise<ActionOutcome<Ret>> },
) {
  return def;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> | undefined } ? A : Readonly<Record<never, never>>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...args: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

const CURSOR_ARG = s.optional(s.doc(s.string(256), "Pagination cursor from a previous call"));

function paginateItems<T>(
  all: readonly T[],
  limit: number | undefined,
  cursor: string | undefined,
  keyOf: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") return { items: all };
  let start = 0;
  if (trimmed !== "") {
    const byKey = all.findIndex((item) => keyOf(item) === trimmed);
    if (byKey >= 0) {
      start = byKey + 1;
    } else {
      const m = /^(?:offset:)?(\d+)$/.exec(trimmed);
      start = m ? Math.min(all.length, Number.parseInt(m[1] ?? "0", 10)) : all.length;
    }
  }
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const items = cap !== undefined ? all.slice(start, start + cap) : all.slice(start);
  const end = start + items.length;
  if (end >= all.length || items.length === 0) return { items };
  const last = items.at(-1);
  const token = last !== undefined ? keyOf(last) : String(end);
  return { items, nextCursor: token !== "" ? token : String(end) };
}

export function zutalkCommands(ops: ZutalkCommandOps) {
  const defs = {
    status: cmd({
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
      nextStep: "Check local device storage and retry zutalk.status.",
      async run() {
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
      },
    }),
    grants: cmd({
      doc: "List coordinator-signed ZuTalk caption quota grants in the current city.",
      effect: "read",
      args: s.object({
        to: s.optional(s.doc(s.string(256), "Filter grants by recipient DID or u-code")),
        activeOnly: s.optional(s.doc(s.boolean(), "Only include active (unexpired) grants")),
        limit: s.optional(s.doc(s.int(), "Maximum number of grants to return")),
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        grants: s.array(grantSchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry zutalk.grants.",
      async run(args) {
        const desk = await ops.readDesk();
        const rateMicros = desk.liveQuota?.microsPerSecond ?? desk.overview?.microsPerSecond ?? DEFAULT_MICROS_PER_SECOND;
        const codes = recordCodeMap(desk.grants.map((g) => g.id));
        let list = desk.grants;
        if (args.activeOnly === true) list = list.filter((g) => g.active);
        if (args.to !== undefined && args.to.trim() !== "") {
          const did = resolvePersonSlug(args.to.trim(), desk.residents) ?? args.to.trim();
          list = list.filter((g) => g.to === did);
        }
        const mapped = list.map((g) => serializeGrant(g, codes, rateMicros));
        const page = paginateItems(mapped, args.limit, args.cursor, (g) => g.id);
        return {
          ok: true,
          data: {
            grants: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    accounts: cmd({
      doc: "List ZuTalk quota and usage summaries per resident and grant recipient.",
      effect: "read",
      args: s.object({
        filter: s.optional(s.doc(s.oneOf("all", "used", "granted", "live"), "Filter accounts by usage or grant status")),
        limit: s.optional(s.doc(s.int(), "Maximum number of account rows to return")),
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        accounts: s.array(accountSchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry zutalk.accounts.",
      async run(args) {
        const desk = await ops.readDesk();
        const rows = buildAccountRows({
          residents: desk.residents,
          coordinators: desk.coordinators ?? [],
          grants: desk.grants,
          overview: desk.overview,
        });
        const filtered = rows.filter((row) => matchesAccountFilter(row, args.filter ?? "all")).map(serializeAccount);
        const page = paginateItems(filtered, args.limit, args.cursor, (a) => a.did);
        return {
          ok: true,
          data: {
            accounts: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    grant: cmd({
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
      nextStep: "Verify coordinator permissions and retry zutalk.grant.",
      async run(args) {
        const desk = await ops.readDesk();
        const target = resolvePersonSlug(args.to.trim(), desk.residents) ?? args.to.trim();
        if (!isGrantDid(target)) {
          return refused("invalid", "Enter a valid DID.", "to", "Pass a valid did:zu:... or did:web:... recipient via --to.");
        }
        const rateMicros = desk.liveQuota?.microsPerSecond ?? desk.overview?.microsPerSecond ?? DEFAULT_MICROS_PER_SECOND;
        let cents: number;
        if (args.cents !== undefined) {
          cents = args.cents;
        } else if (args.hours !== undefined) {
          if (!Number.isSafeInteger(args.hours) || args.hours < MIN_GRANT_HOURS || args.hours > MAX_GRANT_HOURS) {
            return refused(
              "invalid",
              `Enter whole hours between ${MIN_GRANT_HOURS} and ${MAX_GRANT_HOURS}`,
              "hours",
              `Pass --hours between ${MIN_GRANT_HOURS} and ${MAX_GRANT_HOURS}, or --cents between ${MIN_GRANT_CENTS} and ${MAX_GRANT_CENTS}.`,
            );
          }
          cents = hoursToGrantCents(args.hours, rateMicros);
        } else {
          return refused(
            "invalid",
            `Enter whole hours between ${MIN_GRANT_HOURS} and ${MAX_GRANT_HOURS}`,
            "cents",
            `Pass --hours (${MIN_GRANT_HOURS}..${MAX_GRANT_HOURS}) or --cents (${MIN_GRANT_CENTS}..${MAX_GRANT_CENTS}).`,
          );
        }
        if (!Number.isSafeInteger(cents) || cents < MIN_GRANT_CENTS || cents > MAX_GRANT_CENTS) {
          return refused(
            "invalid",
            `Grant amount must be between ${MIN_GRANT_CENTS} and ${MAX_GRANT_CENTS} cents.`,
            "cents",
            `Pass --cents between ${MIN_GRANT_CENTS} and ${MAX_GRANT_CENTS} (or --hours between ${MIN_GRANT_HOURS} and ${MAX_GRANT_HOURS}).`,
          );
        }
        const days = args.days ?? 30;
        if (!Number.isSafeInteger(days) || days < MIN_GRANT_DAYS || days > MAX_GRANT_DAYS) {
          return refused(
            "invalid",
            `Validity must be between ${MIN_GRANT_DAYS} and ${MAX_GRANT_DAYS} days.`,
            "days",
            `Pass --days between ${MIN_GRANT_DAYS} and ${MAX_GRANT_DAYS}.`,
          );
        }
        return runCoordinatorOp(async () => {
          const issued = await ops.issueGrant(target, cents, days);
          const nextDesk = await ops.readDesk();
          const codes = recordCodeMap(nextDesk.grants.map((g) => g.id));
          return {
            id: issued.id,
            code: codes.get(issued.id) ?? shortCodeOfId(issued.id, codes),
            key: issued.key,
            to: target,
            cents,
            hours: estimateHours(cents, 1, rateMicros),
            days,
            until: issued.until,
          };
        }, "Verify coordinator permissions and retry zutalk.grant.");
      },
    }),
    revoke: cmd({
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
      nextStep: "Verify you are the coordinator who issued this grant and retry zutalk.revoke.",
      async run({ id }) {
        const desk = await ops.readDesk();
        const codes = recordCodeMap(desk.grants.map((g) => g.id));
        const target = resolveGrantTarget(id, desk.grants, codes);
        if (!target) {
          return refused("not_found", "Grant not found.", "id", "Run zutalk.grants to inspect grant codes and IDs.");
        }
        const code = codes.get(target.id) ?? shortCodeOfId(target.id, codes);
        const res = await runCoordinatorOp(
          () => ops.revokeGrant(target.id),
          "Verify you are the coordinator who issued this grant and retry zutalk.revoke.",
        );
        if (!res.ok) return res;
        if (!res.data.removed) {
          return refused("not_found", "Grant not found.", "id", "Run zutalk.grants to inspect grant codes and IDs.");
        }
        return { ok: true, data: { removed: true, id: target.id, code } };
      },
    }),
    refresh: cmd({
      doc: "Refresh live ZuTalk quota and coordinator overview from the city's svc.zutalk service.",
      effect: "write",
      args: s.object({}),
      ret: s.object({
        refreshed: s.boolean(),
        served: s.boolean(),
        hasLiveQuota: s.boolean(),
        hasOverview: s.boolean(),
      }),
      nextStep: "Check network connectivity to the city host and retry zutalk.refresh.",
      async run() {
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
      },
    }),
    saveToArchive: cmd({
      doc: "Save a completed ZuTalk transcription job or transcript text into Archive (private by default) and return a Demos Assistant link.",
      effect: "write",
      args: s.object({
        job: s.optional(s.doc(s.text(128), "Completed ZuTalk transcription job ID")),
        text: s.optional(s.doc(s.string(ARCHIVE_TEXT_LIMIT), "Transcript text when saving directly without a job ID")),
        title: s.optional(s.doc(s.string(120), "Optional Archive item title")),
        channel: s.optional(s.doc(s.string(256), "Optional Archive channel ID or short code")),
        private: s.optional(s.doc(s.boolean(), "Mark Archive item private to the author (default true)")),
      }),
      ret: s.object({
        archiveId: s.string(),
        code: s.string(),
        channelId: s.string(),
        title: s.string(),
        private: s.boolean(),
        demosHref: s.string(),
      }),
      errs: {
        invalid: "Provide a completed ZuTalk job ID or transcript text.",
        forbidden: "Sign in to save transcripts to Archive.",
        unavailable: "Archive or ZuTalk service is unavailable.",
      },
      nextStep: "Wait for transcription to finish or paste the transcript text, then retry zutalk.saveToArchive.",
      async run(input) {
        if (!ops.saveToArchive) {
          return refused("unavailable", "Archive save is unavailable in this environment.");
        }
        if (!input.job?.trim() && !input.text?.trim()) {
          return refused("invalid", "Provide a completed ZuTalk job ID or transcript text.", "job");
        }
        return runCommand(
          () => ops.saveToArchive!(input),
          "Verify you are signed in and Archive is enabled, then retry zutalk.saveToArchive.",
        );
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type ZutalkCommands = ReturnType<typeof zutalkCommands>;
export type GrantZutalkOutput = CommandData<ZutalkCommands["grant"]>;
export type RevokeZutalkOutput = CommandData<ZutalkCommands["revoke"]>;
export type RefreshZutalkOutput = CommandData<ZutalkCommands["refresh"]>;
export type SaveToArchiveOutput = CommandData<ZutalkCommands["saveToArchive"]>;
