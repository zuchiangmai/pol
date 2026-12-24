import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CommandConfirm,
  type CommandEffect,
  type CommandEnv,
  classifyServiceFailure,
  defineCommands,
  type NextStepResolver,
  recordCodeMap,
  resolvePersonSlug,
  resolveRecordSlug,
  type Schema,
  s,
  shortCodeOfId,
  withInteraction,
} from "@pol/app-kit";
import { CARD_LIMITS } from "@pol/contract/city";
import type { MapFieldDescription } from "@pol/contract/outcome";
import { aiResult } from "@pol/contract/svc/quota";
import {
  SOCIAL_GRANT_ROLES,
  SOCIAL_PLATFORMS,
  type SocialEntityAccount,
  type SocialGrantRole,
  type SocialPlatform,
} from "@pol/contract/svc/social";
import { AI_ACCESS_STANDINGS, AI_QUERYABLE_PLUGINS, AI_SUB_CAPABILITIES } from "@pol/svc-kit/catalog";
import type { Embassy, EmbassyCity, EmbassyInvite, EmbassyRecord, EmbassyRoutesUpdate, EmbassySocialAuthOut } from "./model.ts";
import { ancestors, branchSize, lineage, peopleOf, toCsv } from "./people.ts";
import { isSteward, linkLive, motionsOf } from "./polis.ts";
import type { AiBudgetActions, EmbassyQuota, QuotaGrant, QuotaGrantIn, QuotaPerson } from "./quota.ts";

interface EmbassyStateRead {
  readonly embassy: Embassy;
  readonly quota: EmbassyQuota;
  readonly now: number;
}

interface EmbassyCommandOps extends AiBudgetActions {
  readState(): Promise<EmbassyStateRead>;
  invite(): Promise<{ readonly key: string; readonly code: string }>;
  codeOf(inv: EmbassyInvite): Promise<string | undefined>;
  revokeInvite(inv: EmbassyInvite): Promise<void>;
  admit(who: string): Promise<void>;
  appoint(who: string, kind: "curator" | "inviter", on: boolean): Promise<void>;
  vote(who: string, on: boolean, why?: string): Promise<void>;
  remove(who: string): Promise<void>;
  resign(kind: "coordinator" | "curator" | "inviter"): Promise<void>;
  setSite(fields: {
    readonly name?: string;
    readonly tagline?: string;
    readonly about?: string;
    readonly logo?: string;
    readonly admit?: "open" | "manual";
    readonly open?: boolean;
    readonly closed?: boolean;
  }): Promise<void>;
  setService(id: string, on: boolean): Promise<void>;
  setKey(kind: string, value: string): Promise<void>;
  probeKey(kind: string): Promise<void>;
  setAppKeys(platform: string, values: Readonly<Record<string, string>>): Promise<void>;
  setProviderCredentials(provider: string, values: Readonly<Record<string, string>>): Promise<void>;
  probeProvider(provider: string): Promise<void>;
  setRoutes(input: EmbassyRoutesUpdate): Promise<void>;
  saveCustomProvider(input: {
    readonly id: string;
    readonly label: string;
    readonly baseUrl: string;
    readonly models: readonly string[];
    readonly key?: string;
  }): Promise<void>;
  removeCustomProvider(id: string): Promise<void>;
  readQuota(): Promise<void>;
  readQuotaPerson(did: string): Promise<QuotaPerson | undefined>;
  setQuotaLimit(meter: string, perPerson?: number, perCity?: number): Promise<void>;
  resetQuota(did: string): Promise<void>;
  grantQuota(input: QuotaGrantIn): Promise<void>;
  revokeQuota(grant: QuotaGrant): Promise<void>;
  revokeGarden(did: string, reason?: string): Promise<void>;
  refreshSocialAccounts(): Promise<void>;
  startSocialAuth(platform: SocialPlatform, returnTo: string): Promise<EmbassySocialAuthOut>;
  createSocialConnectLink(platform: SocialPlatform, origin: string): Promise<{ readonly url: string; readonly state: string }>;
  connectSocialAccount(
    platform: SocialPlatform,
    input: { readonly handle?: string; readonly secret: string; readonly pds?: string; readonly fid?: string; readonly apiKey?: string },
  ): Promise<void>;
  disconnectSocialAccount(platform: SocialPlatform, account: string): Promise<void>;
  setSocialGrant(input: {
    readonly platform: SocialPlatform;
    readonly account: string;
    readonly handle?: string;
    readonly name?: string;
    readonly members: readonly string[];
    readonly roles: readonly SocialGrantRole[];
  }): Promise<void>;
  saveSocialEntity(input: {
    readonly key?: string;
    readonly name: string;
    readonly accounts: readonly SocialEntityAccount[];
  }): Promise<string>;
  removeSocialEntity(key: string): Promise<void>;
}

const aiBudgetEdit = {
  key: s.doc(s.text(2048), "Account DID, role, default, or total"),
  month: s.doc(s.int(), "Current UTC month from aiBudgets"),
  revision: s.doc(s.int(), "Policy revision from aiBudgets"),
  currency: s.doc(s.text(3), "Budget currency code. Use USD."),
  amount: s.optional(s.doc(s.int(), "Microdollars, zero pauses spending")),
  clear: s.doc(s.boolean(), "Remove the setting and omit amount"),
  next: s.doc(s.boolean(), "Start at the next UTC month"),
  reason: s.optional(s.doc(s.string(256), "Reason for the budget change, up to 256 characters")),
};

const modelTargetSchema = s.object({
  provider: s.doc(s.text(80), "Provider identifier"),
  model: s.doc(s.text(160), "Model identifier"),
  zdr: s.optional(s.doc(s.boolean(), "Require zero data retention routing")),
});

const profilePolicySchema = s.object({
  who: s.optional(s.oneOf(...AI_ACCESS_STANDINGS)),
  think: s.optional(s.boolean()),
  capabilities: s.optional(s.array(s.oneOf(...AI_SUB_CAPABILITIES), 8)),
  plugins: s.optional(s.array(s.oneOf(...AI_QUERYABLE_PLUGINS), 24)),
});

const profilesMapSchema = s.object({
  writing: s.optional(profilePolicySchema),
  assistant: s.optional(profilePolicySchema),
  curation: s.optional(profilePolicySchema),
  operations: s.optional(profilePolicySchema),
});

const socialPlatformSchema = s.oneOf(...SOCIAL_PLATFORMS);
const socialRoleSchema = s.oneOf(...SOCIAL_GRANT_ROLES);

const switchSchema = s.object({
  id: s.string(),
  on: s.boolean(),
  by: s.optional(s.string()),
  at: s.optional(s.int()),
});

const personItemSchema = s.object({
  did: s.string(),
  handle: s.optional(s.string()),
  role: s.oneOf("coordinator", "resident"),
  curator: s.boolean(),
  inviter: s.boolean(),
  at: s.int(),
  days: s.int(),
  brought: s.int(),
  via: s.object({
    kind: s.oneOf("found", "link", "join"),
    by: s.string(),
  }),
});

const visitorItemSchema = s.object({
  did: s.string(),
  handle: s.optional(s.string()),
  garden: s.boolean(),
  services: s.array(s.string()),
  at: s.int(),
});

const CONFIRMED_WRITE_OFFLINE = "Can’t connect to the city. This step needs an internet connection.";

function mapClassifiedFailureCode(kind: ReturnType<typeof classifyServiceFailure>["kind"]): ActionErrorCode {
  switch (kind) {
    case "preflight_offline":
      return "offline";
    case "auth_expired":
    case "forbidden":
      return "forbidden";
    case "not_found_object":
      return "not_found";
    case "conflict":
      return "conflict";
    case "invalid":
      return "invalid";
    case "not_found_service":
    case "rate_limited":
    case "transport_uncertain":
    case "unavailable":
    case "cancelled":
      return "unavailable";
  }
}

function classifyEmbassyError(
  err: unknown,
  base: ReturnType<typeof actionErrorOf>,
  rawMessage: string | undefined,
): { readonly code: ActionErrorCode; readonly retryable: boolean; readonly messageKey: string } {
  const failure = classifyServiceFailure(err);
  if (failure.word === "unready") {
    return { code: "unavailable", retryable: false, messageKey: rawMessage ?? base.messageKey };
  }
  if (failure.kind === "not_found_service") {
    return { code: "unavailable", retryable: false, messageKey: rawMessage ?? failure.message };
  }
  if (failure.word !== undefined) {
    return { code: base.code, retryable: base.retryable, messageKey: base.messageKey };
  }
  if (typeof err === "object" && err !== null && "words" in err) {
    return { code: base.code, retryable: base.retryable, messageKey: base.messageKey };
  }
  if (failure.status !== undefined) {
    const code = mapClassifiedFailureCode(failure.kind);
    return { code, retryable: failure.retryable, messageKey: rawMessage ?? failure.message };
  }
  if (rawMessage !== undefined && base.code === "unavailable") {
    if (rawMessage === CONFIRMED_WRITE_OFFLINE) {
      return { code: "offline", retryable: true, messageKey: rawMessage };
    }
    if (
      /doesn’t offer this service|does not (?:run|provide) the unified configuration service|doesn’t count quotas|No city selected\./i.test(
        rawMessage,
      )
    ) {
      return { code: "unavailable", retryable: false, messageKey: rawMessage };
    }
    if (/^Only\b|Sign in first/i.test(rawMessage)) {
      return { code: "forbidden", retryable: false, messageKey: rawMessage };
    }
    if (/no longer exists|no longer counted/i.test(rawMessage)) {
      return { code: "not_found", retryable: false, messageKey: rawMessage };
    }
    if (/records changed|already belongs to another entity|Set this platform’s application credentials/i.test(rawMessage)) {
      return { code: "conflict", retryable: false, messageKey: rawMessage };
    }
    if (
      /doesn’t meet the requirements|not someone's identity|Residents cannot be revoked|Enter (?:the|an) |is too long|binds one account|isn’t a DID|Choose a date|invalid|malformed/i.test(
        rawMessage,
      )
    ) {
      return { code: "invalid", retryable: false, messageKey: rawMessage };
    }
    return { code: base.code, retryable: base.retryable, messageKey: rawMessage };
  }
  return {
    code: base.code,
    retryable: base.retryable,
    messageKey: base.messageKey === "Something went wrong here." && rawMessage ? rawMessage : base.messageKey,
  };
}

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly field?: string; readonly messageKey?: string; readonly retryable?: boolean },
): ErrOutcome {
  const base = actionErrorOf(err);
  const rawMessage = err instanceof Error && err.message.trim() !== "" ? err.message : undefined;
  const classified = classifyEmbassyError(err, base, rawMessage);
  const code = overrides?.code ?? classified.code;
  const retryable =
    code === "invalid" || code === "forbidden" || code === "not_found" ? false : (overrides?.retryable ?? classified.retryable);
  const messageKey = overrides?.messageKey ?? classified.messageKey;
  return {
    ok: false,
    error: {
      ...base,
      code,
      retryable,
      messageKey,
      ...(overrides?.field !== undefined ? { field: overrides.field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

function errOutcome(code: ActionErrorCode, messageKey: string, nextStep: string, field?: string): ErrOutcome {
  return {
    ok: false,
    error: {
      code,
      ...(field !== undefined ? { field } : {}),
      retryable: false,
      messageKey,
      nextStep,
    },
  };
}

const isCoordinator = (embassy: Embassy): boolean => Boolean(embassy.city && embassy.me !== "" && embassy.city.coords.has(embassy.me));

function knownCandidates(embassy: Embassy): string[] {
  const set = new Set<string>();
  const c = embassy.city;
  if (c) {
    for (const id of c.members) set.add(id);
    for (const j of c.pending) set.add(j.by);
    for (const m of c.motions) set.add(m.who);
    for (const i of c.invites) {
      set.add(i.by);
      for (const u of i.used) set.add(u);
    }
  }
  for (const v of embassy.visitors ?? []) set.add(v.id);
  for (const did of Object.keys(embassy.handles ?? {})) set.add(did);
  return [...set];
}

function didOfHandleMap(handles: Readonly<Record<string, string>> | undefined): (handle: string) => string | undefined {
  if (!handles) return () => undefined;
  const byHandle = new Map<string, string>();
  for (const [did, h] of Object.entries(handles)) {
    const clean = h.trim().replace(/^@+/, "").toLowerCase();
    if (clean !== "") byHandle.set(clean, did);
  }
  return (handle: string) => byHandle.get(handle.trim().replace(/^@+/, "").toLowerCase());
}

function resolveWho(embassy: Embassy, input: string): string | undefined {
  const trimmed = input.trim();
  if (trimmed === "") return undefined;
  const handles = embassy.handles;
  const didOfHandle = didOfHandleMap(handles);
  const candidates = knownCandidates(embassy);
  const slugged = resolvePersonSlug(trimmed, candidates, {
    handleOf: (did) => handles?.[did],
    didOfHandle,
  });
  if (slugged) return slugged;
  if (!trimmed.startsWith("did:")) {
    const bare = didOfHandle(trimmed);
    if (bare) return bare;
  }
  return undefined;
}

function resolveInvite(city: EmbassyCity | null, target: string): EmbassyInvite | undefined {
  if (!city) return undefined;
  const trimmed = target.trim();
  if (trimmed === "") return undefined;
  const codes = recordCodeMap(city.invites.map((i) => i.id));
  const bySlug = resolveRecordSlug(trimmed, city.invites, (i) => i.id, undefined, codes);
  if (bySlug) return bySlug;
  return city.invites.find((i) => i.key === trimmed);
}

function resolvePendingJoin(embassy: Embassy, target: string): EmbassyRecord | undefined {
  const city = embassy.city;
  if (!city) return undefined;
  const trimmed = target.trim();
  if (trimmed === "") return undefined;
  const codes = recordCodeMap(city.pending.map((j) => j.id));
  const bySlug = resolveRecordSlug(trimmed, city.pending, (j) => j.id, undefined, codes);
  if (bySlug) return bySlug;
  const did = resolveWho(embassy, trimmed);
  if (did) return city.pending.find((j) => j.by === did);
  return undefined;
}

function serializeQuota(quota: EmbassyQuota, handles: Readonly<Record<string, string>> | undefined) {
  return {
    offered: quota.offered,
    answered: quota.answered,
    now: quota.now,
    grants: quota.grants,
    monthMicros: quota.monthMicros,
    meters: quota.meters.map((m) => ({
      key: m.key,
      service: m.service,
      id: m.id,
      label: m.label,
      unit: m.unit,
      window: m.window,
      perPerson: m.perPerson,
      ...(m.perCity !== undefined ? { perCity: m.perCity } : {}),
      cityUsed: m.cityUsed,
      full: m.full,
    })),
    people: quota.people.map((p) => {
      const handle = handles?.[p.did];
      return {
        did: p.did,
        ...(handle ? { handle } : {}),
        resident: p.resident,
        full: p.full,
        grants: p.grants,
        monthMicros: p.monthMicros,
      };
    }),
  };
}

function parseCursorOffset(cursor: string | undefined, totalLen: number): number {
  const trimmed = cursor?.trim() ?? "";
  if (trimmed === "") return 0;
  const match = /^(?:offset:)?(\d+)$/.exec(trimmed);
  return match ? Math.min(totalLen, Number.parseInt(match[1] ?? "0", 10)) : totalLen;
}

function paginateItems<T>(
  all: readonly T[],
  limit: number | undefined,
  cursor: string | undefined,
  keyOf?: (item: T) => string,
): { readonly items: readonly T[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  let start = 0;
  if (trimmed !== "") {
    const matched = keyOf ? all.findIndex((item) => keyOf(item) === trimmed) : -1;
    start = matched >= 0 ? matched + 1 : parseCursorOffset(trimmed, all.length);
  }
  if (limit === undefined && trimmed === "") {
    return { items: all };
  }
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : all.length;
  const page = cap === 0 ? [] : all.slice(start, start + cap);
  if (cap === 0 || start + page.length >= all.length) {
    return { items: page };
  }
  const last = page.at(-1);
  const lastKey = last !== undefined && keyOf ? keyOf(last) : "";
  return { items: page, nextCursor: lastKey !== "" ? lastKey : String(start + page.length) };
}

function paginatePair<A, B>(
  firstAll: readonly A[],
  secondAll: readonly B[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly first: readonly A[]; readonly second: readonly B[]; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") {
    return { first: firstAll, second: secondAll };
  }
  const maxLen = Math.max(firstAll.length, secondAll.length);
  const start = parseCursorOffset(trimmed, maxLen);
  const cap = limit !== undefined ? Math.max(0, Math.trunc(limit)) : maxLen;
  const first = cap === 0 ? [] : firstAll.slice(start, start + cap);
  const second = cap === 0 ? [] : secondAll.slice(start, start + cap);
  const hasMore = cap > 0 && (start + first.length < firstAll.length || start + second.length < secondAll.length);
  return {
    first,
    second,
    ...(hasMore ? { nextCursor: String(start + cap) } : {}),
  };
}

type ErrOutcome = Readonly<{ readonly ok: false; readonly error: ActionError }>;

function cmd<A = Record<never, never>, R = never>(spec: {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly args?: Schema<A>;
  readonly ret?: Schema<unknown> | MapFieldDescription;
  readonly errs?: Readonly<Record<string, string>>;
  readonly confirm?: CommandConfirm<NoInfer<A>>;
  readonly nextStep?: NextStepResolver;
  readonly run: (args: NoInfer<A>, env?: CommandEnv) => Promise<ActionOutcome<R>>;
}) {
  return spec;
}

type ArgsOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly args?: Schema<infer A> }
    ? [A] extends [never]
      ? Record<never, never>
      : A
    : Record<never, never>;
};
type RetOf<D> = {
  readonly [K in keyof D]: D[K] extends { readonly run: (...a: never[]) => Promise<ActionOutcome<infer R>> } ? R : never;
};

export const settingsCommands = [
  "status",
  "setSite",
  "services",
  "setService",
  "setRoutes",
  "setAppKeys",
  "setKey",
  "setProviderCredentials",
  "aiBudgets",
  "setAiBudget",
  "quota",
  "setQuota",
] as const satisfies readonly (keyof ReturnType<typeof embassyCommands>)[];

export function embassyCommands(ops: EmbassyCommandOps) {
  const guard = async <T>(nextStep: string, fn: () => Promise<ActionOutcome<T>>): Promise<ActionOutcome<T>> => {
    try {
      return await fn();
    } catch (err) {
      return fail(err, nextStep);
    }
  };

  const withWho = <T>(
    who: string,
    opts: {
      readonly failNextStep: string;
      readonly missingMessage?: string;
      readonly missingNextStep?: string;
      readonly coordinatorMessage?: string;
      readonly coordinatorNextStep?: string;
    },
    fn: (did: string, state: EmbassyStateRead) => Promise<ActionOutcome<T>>,
  ): Promise<ActionOutcome<T>> =>
    guard(opts.failNextStep, async () => {
      const state = await ops.readState();
      if (opts.coordinatorMessage && !isCoordinator(state.embassy)) {
        return errOutcome("forbidden", opts.coordinatorMessage, opts.coordinatorNextStep ?? opts.failNextStep);
      }
      const did = resolveWho(state.embassy, who);
      if (!did) {
        return errOutcome(
          "not_found",
          opts.missingMessage ?? "Person not found.",
          opts.missingNextStep ?? "Pass a valid DID or @handle listed by embassy.people.",
          "who",
        );
      }
      return fn(did, state);
    });

  const withInvite = <T>(
    id: string,
    missingNextStep: string,
    failNextStep: string,
    fn: (inv: EmbassyInvite) => Promise<ActionOutcome<T>>,
  ): Promise<ActionOutcome<T>> =>
    guard(failNextStep, async () => {
      const { embassy } = await ops.readState();
      const inv = resolveInvite(embassy.city, id);
      if (!inv) return errOutcome("not_found", "Invitation not found.", missingNextStep, "id");
      return fn(inv);
    });

  const defs = {
    status: cmd({
      doc: "Return the city's governance status, your standing, counts, and enabled services from local state.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of services and switches to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        me: s.string(),
        settled: s.boolean(),
        runs: s.boolean(),
        resident: s.boolean(),
        coordinator: s.boolean(),
        inviter: s.boolean(),
        city: s.optional(
          s.object({
            id: s.string(),
            name: s.string(),
            tagline: s.string(),
            about: s.string(),
            logo: s.string(CARD_LIMITS.logo),
            open: s.boolean(),
            admit: s.oneOf("open", "manual", ""),
            closed: s.int(),
            residents: s.int(),
            coordinators: s.int(),
            curators: s.int(),
            inviters: s.int(),
            pending: s.int(),
            liveInvites: s.int(),
            motions: s.int(),
          }),
        ),
        services: s.array(s.string()),
        switches: s.array(switchSchema),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry embassy.status.", async () => {
          const { embassy, now } = await ops.readState();
          const c = embassy.city;
          const paged = paginatePair(embassy.services ?? [], embassy.switches ?? [], args.limit, args.cursor);
          return {
            ok: true,
            data: {
              me: embassy.me,
              settled: embassy.settled,
              runs: embassy.runs,
              resident: embassy.resident,
              coordinator: isSteward(c, embassy.me),
              inviter: Boolean(c && embassy.me !== "" && c.inviters.has(embassy.me)),
              ...(c
                ? {
                    city: {
                      id: c.id,
                      name: c.name,
                      tagline: c.tagline,
                      about: c.about,
                      logo: c.logo,
                      open: c.open,
                      admit: c.admit,
                      closed: c.closed,
                      residents: c.members.size,
                      coordinators: c.coords.size,
                      curators: c.curators.size,
                      inviters: c.inviters.size,
                      pending: c.pending.length,
                      liveInvites: c.invites.filter((i) => linkLive(i)).length,
                      motions: motionsOf(c, now).length,
                    },
                  }
                : {}),
              services: paged.first,
              switches: paged.second,
              ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
            },
          };
        }),
    }),
    people: cmd({
      doc: "List city residents (and optionally visitors) with roles, lineage counts, and a headless CSV export.",
      effect: "read",
      args: s.object({
        role: s.optional(s.doc(s.oneOf("all", "coordinator", "curator", "inviter"), "Filter residents by office")),
        query: s.optional(s.doc(s.string(160), "Filter by DID or @handle")),
        includeVisitors: s.optional(s.doc(s.boolean(), "Include non-resident visitors who use city garden or quotas")),
        limit: s.optional(s.doc(s.int(), "Maximum number of residents to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        residents: s.array(personItemSchema),
        visitors: s.array(visitorItemSchema),
        csv: s.string(),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry embassy.people.", async () => {
          const { embassy, now } = await ops.readState();
          const c = embassy.city;
          const handles = embassy.handles ?? {};
          const rawQuery = (args.query ?? "").trim().replace(/^@/, "").toLowerCase();
          let items = c
            ? [...peopleOf(c, now).values()]
                .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
                .map((p) => {
                  const handle = handles[p.id];
                  return {
                    did: p.id,
                    ...(handle ? { handle } : {}),
                    role: p.role === "coord" ? ("coordinator" as const) : ("resident" as const),
                    curator: p.curator,
                    inviter: p.inviter,
                    at: p.at,
                    days: p.days,
                    brought: p.brought,
                    via: p.via,
                  };
                })
            : [];
          if (args.role === "coordinator") items = items.filter((p) => p.role === "coordinator");
          else if (args.role === "curator") items = items.filter((p) => p.curator);
          else if (args.role === "inviter") items = items.filter((p) => p.inviter);
          if (rawQuery !== "") {
            items = items.filter((p) => p.did.toLowerCase().includes(rawQuery) || p.handle?.toLowerCase().includes(rawQuery));
          }
          const total = items.length;
          const allVisitors =
            args.includeVisitors === true
              ? (embassy.visitors ?? [])
                  .filter((v) => rawQuery === "" || v.id.toLowerCase().includes(rawQuery) || v.handle.toLowerCase().includes(rawQuery))
                  .map((v) => ({
                    did: v.id,
                    ...(v.handle ? { handle: v.handle } : {}),
                    garden: v.garden,
                    services: v.services,
                    at: v.at,
                  }))
              : [];
          let residents: readonly (typeof items)[number][];
          let visitors: readonly (typeof allVisitors)[number][];
          let nextCursor: string | undefined;
          if (args.includeVisitors === true) {
            const paged = paginatePair(items, allVisitors, args.limit, args.cursor);
            residents = paged.first;
            visitors = paged.second;
            nextCursor = paged.nextCursor;
          } else {
            const paged = paginateItems(items, args.limit, args.cursor, (p) => p.did);
            residents = paged.items;
            visitors = allVisitors;
            nextCursor = paged.nextCursor;
          }
          const rows: (readonly unknown[])[] = [
            ["did", "handle", "role", "curator", "inviter", "joined_at", "via", "via_by", "brought"],
            ...residents.map((p) => [p.did, p.handle ?? "", p.role, p.curator, p.inviter, p.at, p.via.kind, p.via.by, p.brought]),
          ];
          return {
            ok: true,
            data: {
              total,
              residents,
              visitors,
              csv: toCsv(rows),
              ...(nextCursor !== undefined ? { nextCursor } : {}),
            },
          };
        }),
    }),
    person: cmd({
      doc: "Inspect one resident, applicant, or visitor by @handle, short code, or DID.",
      effect: "read",
      args: s.object({
        who: s.doc(s.text(256), "Person @handle, u-code, or DID"),
        limit: s.optional(s.doc(s.int(), "Maximum number of lineage ancestors to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        did: s.string(),
        handle: s.optional(s.string()),
        resident: s.boolean(),
        role: s.optional(s.oneOf("coordinator", "resident")),
        curator: s.boolean(),
        inviter: s.boolean(),
        at: s.optional(s.int()),
        days: s.optional(s.int()),
        brought: s.optional(s.int()),
        ancestors: s.array(s.string()),
        pendingJoin: s.optional(
          s.object({
            id: s.string(),
            code: s.string(),
            at: s.int(),
            note: s.optional(s.string()),
          }),
        ),
        visitor: s.optional(visitorItemSchema),
        nextCursor: s.optional(s.string()),
      }),
      errs: { not_found: "No matching person found in local city state." },
      run: ({ who, limit, cursor }) =>
        withWho(
          who,
          {
            failNextStep: "Run embassy.people to inspect known DIDs and @handles, then retry.",
            missingNextStep: "Pass a DID (did:...) or claimed @handle listed by embassy.people.",
          },
          async (did, { embassy, now }) => {
            const c = embassy.city;
            const handle = embassy.handles?.[did];
            const found = c ? peopleOf(c, now).get(did) : undefined;
            const tree = c ? lineage(c) : undefined;
            const pendingCodes = c ? recordCodeMap(c.pending.map((j) => j.id)) : new Map<string, string>();
            const pendingJoin = c?.pending.find((j) => j.by === did);
            const vis = (embassy.visitors ?? []).find((v) => v.id === did);
            const ancPage = paginateItems(tree ? ancestors(tree, did) : [], limit, cursor);
            return {
              ok: true,
              data: {
                did,
                ...(handle ? { handle } : {}),
                resident: found !== undefined,
                ...(found ? { role: found.role === "coord" ? ("coordinator" as const) : ("resident" as const) } : {}),
                curator: found?.curator ?? false,
                inviter: found?.inviter ?? false,
                ...(found ? { at: found.at, days: found.days, brought: tree ? branchSize(tree, did) : found.brought } : {}),
                ancestors: ancPage.items,
                ...(pendingJoin
                  ? {
                      pendingJoin: {
                        id: pendingJoin.id,
                        code: pendingCodes.get(pendingJoin.id) ?? shortCodeOfId(pendingJoin.id, pendingCodes),
                        at: pendingJoin.at,
                        ...(pendingJoin.note ? { note: pendingJoin.note } : {}),
                      },
                    }
                  : {}),
                ...(vis
                  ? {
                      visitor: {
                        did: vis.id,
                        ...(vis.handle ? { handle: vis.handle } : {}),
                        garden: vis.garden,
                        services: vis.services,
                        at: vis.at,
                      },
                    }
                  : {}),
                ...(ancPage.nextCursor !== undefined ? { nextCursor: ancPage.nextCursor } : {}),
              },
            };
          },
        ),
    }),
    pending: cmd({
      doc: "List pending join applications awaiting coordinator admission.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of pending applications to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        items: s.array(
          s.object({
            id: s.string(),
            code: s.string(),
            who: s.string(),
            handle: s.optional(s.string()),
            at: s.int(),
            note: s.optional(s.string()),
            pending: s.boolean(),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry embassy.pending.", async () => {
          const { embassy } = await ops.readState();
          const handles = embassy.handles ?? {};
          const list = embassy.city ? [...embassy.city.pending].sort((a, b) => a.at - b.at) : [];
          const codes = recordCodeMap(list.map((j) => j.id));
          const page = paginateItems(list, args.limit, args.cursor, (j) => j.id);
          return {
            ok: true,
            data: {
              total: list.length,
              items: page.items.map((j) => {
                const handle = handles[j.by];
                return {
                  id: j.id,
                  code: codes.get(j.id) ?? shortCodeOfId(j.id, codes),
                  who: j.by,
                  ...(handle ? { handle } : {}),
                  at: j.at,
                  ...(j.note ? { note: j.note } : {}),
                  pending: j.pending,
                };
              }),
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    invites: cmd({
      doc: "List city invitation links and reserved seats from local state.",
      effect: "read",
      args: s.object({
        liveOnly: s.optional(s.doc(s.boolean(), "Return only active, unclaimed invitations")),
        limit: s.optional(s.doc(s.int(), "Maximum number of invitations to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        live: s.int(),
        items: s.array(
          s.object({
            id: s.string(),
            code: s.string(),
            key: s.string(),
            by: s.string(),
            at: s.int(),
            live: s.boolean(),
            revoked: s.boolean(),
            used: s.array(s.string()),
            pending: s.boolean(),
            seat: s.optional(
              s.object({
                name: s.string(),
                until: s.int(),
                state: s.oneOf("open", "claimed", "expired"),
                claimer: s.optional(s.string()),
              }),
            ),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry embassy.invites.", async () => {
          const { embassy } = await ops.readState();
          const all = embassy.city ? embassy.city.invites : [];
          const codes = recordCodeMap(all.map((i) => i.id));
          const liveCount = all.filter((i) => linkLive(i)).length;
          const filtered = args.liveOnly === true ? all.filter((i) => linkLive(i)) : all;
          const page = paginateItems(filtered, args.limit, args.cursor, (i) => i.id);
          return {
            ok: true,
            data: {
              total: all.length,
              live: liveCount,
              items: page.items.map((i) => ({
                id: i.id,
                code: codes.get(i.id) ?? shortCodeOfId(i.id, codes),
                key: i.key,
                by: i.by,
                at: i.at,
                live: linkLive(i),
                revoked: i.revoked,
                used: i.used,
                pending: i.pending,
                ...(i.seat ? { seat: i.seat } : {}),
              })),
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    inviteCode: cmd({
      doc: "Return the shareable invite code for an invitation you issued or an open reserved seat.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(256), "Invitation short code, record key, or CID"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.optional(s.string()),
      }),
      errs: { not_found: "Invitation not found." },
      run: ({ id }) =>
        withInvite(
          id,
          "Run embassy.invites to list invitation IDs and short codes.",
          "Verify invitation ID with embassy.invites and retry.",
          async (inv) => {
            const code = await ops.codeOf(inv);
            return { ok: true, data: { id: inv.id, ...(code !== undefined ? { code } : {}) } };
          },
        ),
    }),
    motions: cmd({
      doc: "List active coordinator appointment and resident removal motions.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of motions to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        items: s.array(
          s.object({
            id: s.string(),
            kind: s.oneOf("coord", "remove"),
            who: s.string(),
            handle: s.optional(s.string()),
            on: s.boolean(),
            by: s.string(),
            at: s.int(),
            until: s.int(),
            votes: s.array(s.string()),
            need: s.int(),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry embassy.motions.", async () => {
          const { embassy, now } = await ops.readState();
          const handles = embassy.handles ?? {};
          const list = embassy.city ? motionsOf(embassy.city, now) : [];
          const page = paginateItems(list, args.limit, args.cursor, (m) => m.id);
          return {
            ok: true,
            data: {
              total: list.length,
              items: page.items.map((m) => {
                const handle = handles[m.who];
                return {
                  id: m.id,
                  kind: m.kind,
                  who: m.who,
                  ...(handle ? { handle } : {}),
                  on: m.on,
                  by: m.by,
                  at: m.at,
                  until: m.until,
                  votes: [...m.votes],
                  need: m.need,
                };
              }),
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    services: cmd({
      doc: "List city host services, service switches, and API credential statuses from local state.",
      effect: "read",
      args: s.object({
        limit: s.optional(s.doc(s.int(), "Maximum number of services and switches to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        services: s.array(s.string()),
        switches: s.array(switchSchema),
        keys: s.record(
          s.object({
            state: s.string(),
            at: s.int(),
            from: s.string(),
            model: s.optional(s.string()),
          }),
        ),
        apps: s.record(
          s.array(
            s.object({
              name: s.string(),
              set: s.boolean(),
              from: s.string(),
            }),
          ),
        ),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry embassy.services.", async () => {
          const { embassy } = await ops.readState();
          const keys: Record<string, { readonly state: string; readonly at: number; readonly from: string; readonly model?: string }> = {};
          for (const [k, v] of Object.entries(embassy.keys)) {
            keys[k] = { state: v.state, at: v.at, from: v.from, ...(v.model !== undefined ? { model: v.model } : {}) };
          }
          const paged = paginatePair(embassy.services ?? [], embassy.switches ?? [], args.limit, args.cursor);
          return {
            ok: true,
            data: {
              services: paged.first,
              switches: paged.second,
              keys,
              apps: embassy.apps ?? {},
              ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
            },
          };
        }),
    }),
    log: cmd({
      doc: "Read the city's signed governance action log from local state.",
      effect: "read",
      args: s.object({
        kind: s.optional(s.doc(s.string(40), "Filter log entries by kind (e.g. gate, coord, invite, look, server)")),
        query: s.optional(s.doc(s.string(160), "Filter log entries matching DID, type, title, or name")),
        limit: s.optional(s.doc(s.int(), "Maximum number of log entries to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        total: s.int(),
        items: s.array(
          s.object({
            id: s.string(),
            type: s.string(),
            at: s.int(),
            by: s.string(),
            kind: s.string(),
            who: s.optional(s.string()),
            on: s.optional(s.boolean()),
            pending: s.optional(s.boolean()),
            approve: s.optional(s.boolean()),
            via: s.optional(s.string()),
            what: s.optional(s.string()),
            open: s.optional(s.boolean()),
            title: s.optional(s.string()),
            name: s.optional(s.string()),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check local device storage and retry embassy.log.", async () => {
          const { embassy } = await ops.readState();
          let list = embassy.log;
          if (args.kind && args.kind.trim() !== "") {
            const k = args.kind.trim();
            list = list.filter((e) => e.kind === k);
          }
          if (args.query && args.query.trim() !== "") {
            const q = args.query.trim().toLowerCase();
            list = list.filter(
              (e) =>
                e.by.toLowerCase().includes(q) ||
                e.type.toLowerCase().includes(q) ||
                (e.who?.toLowerCase().includes(q) ?? false) ||
                (e.title?.toLowerCase().includes(q) ?? false) ||
                (e.name?.toLowerCase().includes(q) ?? false),
            );
          }
          const total = list.length;
          const page = paginateItems(list, args.limit, args.cursor, (e) => e.id);
          return {
            ok: true,
            data: {
              total,
              items: page.items.map((e) => ({
                id: e.id,
                type: e.type,
                at: e.at,
                by: e.by,
                kind: e.kind,
                ...(e.who !== undefined ? { who: e.who } : {}),
                ...(e.on !== undefined ? { on: e.on } : {}),
                ...(e.pending !== undefined ? { pending: e.pending } : {}),
                ...(e.approve !== undefined ? { approve: e.approve } : {}),
                ...(e.via !== undefined ? { via: e.via } : {}),
                ...(e.what !== undefined ? { what: e.what } : {}),
                ...(e.open !== undefined ? { open: e.open } : {}),
                ...(e.title !== undefined ? { title: e.title } : {}),
                ...(e.name !== undefined ? { name: e.name } : {}),
              })),
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    aiBudgets: cmd({
      doc: "Read an AI budget and grouped city spending for a coordinator.",
      effect: "read",
      args: s.object({
        key: s.doc(s.text(2048), "Account DID, role, default, or total"),
        group: s.optional(s.doc(s.string(32), "Group spending by service, purpose, day, rule or payer")),
        month: s.optional(s.doc(s.int(), "UTC month as year × 12 plus the zero-based month. Defaults to the current month.")),
        limit: s.optional(s.doc(s.int(), "Rows per page, from 1 to 100. Defaults to 25.")),
        cursor: s.optional(s.doc(s.string(2048), "Pass the nextCursor from the previous page with the same filters")),
      }),
      ret: aiResult("ai-budgets"),
      run: (input) =>
        guard("Check coordinator access and the selected account.", async () => ({ ok: true, data: await ops.aiBudgets(input) })),
    }),
    previewAiBudget: cmd({
      doc: "Preview a monthly AI budget and its impact on residents.",
      effect: "read",
      args: s.object({
        ...aiBudgetEdit,
        limit: s.optional(s.doc(s.int(), "Rows per page, from 1 to 100. Defaults to 25.")),
        cursor: s.optional(s.doc(s.string(16), "Pass the nextCursor from the previous page with the same filters")),
      }),
      ret: aiResult("preview-ai-budget"),
      run: (input) => guard("Check the amount and current revision.", async () => ({ ok: true, data: await ops.previewAiBudget(input) })),
    }),
    setAiBudget: cmd({
      doc: "Set or clear a reviewed monthly AI budget as a coordinator.",
      effect: "write",
      confirm: true,
      args: s.object(aiBudgetEdit),
      ret: aiResult("set-ai-budget"),
      run: (input) =>
        guard("Read the current revision and preview the budget again.", async () => ({ ok: true, data: await ops.setAiBudget(input) })),
    }),
    quota: cmd({
      doc: "Read city service quota meters and usage overview (local cache by default; pass refresh=true to query host).",
      effect: "read",
      args: s.object({
        refresh: s.optional(s.doc(s.boolean(), "Query live quota usage from the city host before returning")),
        limit: s.optional(s.doc(s.int(), "Maximum number of meters and people to return")),
        cursor: s.optional(s.doc(s.string(256), "Pagination cursor from a previous call")),
      }),
      ret: s.object({
        offered: s.boolean(),
        answered: s.boolean(),
        now: s.int(),
        grants: s.int(),
        monthMicros: s.int(),
        meters: s.array(
          s.object({
            key: s.string(),
            service: s.string(),
            id: s.string(),
            label: s.string(),
            unit: s.string(),
            window: s.string(),
            perPerson: s.number(),
            perCity: s.optional(s.number()),
            cityUsed: s.number(),
            full: s.int(),
          }),
        ),
        people: s.array(
          s.object({
            did: s.string(),
            handle: s.optional(s.string()),
            resident: s.boolean(),
            full: s.array(s.string()),
            grants: s.int(),
            monthMicros: s.number(),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      run: (args) =>
        guard("Check host connectivity and coordinator permissions, then retry embassy.quota.", async () => {
          if (args.refresh === true) await ops.readQuota();
          const { embassy, quota } = await ops.readState();
          const raw = serializeQuota(quota, embassy.handles);
          const paged = paginatePair(raw.meters, raw.people, args.limit, args.cursor);
          return {
            ok: true,
            data: {
              ...raw,
              meters: paged.first,
              people: paged.second,
              ...(paged.nextCursor !== undefined ? { nextCursor: paged.nextCursor } : {}),
            },
          };
        }),
    }),
    quotaPerson: cmd({
      doc: "Read one person's quota usage and active grants from the city host.",
      effect: "read",
      args: s.object({
        who: s.doc(s.text(256), "Person @handle, u-code, or DID"),
      }),
      ret: s.object({
        person: s.optional(
          s.object({
            did: s.string(),
            resident: s.boolean(),
            meters: s.array(
              s.object({
                key: s.string(),
                used: s.number(),
                limit: s.number(),
                granted: s.number(),
                full: s.boolean(),
              }),
            ),
            grants: s.array(
              s.object({
                id: s.string(),
                type: s.string(),
                by: s.string(),
                key: s.string(),
                to: s.string(),
                service: s.string(),
                meter: s.string(),
                amount: s.number(),
                until: s.int(),
              }),
            ),
          }),
        ),
      }),
      run: ({ who }) =>
        withWho(who, { failNextStep: "Ensure the quota service is running and you are a coordinator, then retry." }, async (did) => {
          const person = await ops.readQuotaPerson(did);
          return { ok: true, data: { ...(person ? { person } : {}) } };
        }),
    }),
    admit: cmd({
      doc: "Admit a pending join applicant by @handle, DID, or pending join short code (coordinators only).",
      effect: "write",
      args: s.object({
        who: s.doc(s.text(256), "Applicant @handle, DID, or pending join short code / ID"),
      }),
      ret: s.object({
        admitted: s.boolean(),
        who: s.string(),
      }),
      errs: {
        not_found: "No pending join application matches this person or code.",
        conflict: "This person is already a resident.",
        forbidden: "Only coordinators can admit residents.",
      },
      run: ({ who }) =>
        guard("Confirm coordinator standing and pending applications via embassy.pending, then retry.", async () => {
          const { embassy } = await ops.readState();
          if (!isCoordinator(embassy)) {
            return errOutcome(
              "forbidden",
              "Only coordinators can admit residents.",
              "Sign in as a city coordinator before calling embassy.admit.",
            );
          }
          const join = resolvePendingJoin(embassy, who);
          if (!join) {
            const existing = resolveWho(embassy, who);
            if (existing && embassy.city?.members.has(existing)) {
              return errOutcome(
                "conflict",
                "This person is already a resident.",
                "Run embassy.people to verify current residents or embassy.pending for waiting applicants.",
                "who",
              );
            }
            return errOutcome(
              "not_found",
              "Pending application not found.",
              "Run embassy.pending to inspect pending applicant DIDs and short codes.",
              "who",
            );
          }
          await ops.admit(join.by);
          return { ok: true, data: { admitted: true, who: join.by } };
        }),
    }),
    invite: cmd({
      doc: "Issue a new city invitation link (coordinators and inviters only).",
      effect: "write",
      args: s.object({}),
      ret: s.object({
        key: s.string(),
        code: s.string(),
      }),
      errs: { forbidden: "Only coordinators and inviters can invite." },
      run: () =>
        guard("Sign in as a coordinator or inviter before calling embassy.invite.", async () => ({
          ok: true,
          data: await ops.invite(),
        })),
    }),
    revokeInvite: cmd({
      doc: "Revoke an invitation you created by short code, key, or full CID.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Invitation short code, record key, or CID"),
      }),
      ret: s.object({
        revoked: s.boolean(),
        id: s.string(),
      }),
      errs: {
        not_found: "Invitation not found.",
        forbidden: "Only the person who created this invitation can revoke it.",
      },
      run: ({ id }) =>
        withInvite(
          id,
          "Run embassy.invites to inspect active invitation short codes and IDs.",
          "Only the creator of an invitation can revoke it; check embassy.invites and retry.",
          async (inv) => {
            await ops.revokeInvite(inv);
            return { ok: true, data: { revoked: true, id: inv.id } };
          },
        ),
    }),
    appoint: cmd({
      doc: "Grant or revoke a curator or inviter office for a resident (coordinators only).",
      effect: "write",
      args: s.object({
        who: s.doc(s.text(256), "Resident @handle, u-code, or DID"),
        kind: s.doc(s.oneOf("curator", "inviter"), "Office to grant or revoke"),
        on: s.doc(s.boolean(), "True to appoint, false to dismiss"),
      }),
      ret: s.object({
        updated: s.boolean(),
        who: s.string(),
        kind: s.oneOf("curator", "inviter"),
        on: s.boolean(),
      }),
      run: ({ who, kind, on }) =>
        withWho(
          who,
          {
            failNextStep: "Ensure you are a coordinator and the target is a resident, then retry.",
            missingMessage: "Resident not found.",
            missingNextStep: "Run embassy.people to find a valid resident DID or @handle.",
            coordinatorMessage: "Only coordinators can appoint offices.",
            coordinatorNextStep: "Sign in as a city coordinator before calling embassy.appoint.",
          },
          async (did) => {
            await ops.appoint(did, kind, on);
            return { ok: true, data: { updated: true, who: did, kind, on } };
          },
        ),
    }),
    vote: cmd({
      doc: "Cast a coordinator vote to appoint or remove a coordinator.",
      effect: "write",
      args: s.object({
        who: s.doc(s.text(256), "Target resident @handle, u-code, or DID"),
        on: s.doc(s.boolean(), "True to vote in favor of coordinator office, false to remove"),
        why: s.optional(s.doc(s.string(200), "Optional note (rejected if non-empty under specs/city.md)")),
      }),
      ret: s.object({
        recorded: s.boolean(),
        who: s.string(),
        on: s.boolean(),
      }),
      run: ({ who, on, why }) =>
        withWho(
          who,
          {
            failNextStep: "Check active motions with embassy.motions and coordinator standing, then retry.",
            missingMessage: "Resident not found.",
            missingNextStep: "Run embassy.people to find a valid resident DID or @handle.",
            coordinatorMessage: "Only coordinators can vote on motions.",
            coordinatorNextStep: "Sign in as a city coordinator before calling embassy.vote.",
          },
          async (did) => {
            await ops.vote(did, on, why);
            return { ok: true, data: { recorded: true, who: did, on } };
          },
        ),
    }),
    remove: cmd({
      doc: "Vote to remove a resident from the city (coordinators only).",
      effect: "write",
      args: s.object({
        who: s.doc(s.text(256), "Resident @handle, u-code, or DID to remove"),
      }),
      ret: s.object({
        recorded: s.boolean(),
        who: s.string(),
      }),
      run: ({ who }) =>
        withWho(
          who,
          {
            failNextStep: "Confirm coordinator standing and check embassy.motions, then retry.",
            missingMessage: "Resident not found.",
            missingNextStep: "Run embassy.people to find a valid resident DID or @handle.",
            coordinatorMessage: "Only coordinators can remove residents.",
            coordinatorNextStep: "Sign in as a city coordinator before calling embassy.remove.",
          },
          async (did) => {
            await ops.remove(did);
            return { ok: true, data: { recorded: true, who: did } };
          },
        ),
    }),
    resign: cmd({
      doc: "Resign from your own coordinator, curator, or inviter office.",
      effect: "write",
      args: s.object({
        kind: s.doc(s.oneOf("coordinator", "curator", "inviter"), "Office to resign from"),
      }),
      ret: s.object({
        resigned: s.boolean(),
        kind: s.oneOf("coordinator", "curator", "inviter"),
      }),
      run: ({ kind }) =>
        guard("Verify you currently hold this office via embassy.status, then retry.", async () => {
          await ops.resign(kind);
          return { ok: true, data: { resigned: true, kind } };
        }),
    }),
    setSite: cmd({
      doc: "Update city profile, logo, admission mode, directory listing, or closed state (coordinators only).",
      effect: "write",
      args: s.object({
        name: s.optional(s.doc(s.string(120), "City display name")),
        tagline: s.optional(s.doc(s.string(120), "Short city tagline")),
        about: s.optional(s.doc(s.string(2000), "City description")),
        logo: s.optional(s.doc(s.string(CARD_LIMITS.logo), "Square city logo data URL or empty string to clear")),
        admit: s.optional(s.doc(s.oneOf("open", "manual"), "Resident admission mode")),
        open: s.optional(s.doc(s.boolean(), "Whether the city is listed publicly")),
        closed: s.optional(s.doc(s.boolean(), "Whether the city is closed to changes")),
      }),
      ret: s.object({
        updated: s.boolean(),
        fields: s.array(s.string()),
      }),
      errs: {
        invalid: "Provide at least one valid city profile field.",
        forbidden: "Only coordinators can change the city profile.",
      },
      run: (args) => {
        const fields = Object.entries(args)
          .filter(([, v]) => v !== undefined)
          .map(([k]) => k);
        if (fields.length === 0) {
          return Promise.resolve(
            errOutcome(
              "invalid",
              "No city profile changes were provided.",
              "Pass at least one field such as --name, --tagline, --about, --admit, --open, or --closed.",
            ),
          );
        }
        return guard("Check field lengths and coordinator standing, then retry embassy.setSite.", async () => {
          await ops.setSite(args);
          return { ok: true, data: { updated: true, fields } };
        });
      },
    }),
    setService: cmd({
      doc: "Toggle a city host service switch on or off (coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(64), "Service switch ID (e.g. ai, stt, link, shot, social)"),
        on: s.doc(s.boolean(), "True to enable the service, false to disable"),
      }),
      ret: s.object({
        id: s.string(),
        on: s.boolean(),
      }),
      run: ({ id, on }) =>
        guard("Verify available switches via embassy.services and coordinator permissions, then retry.", async () => {
          await ops.setService(id, on);
          return { ok: true, data: { id, on } };
        }),
    }),
    setKey: cmd({
      doc: "Set or clear a keyed service API key (coordinators only).",
      effect: "write",
      args: withInteraction(
        s.object({
          kind: s.doc(s.text(64), "Keyed service kind (deepseek, soniox, openrouter)"),
          value: s.doc(s.string(4096), "API key value, or empty string to clear"),
        }),
        {
          action: "save",
          secret: { targetField: "value", label: "API Key" },
          fields: { kind: { control: "text", maxLength: 64 } },
        },
      ),
      ret: s.object({
        kind: s.string(),
        updated: s.boolean(),
      }),
      run: ({ kind, value }) =>
        guard("Verify the keyed service is offered via embassy.services and retry.", async () => {
          await ops.setKey(kind, value);
          return { ok: true, data: { kind, updated: true } };
        }),
    }),
    probeKey: cmd({
      doc: "Probe a keyed service to check its API key health.",
      effect: "write",
      args: s.object({
        kind: s.doc(s.text(64), "Keyed service kind (deepseek, soniox, openrouter)"),
      }),
      ret: s.object({
        kind: s.string(),
        state: s.string(),
      }),
      run: ({ kind }) =>
        guard("Check that the host offers this keyed service and retry embassy.probeKey.", async () => {
          await ops.probeKey(kind);
          const { embassy } = await ops.readState();
          return { ok: true, data: { kind, state: embassy.keys[kind]?.state ?? "unknown" } };
        }),
    }),
    setAppKeys: cmd({
      doc: "Set or clear social platform application credentials (coordinators only).",
      effect: "write",
      args: withInteraction(
        s.object({
          platform: s.doc(s.text(32), "Social platform key (x, ins, fb, threads, farcaster)"),
          values: s.doc(s.record(s.string(4096)), "Map of credential names to values"),
        }),
        {
          action: "save",
          secret: {
            targetField: "values",
            mode: "record",
            keyArg: "field",
            keyMapField: "platform",
            keyMap: { farcaster: "apiKey" },
            defaultKey: "key",
            label: "API Key",
          },
          fields: { platform: { control: "text", maxLength: 32 } },
        },
      ),
      ret: s.object({
        platform: s.string(),
        updated: s.boolean(),
      }),
      run: ({ platform, values }) =>
        guard("Confirm the social service is enabled via embassy.services and retry.", async () => {
          await ops.setAppKeys(platform, values);
          return { ok: true, data: { platform, updated: true } };
        }),
    }),
    setProviderCredentials: cmd({
      doc: "Configure third-party provider credentials in the city configuration hub (coordinators only).",
      effect: "write",
      args: withInteraction(
        s.object({
          provider: s.doc(s.text(64), "Provider ID"),
          values: s.doc(s.record(s.string(4096)), "Credential field map"),
        }),
        {
          action: "save",
          secret: {
            targetField: "values",
            mode: "record",
            keyArg: "field",
            defaultKey: "key",
            label: "API Key",
          },
          fields: { provider: { control: "text", maxLength: 64 } },
        },
      ),
      ret: s.object({
        provider: s.string(),
        updated: s.boolean(),
      }),
      run: ({ provider, values }) =>
        guard("Confirm the configuration service is running and you are a coordinator, then retry.", async () => {
          await ops.setProviderCredentials(provider, values);
          return { ok: true, data: { provider, updated: true } };
        }),
    }),
    probeProvider: cmd({
      doc: "Probe a configured third-party provider's credentials.",
      effect: "write",
      args: s.object({
        provider: s.doc(s.text(64), "Provider ID"),
      }),
      ret: s.object({
        provider: s.string(),
        updated: s.boolean(),
      }),
      run: ({ provider }) =>
        guard("Check provider ID and host connectivity, then retry embassy.probeProvider.", async () => {
          await ops.probeProvider(provider);
          return { ok: true, data: { provider, updated: true } };
        }),
    }),
    setRoutes: cmd({
      doc: "Update multi-model routing targets for AI, art, and transcription (coordinators only).",
      effect: "write",
      args: s.object({
        aiMain: s.optional(s.doc(modelTargetSchema, "Primary AI provider and model")),
        aiFallbacks: s.optional(s.doc(s.array(modelTargetSchema, 16), "Up to 16 backup models in the order to try them")),
        aiFast: s.optional(s.doc(modelTargetSchema, "Provider and model for fast responses")),
        clearAiFast: s.optional(s.doc(s.boolean(), "Remove the model override for fast responses")),
        aiVision: s.optional(s.doc(modelTargetSchema, "Provider and model for image analysis")),
        clearAiVision: s.optional(s.doc(s.boolean(), "Remove the model override for image analysis")),
        aiWriting: s.optional(s.doc(modelTargetSchema, "Provider and model for writing")),
        clearAiWriting: s.optional(s.doc(s.boolean(), "Remove the model override for writing")),
        aiAssistant: s.optional(s.doc(modelTargetSchema, "Provider and model for the assistant")),
        clearAiAssistant: s.optional(s.doc(s.boolean(), "Remove the model override for the assistant")),
        aiCuration: s.optional(s.doc(modelTargetSchema, "Provider and model for curation")),
        clearAiCuration: s.optional(s.doc(s.boolean(), "Remove the model override for curation")),
        aiOperations: s.optional(s.doc(modelTargetSchema, "Provider and model for operations")),
        clearAiOperations: s.optional(s.doc(s.boolean(), "Remove the model override for operations")),
        art: s.optional(s.doc(modelTargetSchema, "Provider and model for generating images")),
        stt: s.optional(s.doc(modelTargetSchema, "Provider and model for speech transcription")),
        profiles: s.optional(
          s.doc(profilesMapSchema, "Access and capability settings for the writing, assistant, curation and operations profiles"),
        ),
      }),
      ret: s.object({ updated: s.boolean() }),
      run: (args) =>
        guard("Verify provider IDs and coordinator standing, then retry embassy.setRoutes.", async () => {
          await ops.setRoutes(args);
          return { ok: true, data: { updated: true } };
        }),
    }),
    saveCustomProvider: cmd({
      doc: "Save a custom OpenAI-compatible provider endpoint (coordinators only).",
      effect: "write",
      args: withInteraction(
        s.object({
          id: s.doc(s.text(64), "Custom provider ID"),
          label: s.doc(s.text(80), "Display label"),
          baseUrl: s.doc(s.text(512), "Endpoint base URL"),
          models: s.doc(s.array(s.text(160), 64), "Available model names"),
          key: s.optional(s.doc(s.string(4096), "Optional API key")),
        }),
        {
          action: "save",
          secret: { targetField: "key", label: "API Key" },
          fields: {
            id: { control: "text", maxLength: 64 },
            label: { control: "text", maxLength: 80 },
            baseUrl: { control: "text", maxLength: 512 },
            models: { control: "tags", maxItems: 64, maxLength: 160 },
          },
        },
      ),
      ret: s.object({
        id: s.string(),
        saved: s.boolean(),
      }),
      run: (args) =>
        guard("Verify endpoint URL, model names, and coordinator standing, then retry.", async () => {
          await ops.saveCustomProvider(args);
          return { ok: true, data: { id: args.id, saved: true } };
        }),
    }),
    removeCustomProvider: cmd({
      doc: "Remove a custom provider endpoint (coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(64), "Custom provider ID"),
      }),
      ret: s.object({
        id: s.string(),
        removed: s.boolean(),
      }),
      run: ({ id }) =>
        guard("Check provider ID and coordinator standing, then retry.", async () => {
          await ops.removeCustomProvider(id);
          return { ok: true, data: { id, removed: true } };
        }),
    }),
    setQuota: cmd({
      doc: "Set per-person and/or per-city limits for a quota meter (coordinators only).",
      effect: "write",
      args: s.object({
        meter: s.doc(s.text(120), "Quota meter key"),
        perPerson: s.optional(s.doc(s.number(), "Per-person quota limit in native meter units")),
        perCity: s.optional(s.doc(s.number(), "Per-city quota limit in native meter units")),
      }),
      ret: s.object({
        meter: s.string(),
        updated: s.boolean(),
      }),
      run: ({ meter, perPerson, perCity }) =>
        guard("Inspect valid meter keys via embassy.quota and retry embassy.setQuota.", async () => {
          await ops.setQuotaLimit(meter, perPerson, perCity);
          return { ok: true, data: { meter, updated: true } };
        }),
    }),
    resetQuota: cmd({
      doc: "Reset a person's current-window quota counters (coordinators only).",
      effect: "write",
      args: s.object({
        who: s.doc(s.text(256), "Person @handle, u-code, or DID"),
      }),
      ret: s.object({
        who: s.string(),
        reset: s.boolean(),
      }),
      run: ({ who }) =>
        withWho(who, { failNextStep: "Ensure the quota service is running and you are a coordinator, then retry." }, async (did) => {
          await ops.resetQuota(did);
          return { ok: true, data: { who: did, reset: true } };
        }),
    }),
    grantQuota: cmd({
      doc: "Grant extra service quota to a person until a given timestamp (coordinators only).",
      effect: "write",
      args: s.object({
        who: s.doc(s.text(256), "Recipient @handle, u-code, or DID"),
        meter: s.doc(s.text(120), "Quota meter key"),
        amount: s.doc(s.int(), "Positive integer grant amount in native meter units"),
        until: s.doc(s.int(), "Expiration timestamp in milliseconds"),
      }),
      ret: s.object({
        who: s.string(),
        meter: s.string(),
        amount: s.int(),
        until: s.int(),
      }),
      run: ({ who, meter, amount, until }) =>
        withWho(
          who,
          { failNextStep: "Check meter keys via embassy.quota (with refresh=true) and ensure amount > 0 and until is in the future." },
          async (did) => {
            await ops.grantQuota({ to: did, meter, amount, until });
            return { ok: true, data: { who: did, meter, amount, until } };
          },
        ),
    }),
    revokeQuota: cmd({
      doc: "Revoke a quota grant you issued by grant ID.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Quota grant ID or record key"),
        type: s.optional(s.doc(s.text(80), "Optional grant record type")),
        key: s.optional(s.doc(s.text(256), "Optional grant record key")),
        to: s.optional(s.doc(s.text(256), "Optional recipient DID or @handle")),
        by: s.optional(s.doc(s.text(256), "Optional grantor DID")),
      }),
      ret: s.object({
        id: s.string(),
        revoked: s.boolean(),
      }),
      errs: { not_found: "Quota grant not found." },
      run: (args) =>
        guard("Only the coordinator who created the quota grant can revoke it; check embassy.quotaPerson and retry.", async () => {
          const { embassy, quota } = await ops.readState();
          let grant: QuotaGrant | undefined = quota.person?.grants.find((g) => g.id === args.id || g.key === args.id);
          if (!grant && args.type && args.key && args.to) {
            grant = {
              id: args.id,
              type: args.type,
              key: args.key,
              to: resolveWho(embassy, args.to) ?? args.to,
              by: args.by ?? embassy.me,
              service: "",
              meter: "",
              amount: 0,
              until: 0,
            };
          }
          if (!grant) {
            return errOutcome(
              "not_found",
              "Quota grant not found.",
              "Run embassy.quotaPerson first or pass --type, --key, and --to alongside --id.",
              "id",
            );
          }
          await ops.revokeQuota(grant);
          return { ok: true, data: { id: grant.id, revoked: true } };
        }),
    }),
    revokeGarden: cmd({
      doc: "Take down a non-resident visitor's garden in this city (coordinators only).",
      effect: "write",
      args: s.object({
        who: s.doc(s.text(256), "Visitor @handle, u-code, or DID"),
        reason: s.optional(s.doc(s.string(160), "Optional revocation reason")),
      }),
      ret: s.object({
        who: s.string(),
        revoked: s.boolean(),
      }),
      run: ({ who, reason }) =>
        withWho(
          who,
          {
            failNextStep: "Ensure the target is a visitor (not a resident) and you are a coordinator, then retry.",
            missingMessage: "Visitor not found.",
            missingNextStep: "Run embassy.people with includeVisitors=true to list visitor DIDs and handles.",
          },
          async (did) => {
            await ops.revokeGarden(did, reason);
            return { ok: true, data: { who: did, revoked: true } };
          },
        ),
    }),
    refreshSocial: cmd({
      doc: "Refresh connected city social accounts from enabled social bridges.",
      effect: "write",
      args: s.object({}),
      ret: s.object({ accounts: s.int() }),
      run: () =>
        guard("Check enabled social bridges via embassy.services and retry.", async () => {
          await ops.refreshSocialAccounts();
          const { embassy } = await ops.readState();
          return { ok: true, data: { accounts: (embassy.socialAccounts ?? []).length } };
        }),
    }),
    startSocialAuth: cmd({
      doc: "Start OAuth authorization for a city social platform account (coordinators only).",
      effect: "write",
      args: s.object({
        platform: s.doc(socialPlatformSchema, "Social platform"),
        returnTo: s.doc(s.text(512), "Return path after OAuth callback"),
      }),
      ret: s.object({
        kind: s.string(),
        url: s.optional(s.string()),
        state: s.optional(s.string()),
        publicKey: s.optional(s.string()),
      }),
      run: ({ platform, returnTo }) =>
        guard("Configure the platform's API keys first via embassy.setAppKeys, then retry.", async () => ({
          ok: true,
          data: await ops.startSocialAuth(platform, returnTo),
        })),
    }),
    createSocialConnectLink: cmd({
      doc: "Create a handoff URL to connect a city social platform account (coordinators only).",
      effect: "write",
      args: s.object({
        platform: s.doc(socialPlatformSchema, "Social platform"),
        origin: s.doc(s.text(512), "Public origin URL of this city"),
      }),
      ret: s.object({
        url: s.string(),
        state: s.string(),
      }),
      run: ({ platform, origin }) =>
        guard("Set platform application credentials first, then retry embassy.createSocialConnectLink.", async () => ({
          ok: true,
          data: await ops.createSocialConnectLink(platform, origin),
        })),
    }),
    connectSocial: cmd({
      doc: "Connect a city social account using a password or signer secret (coordinators only).",
      effect: "write",
      args: s.object({
        platform: s.doc(socialPlatformSchema, "Social platform"),
        secret: s.doc(s.text(4096), "App password or signer secret"),
        handle: s.optional(s.doc(s.string(160), "Platform handle")),
        pds: s.optional(s.doc(s.string(512), "Optional PDS origin for Bluesky")),
        fid: s.optional(s.doc(s.string(64), "Optional FID for Farcaster")),
        apiKey: s.optional(s.doc(s.string(4096), "Optional API key")),
      }),
      ret: s.object({
        platform: socialPlatformSchema,
        connected: s.boolean(),
      }),
      run: (args) =>
        guard("Check credentials and enabled social bridge via embassy.services, then retry.", async () => {
          await ops.connectSocialAccount(args.platform, {
            secret: args.secret,
            ...(args.handle !== undefined ? { handle: args.handle } : {}),
            ...(args.pds !== undefined ? { pds: args.pds } : {}),
            ...(args.fid !== undefined ? { fid: args.fid } : {}),
            ...(args.apiKey !== undefined ? { apiKey: args.apiKey } : {}),
          });
          return { ok: true, data: { platform: args.platform, connected: true } };
        }),
    }),
    disconnectSocial: cmd({
      doc: "Disconnect a connected city social account and revoke its sharing grant (coordinators only).",
      effect: "write",
      args: s.object({
        platform: s.doc(socialPlatformSchema, "Social platform"),
        account: s.doc(s.text(256), "Platform account ID"),
      }),
      ret: s.object({
        platform: socialPlatformSchema,
        account: s.string(),
        disconnected: s.boolean(),
      }),
      run: ({ platform, account }) =>
        guard("Verify account ID and coordinator standing, then retry embassy.disconnectSocial.", async () => {
          await ops.disconnectSocialAccount(platform, account);
          return { ok: true, data: { platform, account, disconnected: true } };
        }),
    }),
    setSocialGrant: cmd({
      doc: "Set which residents and roles may post through a city social account (coordinators only).",
      effect: "write",
      args: s.object({
        platform: s.doc(socialPlatformSchema, "Social platform"),
        account: s.doc(s.text(256), "Platform account ID"),
        handle: s.optional(s.doc(s.string(160), "Account handle")),
        name: s.optional(s.doc(s.string(160), "Account display name")),
        members: s.doc(s.array(s.text(256), 200), "List of resident @handles or DIDs"),
        roles: s.doc(s.array(socialRoleSchema, 16), "List of granted roles"),
      }),
      ret: s.object({
        platform: socialPlatformSchema,
        account: s.string(),
        updated: s.boolean(),
      }),
      run: (args) =>
        guard("Check coordinator standing and member identifiers, then retry embassy.setSocialGrant.", async () => {
          const { embassy } = await ops.readState();
          await ops.setSocialGrant({
            platform: args.platform,
            account: args.account,
            ...(args.handle !== undefined ? { handle: args.handle } : {}),
            ...(args.name !== undefined ? { name: args.name } : {}),
            members: args.members.map((m) => resolveWho(embassy, m) ?? m),
            roles: args.roles,
          });
          return { ok: true, data: { platform: args.platform, account: args.account, updated: true } };
        }),
    }),
    saveSocialEntity: cmd({
      doc: "Create or update a named social entity grouping platform accounts (coordinators only).",
      effect: "write",
      args: s.object({
        key: s.optional(s.doc(s.text(256), "Existing entity key when updating")),
        name: s.doc(s.text(120), "Entity display name"),
        accounts: s.doc(
          s.array(
            s.object({
              platform: socialPlatformSchema,
              account: s.text(256),
            }),
            16,
          ),
          "Bound platform accounts (at most one per platform)",
        ),
      }),
      ret: s.object({ key: s.string() }),
      run: (args) =>
        guard("Check entity name and account uniqueness, then retry embassy.saveSocialEntity.", async () => ({
          ok: true,
          data: { key: await ops.saveSocialEntity(args) },
        })),
    }),
    removeSocialEntity: cmd({
      doc: "Remove a social entity by key (coordinators only).",
      effect: "write",
      args: s.object({
        key: s.doc(s.text(256), "Social entity key"),
      }),
      ret: s.object({
        key: s.string(),
        removed: s.boolean(),
      }),
      run: ({ key }) =>
        guard("Verify entity key and coordinator standing, then retry embassy.removeSocialEntity.", async () => {
          await ops.removeSocialEntity(key);
          return { ok: true, data: { key, removed: true } };
        }),
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type EmbassyCommands = ReturnType<typeof embassyCommands>;
