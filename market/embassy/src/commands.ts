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
  SOCIAL_GRANT_ROLES,
  SOCIAL_PLATFORMS,
  type SocialEntityAccount,
  type SocialGrantRole,
  type SocialPlatform,
} from "@pol/contract/svc/social";
import type { ModelTarget } from "@pol/svc-kit/catalog";
import type { Embassy, EmbassyCity, EmbassyInvite, EmbassyRecord, EmbassyRoutesUpdate, EmbassySocialAuthOut } from "./model.ts";
import { ancestors, branchSize, lineage, peopleOf, toCsv } from "./people.ts";
import { isSteward, linkLive, motionsOf } from "./polis.ts";
import type { EmbassyQuota, QuotaGrant, QuotaGrantIn, QuotaPerson } from "./quota.ts";

interface EmbassyStateRead {
  readonly embassy: Embassy;
  readonly quota: EmbassyQuota;
  readonly now: number;
}

interface EmbassyStatusOutput {
  readonly me: string;
  readonly settled: boolean;
  readonly runs: boolean;
  readonly resident: boolean;
  readonly coordinator: boolean;
  readonly inviter: boolean;
  readonly city?: {
    readonly id: string;
    readonly name: string;
    readonly tagline: string;
    readonly about: string;
    readonly logo: string;
    readonly open: boolean;
    readonly admit: "open" | "manual" | "";
    readonly closed: number;
    readonly residents: number;
    readonly coordinators: number;
    readonly curators: number;
    readonly inviters: number;
    readonly pending: number;
    readonly liveInvites: number;
    readonly motions: number;
  };
  readonly services: readonly string[];
  readonly switches: readonly { readonly id: string; readonly on: boolean; readonly by?: string; readonly at?: number }[];
}

interface EmbassyPersonItem {
  readonly did: string;
  readonly handle?: string;
  readonly role: "coordinator" | "resident";
  readonly curator: boolean;
  readonly inviter: boolean;
  readonly at: number;
  readonly days: number;
  readonly brought: number;
  readonly via: { readonly kind: "found" | "link" | "join"; readonly by: string };
}

interface EmbassyVisitorItem {
  readonly did: string;
  readonly handle?: string;
  readonly garden: boolean;
  readonly services: readonly string[];
  readonly at: number;
}

interface EmbassyPeopleOutput {
  readonly total: number;
  readonly residents: readonly EmbassyPersonItem[];
  readonly visitors: readonly EmbassyVisitorItem[];
  readonly csv: string;
}

interface EmbassyPersonDetailOutput {
  readonly did: string;
  readonly handle?: string;
  readonly resident: boolean;
  readonly role?: "coordinator" | "resident";
  readonly curator: boolean;
  readonly inviter: boolean;
  readonly at?: number;
  readonly days?: number;
  readonly brought?: number;
  readonly ancestors: readonly string[];
  readonly pendingJoin?: { readonly id: string; readonly code: string; readonly at: number; readonly note?: string };
  readonly visitor?: EmbassyVisitorItem;
}

interface EmbassyPendingItem {
  readonly id: string;
  readonly code: string;
  readonly who: string;
  readonly handle?: string;
  readonly at: number;
  readonly note?: string;
  readonly pending: boolean;
}

interface EmbassyPendingOutput {
  readonly total: number;
  readonly items: readonly EmbassyPendingItem[];
}

interface EmbassyInviteItem {
  readonly id: string;
  readonly code: string;
  readonly key: string;
  readonly by: string;
  readonly at: number;
  readonly live: boolean;
  readonly revoked: boolean;
  readonly used: readonly string[];
  readonly pending: boolean;
  readonly seat?: {
    readonly name: string;
    readonly until: number;
    readonly state: "open" | "claimed" | "expired";
    readonly claimer?: string;
  };
}

interface EmbassyInvitesOutput {
  readonly total: number;
  readonly live: number;
  readonly items: readonly EmbassyInviteItem[];
}

interface EmbassyMotionItem {
  readonly id: string;
  readonly kind: "coord" | "remove";
  readonly who: string;
  readonly handle?: string;
  readonly on: boolean;
  readonly by: string;
  readonly at: number;
  readonly until: number;
  readonly votes: readonly string[];
  readonly need: number;
}

interface EmbassyMotionsOutput {
  readonly total: number;
  readonly items: readonly EmbassyMotionItem[];
}

interface EmbassyServicesOutput {
  readonly services: readonly string[];
  readonly switches: readonly { readonly id: string; readonly on: boolean; readonly by?: string; readonly at?: number }[];
  readonly keys: Readonly<Record<string, { readonly state: string; readonly at: number; readonly from: string; readonly model?: string }>>;
  readonly apps: Readonly<Record<string, readonly { readonly name: string; readonly set: boolean; readonly from: string }[]>>;
}

interface EmbassyLogItem {
  readonly id: string;
  readonly type: string;
  readonly at: number;
  readonly by: string;
  readonly kind: string;
  readonly who?: string;
  readonly on?: boolean;
  readonly pending?: boolean;
  readonly approve?: boolean;
  readonly via?: string;
  readonly what?: string;
  readonly open?: boolean;
  readonly title?: string;
  readonly name?: string;
}

interface EmbassyLogOutput {
  readonly total: number;
  readonly items: readonly EmbassyLogItem[];
}

interface EmbassyQuotaOutput {
  readonly offered: boolean;
  readonly answered: boolean;
  readonly now: number;
  readonly grants: number;
  readonly monthMicros: number;
  readonly meters: readonly {
    readonly key: string;
    readonly service: string;
    readonly id: string;
    readonly label: string;
    readonly unit: string;
    readonly window: string;
    readonly perPerson: number;
    readonly perCity?: number;
    readonly cityUsed: number;
    readonly full: number;
  }[];
  readonly people: readonly {
    readonly did: string;
    readonly handle?: string;
    readonly resident: boolean;
    readonly full: readonly string[];
    readonly grants: number;
    readonly monthMicros: number;
  }[];
}

interface EmbassyCommandOps {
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

const modelTargetSchema = s.object({
  provider: s.doc(s.text(80), "Provider identifier"),
  model: s.doc(s.text(160), "Model identifier"),
  zdr: s.optional(s.doc(s.boolean(), "Require zero data retention routing")),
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

interface EmbassyCommandArgs {
  readonly status: Readonly<Record<string, never>>;
  readonly people: {
    readonly role?: "all" | "coordinator" | "curator" | "inviter";
    readonly query?: string;
    readonly includeVisitors?: boolean;
    readonly limit?: number;
  };
  readonly person: { readonly who: string };
  readonly pending: Readonly<Record<string, never>>;
  readonly invites: { readonly liveOnly?: boolean };
  readonly inviteCode: { readonly id: string };
  readonly motions: Readonly<Record<string, never>>;
  readonly services: Readonly<Record<string, never>>;
  readonly log: { readonly kind?: string; readonly query?: string; readonly limit?: number };
  readonly quota: { readonly refresh?: boolean };
  readonly quotaPerson: { readonly who: string };
  readonly admit: { readonly who: string };
  readonly invite: Readonly<Record<string, never>>;
  readonly revokeInvite: { readonly id: string };
  readonly appoint: { readonly who: string; readonly kind: "curator" | "inviter"; readonly on: boolean };
  readonly vote: { readonly who: string; readonly on: boolean; readonly why?: string };
  readonly remove: { readonly who: string };
  readonly resign: { readonly kind: "coordinator" | "curator" | "inviter" };
  readonly setSite: {
    readonly name?: string;
    readonly tagline?: string;
    readonly about?: string;
    readonly logo?: string;
    readonly admit?: "open" | "manual";
    readonly open?: boolean;
    readonly closed?: boolean;
  };
  readonly setService: { readonly id: string; readonly on: boolean };
  readonly setKey: { readonly kind: string; readonly value: string };
  readonly probeKey: { readonly kind: string };
  readonly setAppKeys: { readonly platform: string; readonly values: Readonly<Record<string, string>> };
  readonly setProviderCredentials: { readonly provider: string; readonly values: Readonly<Record<string, string>> };
  readonly probeProvider: { readonly provider: string };
  readonly setRoutes: {
    readonly aiMain?: ModelTarget;
    readonly aiFallbacks?: readonly ModelTarget[];
    readonly aiFast?: ModelTarget;
    readonly clearAiFast?: boolean;
    readonly aiVision?: ModelTarget;
    readonly clearAiVision?: boolean;
    readonly art?: ModelTarget;
    readonly stt?: ModelTarget;
  };
  readonly saveCustomProvider: {
    readonly id: string;
    readonly label: string;
    readonly baseUrl: string;
    readonly models: readonly string[];
    readonly key?: string;
  };
  readonly removeCustomProvider: { readonly id: string };
  readonly setQuota: { readonly meter: string; readonly perPerson?: number; readonly perCity?: number };
  readonly resetQuota: { readonly who: string };
  readonly grantQuota: { readonly who: string; readonly meter: string; readonly amount: number; readonly until: number };
  readonly revokeQuota: {
    readonly id: string;
    readonly type?: string;
    readonly key?: string;
    readonly to?: string;
    readonly by?: string;
  };
  readonly revokeGarden: { readonly who: string; readonly reason?: string };
  readonly refreshSocial: Readonly<Record<string, never>>;
  readonly startSocialAuth: { readonly platform: SocialPlatform; readonly returnTo: string };
  readonly createSocialConnectLink: { readonly platform: SocialPlatform; readonly origin: string };
  readonly connectSocial: {
    readonly platform: SocialPlatform;
    readonly secret: string;
    readonly handle?: string;
    readonly pds?: string;
    readonly fid?: string;
    readonly apiKey?: string;
  };
  readonly disconnectSocial: { readonly platform: SocialPlatform; readonly account: string };
  readonly setSocialGrant: {
    readonly platform: SocialPlatform;
    readonly account: string;
    readonly handle?: string;
    readonly name?: string;
    readonly members: readonly string[];
    readonly roles: readonly SocialGrantRole[];
  };
  readonly saveSocialEntity: {
    readonly key?: string;
    readonly name: string;
    readonly accounts: readonly SocialEntityAccount[];
  };
  readonly removeSocialEntity: { readonly key: string };
}

interface EmbassyCommandRet {
  readonly status: EmbassyStatusOutput;
  readonly people: EmbassyPeopleOutput;
  readonly person: EmbassyPersonDetailOutput;
  readonly pending: EmbassyPendingOutput;
  readonly invites: EmbassyInvitesOutput;
  readonly inviteCode: { readonly id: string; readonly code?: string };
  readonly motions: EmbassyMotionsOutput;
  readonly services: EmbassyServicesOutput;
  readonly log: EmbassyLogOutput;
  readonly quota: EmbassyQuotaOutput;
  readonly quotaPerson: { readonly person?: QuotaPerson };
  readonly admit: { readonly admitted: boolean; readonly who: string };
  readonly invite: { readonly key: string; readonly code: string };
  readonly revokeInvite: { readonly revoked: boolean; readonly id: string };
  readonly appoint: { readonly updated: boolean; readonly who: string; readonly kind: "curator" | "inviter"; readonly on: boolean };
  readonly vote: { readonly recorded: boolean; readonly who: string; readonly on: boolean };
  readonly remove: { readonly recorded: boolean; readonly who: string };
  readonly resign: { readonly resigned: boolean; readonly kind: "coordinator" | "curator" | "inviter" };
  readonly setSite: { readonly updated: boolean; readonly fields: readonly string[] };
  readonly setService: { readonly id: string; readonly on: boolean };
  readonly setKey: { readonly kind: string; readonly updated: boolean };
  readonly probeKey: { readonly kind: string; readonly state: string };
  readonly setAppKeys: { readonly platform: string; readonly updated: boolean };
  readonly setProviderCredentials: { readonly provider: string; readonly updated: boolean };
  readonly probeProvider: { readonly provider: string; readonly updated: boolean };
  readonly setRoutes: { readonly updated: boolean };
  readonly saveCustomProvider: { readonly id: string; readonly saved: boolean };
  readonly removeCustomProvider: { readonly id: string; readonly removed: boolean };
  readonly setQuota: { readonly meter: string; readonly updated: boolean };
  readonly resetQuota: { readonly who: string; readonly reset: boolean };
  readonly grantQuota: { readonly who: string; readonly meter: string; readonly amount: number; readonly until: number };
  readonly revokeQuota: { readonly id: string; readonly revoked: boolean };
  readonly revokeGarden: { readonly who: string; readonly revoked: boolean };
  readonly refreshSocial: { readonly accounts: number };
  readonly startSocialAuth: EmbassySocialAuthOut;
  readonly createSocialConnectLink: { readonly url: string; readonly state: string };
  readonly connectSocial: { readonly platform: SocialPlatform; readonly connected: boolean };
  readonly disconnectSocial: { readonly platform: SocialPlatform; readonly account: string; readonly disconnected: boolean };
  readonly setSocialGrant: { readonly platform: SocialPlatform; readonly account: string; readonly updated: boolean };
  readonly saveSocialEntity: { readonly key: string };
  readonly removeSocialEntity: { readonly key: string; readonly removed: boolean };
}

function classifyEmbassyError(
  err: unknown,
  base: ReturnType<typeof actionErrorOf>,
  rawMessage: string | undefined,
): { readonly code: ActionErrorCode; readonly retryable: boolean; readonly messageKey: string } {
  const word = typeof err === "object" && err !== null && "word" in err ? (err as { readonly word?: unknown }).word : undefined;
  if (word === "unready") {
    return { code: "unavailable", retryable: false, messageKey: rawMessage ?? base.messageKey };
  }
  if (typeof word === "string" && word !== "") {
    return { code: base.code, retryable: base.retryable, messageKey: base.messageKey };
  }
  if (typeof err === "object" && err !== null && "words" in err) {
    return { code: base.code, retryable: base.retryable, messageKey: base.messageKey };
  }
  if (rawMessage !== undefined && base.code === "unavailable") {
    if (/\boffline\b|can’t connect|cannot connect|needs an internet connection/i.test(rawMessage)) {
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
): ActionOutcome<never> {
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

function serializeQuota(quota: EmbassyQuota, handles: Readonly<Record<string, string>> | undefined): EmbassyQuotaOutput {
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

export function embassyCommands(ops: EmbassyCommandOps) {
  return defineCommands<EmbassyCommandArgs, EmbassyCommandRet>({
    status: {
      doc: "Return the city's governance status, your standing, counts, and enabled services from local state.",
      effect: "read",
      args: s.object({}),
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
            logo: s.string(),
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
      }),
      async run(): Promise<ActionOutcome<EmbassyStatusOutput>> {
        try {
          const { embassy, now } = await ops.readState();
          const c = embassy.city;
          const coordinator = isSteward(c, embassy.me);
          const inviter = Boolean(c && embassy.me !== "" && c.inviters.has(embassy.me));
          return {
            ok: true,
            data: {
              me: embassy.me,
              settled: embassy.settled,
              runs: embassy.runs,
              resident: embassy.resident,
              coordinator,
              inviter,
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
              services: embassy.services ?? [],
              switches: embassy.switches ?? [],
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry embassy.status.");
        }
      },
    },
    people: {
      doc: "List city residents (and optionally visitors) with roles, lineage counts, and a headless CSV export.",
      effect: "read",
      args: s.object({
        role: s.optional(s.doc(s.oneOf("all", "coordinator", "curator", "inviter"), "Filter residents by office")),
        query: s.optional(s.doc(s.string(160), "Filter by DID or @handle")),
        includeVisitors: s.optional(s.doc(s.boolean(), "Include non-resident visitors who use city garden or quotas")),
        limit: s.optional(s.doc(s.int(), "Maximum number of residents to return")),
      }),
      ret: s.object({
        total: s.int(),
        residents: s.array(personItemSchema),
        visitors: s.array(visitorItemSchema),
        csv: s.string(),
      }),
      async run(args): Promise<ActionOutcome<EmbassyPeopleOutput>> {
        try {
          const { embassy, now } = await ops.readState();
          const c = embassy.city;
          const handles = embassy.handles ?? {};
          const rawQuery = (args.query ?? "").trim().replace(/^@/, "").toLowerCase();
          let items: EmbassyPersonItem[] = c
            ? [...peopleOf(c, now).values()]
                .sort((a, b) => b.at - a.at || a.id.localeCompare(b.id))
                .map((p) => {
                  const handle = handles[p.id];
                  return {
                    did: p.id,
                    ...(handle ? { handle } : {}),
                    role: p.role === "coord" ? "coordinator" : "resident",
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
          if (args.limit !== undefined) items = items.slice(0, Math.max(0, Math.trunc(args.limit)));
          const visitors: EmbassyVisitorItem[] =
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
          const rows: (readonly unknown[])[] = [
            ["did", "handle", "role", "curator", "inviter", "joined_at", "via", "via_by", "brought"],
            ...items.map((p) => [p.did, p.handle ?? "", p.role, p.curator, p.inviter, p.at, p.via.kind, p.via.by, p.brought]),
          ];
          return {
            ok: true,
            data: { total, residents: items, visitors, csv: toCsv(rows) },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry embassy.people.");
        }
      },
    },
    person: {
      doc: "Inspect one resident, applicant, or visitor by @handle, short code, or DID.",
      effect: "read",
      args: s.object({
        who: s.doc(s.text(256), "Person @handle, u-code, or DID"),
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
      }),
      errs: { not_found: "No matching person found in local city state." },
      async run({ who }): Promise<ActionOutcome<EmbassyPersonDetailOutput>> {
        try {
          const { embassy, now } = await ops.readState();
          const did = resolveWho(embassy, who);
          if (!did) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "who",
                retryable: false,
                messageKey: "Person not found.",
                nextStep: "Pass a DID (did:...) or claimed @handle listed by embassy.people.",
              },
            };
          }
          const c = embassy.city;
          const handle = embassy.handles?.[did];
          const found = c ? peopleOf(c, now).get(did) : undefined;
          const tree = c ? lineage(c) : undefined;
          const pendingCodes = c ? recordCodeMap(c.pending.map((j) => j.id)) : new Map<string, string>();
          const pendingJoin = c?.pending.find((j) => j.by === did);
          const vis = (embassy.visitors ?? []).find((v) => v.id === did);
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
              ancestors: tree ? ancestors(tree, did) : [],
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
            },
          };
        } catch (err) {
          return fail(err, "Run embassy.people to inspect known DIDs and @handles, then retry.");
        }
      },
    },
    pending: {
      doc: "List pending join applications awaiting coordinator admission.",
      effect: "read",
      args: s.object({}),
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
      }),
      async run(): Promise<ActionOutcome<EmbassyPendingOutput>> {
        try {
          const { embassy } = await ops.readState();
          const c = embassy.city;
          const handles = embassy.handles ?? {};
          const list = c ? [...c.pending].sort((a, b) => a.at - b.at) : [];
          const codes = recordCodeMap(list.map((j) => j.id));
          return {
            ok: true,
            data: {
              total: list.length,
              items: list.map((j) => {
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
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry embassy.pending.");
        }
      },
    },
    invites: {
      doc: "List city invitation links and reserved seats from local state.",
      effect: "read",
      args: s.object({
        liveOnly: s.optional(s.doc(s.boolean(), "Return only active, unclaimed invitations")),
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
      }),
      async run(args): Promise<ActionOutcome<EmbassyInvitesOutput>> {
        try {
          const { embassy } = await ops.readState();
          const c = embassy.city;
          const all = c ? c.invites : [];
          const codes = recordCodeMap(all.map((i) => i.id));
          const liveCount = all.filter((i) => linkLive(i)).length;
          const filtered = args.liveOnly === true ? all.filter((i) => linkLive(i)) : all;
          return {
            ok: true,
            data: {
              total: all.length,
              live: liveCount,
              items: filtered.map((i) => ({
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
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry embassy.invites.");
        }
      },
    },
    inviteCode: {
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
      async run({ id }): Promise<ActionOutcome<{ readonly id: string; readonly code?: string }>> {
        try {
          const { embassy } = await ops.readState();
          const inv = resolveInvite(embassy.city, id);
          if (!inv) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Invitation not found.",
                nextStep: "Run embassy.invites to list invitation IDs and short codes.",
              },
            };
          }
          const code = await ops.codeOf(inv);
          return { ok: true, data: { id: inv.id, ...(code !== undefined ? { code } : {}) } };
        } catch (err) {
          return fail(err, "Verify invitation ID with embassy.invites and retry.");
        }
      },
    },
    motions: {
      doc: "List active coordinator appointment and resident removal motions.",
      effect: "read",
      args: s.object({}),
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
      }),
      async run(): Promise<ActionOutcome<EmbassyMotionsOutput>> {
        try {
          const { embassy, now } = await ops.readState();
          const c = embassy.city;
          const handles = embassy.handles ?? {};
          const list = c ? motionsOf(c, now) : [];
          return {
            ok: true,
            data: {
              total: list.length,
              items: list.map((m) => {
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
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry embassy.motions.");
        }
      },
    },
    services: {
      doc: "List city host services, service switches, and API credential statuses from local state.",
      effect: "read",
      args: s.object({}),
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
      }),
      async run(): Promise<ActionOutcome<EmbassyServicesOutput>> {
        try {
          const { embassy } = await ops.readState();
          const keys: Record<string, { readonly state: string; readonly at: number; readonly from: string; readonly model?: string }> = {};
          for (const [k, v] of Object.entries(embassy.keys)) {
            keys[k] = {
              state: v.state,
              at: v.at,
              from: v.from,
              ...(v.model !== undefined ? { model: v.model } : {}),
            };
          }
          return {
            ok: true,
            data: {
              services: embassy.services ?? [],
              switches: embassy.switches ?? [],
              keys,
              apps: embassy.apps ?? {},
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry embassy.services.");
        }
      },
    },
    log: {
      doc: "Read the city's signed governance action log from local state.",
      effect: "read",
      args: s.object({
        kind: s.optional(s.doc(s.string(40), "Filter log entries by kind (e.g. gate, coord, invite, look, server)")),
        query: s.optional(s.doc(s.string(160), "Filter log entries matching DID, type, title, or name")),
        limit: s.optional(s.doc(s.int(), "Maximum number of log entries to return")),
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
      }),
      async run(args): Promise<ActionOutcome<EmbassyLogOutput>> {
        try {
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
          if (args.limit !== undefined) list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          return {
            ok: true,
            data: {
              total,
              items: list.map((e) => ({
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
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry embassy.log.");
        }
      },
    },
    quota: {
      doc: "Read city service quota meters and usage overview (local cache by default; pass refresh=true to query host).",
      effect: "read",
      args: s.object({
        refresh: s.optional(s.doc(s.boolean(), "Query live quota usage from the city host before returning")),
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
      }),
      async run(args): Promise<ActionOutcome<EmbassyQuotaOutput>> {
        try {
          if (args.refresh === true) await ops.readQuota();
          const { embassy, quota } = await ops.readState();
          return { ok: true, data: serializeQuota(quota, embassy.handles) };
        } catch (err) {
          return fail(err, "Check host connectivity and coordinator permissions, then retry embassy.quota.");
        }
      },
    },
    quotaPerson: {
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
      async run({ who }): Promise<ActionOutcome<{ readonly person?: QuotaPerson }>> {
        try {
          const { embassy } = await ops.readState();
          const did = resolveWho(embassy, who);
          if (!did) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "who",
                retryable: false,
                messageKey: "Person not found.",
                nextStep: "Pass a valid DID or @handle listed by embassy.people.",
              },
            };
          }
          const person = await ops.readQuotaPerson(did);
          return { ok: true, data: { ...(person ? { person } : {}) } };
        } catch (err) {
          return fail(err, "Ensure the quota service is running and you are a coordinator, then retry.");
        }
      },
    },
    admit: {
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
      async run({ who }): Promise<ActionOutcome<{ readonly admitted: boolean; readonly who: string }>> {
        try {
          const { embassy } = await ops.readState();
          if (!embassy.city || embassy.me === "" || !embassy.city.coords.has(embassy.me)) {
            return {
              ok: false,
              error: {
                code: "forbidden",
                retryable: false,
                messageKey: "Only coordinators can admit residents.",
                nextStep: "Sign in as a city coordinator before calling embassy.admit.",
              },
            };
          }
          const join = resolvePendingJoin(embassy, who);
          if (!join) {
            const existing = resolveWho(embassy, who);
            if (existing && embassy.city.members.has(existing)) {
              return {
                ok: false,
                error: {
                  code: "conflict",
                  field: "who",
                  retryable: false,
                  messageKey: "This person is already a resident.",
                  nextStep: "Run embassy.people to verify current residents or embassy.pending for waiting applicants.",
                },
              };
            }
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "who",
                retryable: false,
                messageKey: "Pending application not found.",
                nextStep: "Run embassy.pending to inspect pending applicant DIDs and short codes.",
              },
            };
          }
          await ops.admit(join.by);
          return { ok: true, data: { admitted: true, who: join.by } };
        } catch (err) {
          return fail(err, "Confirm coordinator standing and pending applications via embassy.pending, then retry.");
        }
      },
    },
    invite: {
      doc: "Issue a new city invitation link (coordinators and inviters only).",
      effect: "write",
      args: s.object({}),
      ret: s.object({
        key: s.string(),
        code: s.string(),
      }),
      errs: { forbidden: "Only coordinators and inviters can invite." },
      async run(): Promise<ActionOutcome<{ readonly key: string; readonly code: string }>> {
        try {
          const opened = await ops.invite();
          return { ok: true, data: opened };
        } catch (err) {
          return fail(err, "Sign in as a coordinator or inviter before calling embassy.invite.");
        }
      },
    },
    revokeInvite: {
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
      async run({ id }): Promise<ActionOutcome<{ readonly revoked: boolean; readonly id: string }>> {
        try {
          const { embassy } = await ops.readState();
          const inv = resolveInvite(embassy.city, id);
          if (!inv) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Invitation not found.",
                nextStep: "Run embassy.invites to inspect active invitation short codes and IDs.",
              },
            };
          }
          await ops.revokeInvite(inv);
          return { ok: true, data: { revoked: true, id: inv.id } };
        } catch (err) {
          return fail(err, "Only the creator of an invitation can revoke it; check embassy.invites and retry.");
        }
      },
    },
    appoint: {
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
      async run({
        who,
        kind,
        on,
      }): Promise<
        ActionOutcome<{ readonly updated: boolean; readonly who: string; readonly kind: "curator" | "inviter"; readonly on: boolean }>
      > {
        try {
          const { embassy } = await ops.readState();
          if (!embassy.city || embassy.me === "" || !embassy.city.coords.has(embassy.me)) {
            return {
              ok: false,
              error: {
                code: "forbidden",
                retryable: false,
                messageKey: "Only coordinators can appoint offices.",
                nextStep: "Sign in as a city coordinator before calling embassy.appoint.",
              },
            };
          }
          const did = resolveWho(embassy, who);
          if (!did) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "who",
                retryable: false,
                messageKey: "Resident not found.",
                nextStep: "Run embassy.people to find a valid resident DID or @handle.",
              },
            };
          }
          await ops.appoint(did, kind, on);
          return { ok: true, data: { updated: true, who: did, kind, on } };
        } catch (err) {
          return fail(err, "Ensure you are a coordinator and the target is a resident, then retry.");
        }
      },
    },
    vote: {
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
      async run({ who, on, why }): Promise<ActionOutcome<{ readonly recorded: boolean; readonly who: string; readonly on: boolean }>> {
        try {
          const { embassy } = await ops.readState();
          if (!embassy.city || embassy.me === "" || !embassy.city.coords.has(embassy.me)) {
            return {
              ok: false,
              error: {
                code: "forbidden",
                retryable: false,
                messageKey: "Only coordinators can vote on motions.",
                nextStep: "Sign in as a city coordinator before calling embassy.vote.",
              },
            };
          }
          const did = resolveWho(embassy, who);
          if (!did) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "who",
                retryable: false,
                messageKey: "Resident not found.",
                nextStep: "Run embassy.people to find a valid resident DID or @handle.",
              },
            };
          }
          await ops.vote(did, on, why);
          return { ok: true, data: { recorded: true, who: did, on } };
        } catch (err) {
          return fail(err, "Check active motions with embassy.motions and coordinator standing, then retry.");
        }
      },
    },
    remove: {
      doc: "Vote to remove a resident from the city (coordinators only).",
      effect: "write",
      args: s.object({
        who: s.doc(s.text(256), "Resident @handle, u-code, or DID to remove"),
      }),
      ret: s.object({
        recorded: s.boolean(),
        who: s.string(),
      }),
      async run({ who }): Promise<ActionOutcome<{ readonly recorded: boolean; readonly who: string }>> {
        try {
          const { embassy } = await ops.readState();
          if (!embassy.city || embassy.me === "" || !embassy.city.coords.has(embassy.me)) {
            return {
              ok: false,
              error: {
                code: "forbidden",
                retryable: false,
                messageKey: "Only coordinators can remove residents.",
                nextStep: "Sign in as a city coordinator before calling embassy.remove.",
              },
            };
          }
          const did = resolveWho(embassy, who);
          if (!did) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "who",
                retryable: false,
                messageKey: "Resident not found.",
                nextStep: "Run embassy.people to find a valid resident DID or @handle.",
              },
            };
          }
          await ops.remove(did);
          return { ok: true, data: { recorded: true, who: did } };
        } catch (err) {
          return fail(err, "Confirm coordinator standing and check embassy.motions, then retry.");
        }
      },
    },
    resign: {
      doc: "Resign from your own coordinator, curator, or inviter office.",
      effect: "write",
      args: s.object({
        kind: s.doc(s.oneOf("coordinator", "curator", "inviter"), "Office to resign from"),
      }),
      ret: s.object({
        resigned: s.boolean(),
        kind: s.oneOf("coordinator", "curator", "inviter"),
      }),
      async run({ kind }): Promise<ActionOutcome<{ readonly resigned: boolean; readonly kind: "coordinator" | "curator" | "inviter" }>> {
        try {
          await ops.resign(kind);
          return { ok: true, data: { resigned: true, kind } };
        } catch (err) {
          return fail(err, "Verify you currently hold this office via embassy.status, then retry.");
        }
      },
    },
    setSite: {
      doc: "Update city profile, logo, admission mode, directory listing, or closed state (coordinators only).",
      effect: "write",
      args: s.object({
        name: s.optional(s.doc(s.string(120), "City display name")),
        tagline: s.optional(s.doc(s.string(120), "Short city tagline")),
        about: s.optional(s.doc(s.string(2000), "City description")),
        logo: s.optional(s.doc(s.string(200_000), "Square city logo data URL or empty string to clear")),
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
      async run(args): Promise<ActionOutcome<{ readonly updated: boolean; readonly fields: readonly string[] }>> {
        const fields = Object.entries(args)
          .filter(([, v]) => v !== undefined)
          .map(([k]) => k);
        if (fields.length === 0) {
          return {
            ok: false,
            error: {
              code: "invalid",
              retryable: false,
              messageKey: "No city profile changes were provided.",
              nextStep: "Pass at least one field such as --name, --tagline, --about, --admit, --open, or --closed.",
            },
          };
        }
        try {
          await ops.setSite(args);
          return { ok: true, data: { updated: true, fields } };
        } catch (err) {
          return fail(err, "Check field lengths and coordinator standing, then retry embassy.setSite.");
        }
      },
    },
    setService: {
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
      async run({ id, on }): Promise<ActionOutcome<{ readonly id: string; readonly on: boolean }>> {
        try {
          await ops.setService(id, on);
          return { ok: true, data: { id, on } };
        } catch (err) {
          return fail(err, "Verify available switches via embassy.services and coordinator permissions, then retry.");
        }
      },
    },
    setKey: {
      doc: "Set or clear a keyed service API key (coordinators only).",
      effect: "write",
      args: s.object({
        kind: s.doc(s.text(64), "Keyed service kind (deepseek, soniox, openrouter)"),
        value: s.doc(s.string(4096), "API key value, or empty string to clear"),
      }),
      ret: s.object({
        kind: s.string(),
        updated: s.boolean(),
      }),
      async run({ kind, value }): Promise<ActionOutcome<{ readonly kind: string; readonly updated: boolean }>> {
        try {
          await ops.setKey(kind, value);
          return { ok: true, data: { kind, updated: true } };
        } catch (err) {
          return fail(err, "Verify the keyed service is offered via embassy.services and retry.");
        }
      },
    },
    probeKey: {
      doc: "Probe a keyed service to check its API key health.",
      effect: "write",
      args: s.object({
        kind: s.doc(s.text(64), "Keyed service kind (deepseek, soniox, openrouter)"),
      }),
      ret: s.object({
        kind: s.string(),
        state: s.string(),
      }),
      async run({ kind }): Promise<ActionOutcome<{ readonly kind: string; readonly state: string }>> {
        try {
          await ops.probeKey(kind);
          const { embassy } = await ops.readState();
          return { ok: true, data: { kind, state: embassy.keys[kind]?.state ?? "unknown" } };
        } catch (err) {
          return fail(err, "Check that the host offers this keyed service and retry embassy.probeKey.");
        }
      },
    },
    setAppKeys: {
      doc: "Set or clear social platform application credentials (coordinators only).",
      effect: "write",
      args: s.object({
        platform: s.doc(s.text(32), "Social platform key (x, ins, fb, threads, farcaster)"),
        values: s.doc(s.record(s.string(4096)), "Map of credential names to values"),
      }),
      ret: s.object({
        platform: s.string(),
        updated: s.boolean(),
      }),
      async run({ platform, values }): Promise<ActionOutcome<{ readonly platform: string; readonly updated: boolean }>> {
        try {
          await ops.setAppKeys(platform, values);
          return { ok: true, data: { platform, updated: true } };
        } catch (err) {
          return fail(err, "Confirm the social service is enabled via embassy.services and retry.");
        }
      },
    },
    setProviderCredentials: {
      doc: "Configure third-party provider credentials in the city configuration hub (coordinators only).",
      effect: "write",
      args: s.object({
        provider: s.doc(s.text(64), "Provider ID"),
        values: s.doc(s.record(s.string(4096)), "Credential field map"),
      }),
      ret: s.object({
        provider: s.string(),
        updated: s.boolean(),
      }),
      async run({ provider, values }): Promise<ActionOutcome<{ readonly provider: string; readonly updated: boolean }>> {
        try {
          await ops.setProviderCredentials(provider, values);
          return { ok: true, data: { provider, updated: true } };
        } catch (err) {
          return fail(err, "Confirm the configuration service is running and you are a coordinator, then retry.");
        }
      },
    },
    probeProvider: {
      doc: "Probe a configured third-party provider's credentials.",
      effect: "write",
      args: s.object({
        provider: s.doc(s.text(64), "Provider ID"),
      }),
      ret: s.object({
        provider: s.string(),
        updated: s.boolean(),
      }),
      async run({ provider }): Promise<ActionOutcome<{ readonly provider: string; readonly updated: boolean }>> {
        try {
          await ops.probeProvider(provider);
          return { ok: true, data: { provider, updated: true } };
        } catch (err) {
          return fail(err, "Check provider ID and host connectivity, then retry embassy.probeProvider.");
        }
      },
    },
    setRoutes: {
      doc: "Update multi-model routing targets for AI, art, and transcription (coordinators only).",
      effect: "write",
      args: s.object({
        aiMain: s.optional(modelTargetSchema),
        aiFallbacks: s.optional(s.array(modelTargetSchema, 16)),
        aiFast: s.optional(modelTargetSchema),
        clearAiFast: s.optional(s.boolean()),
        aiVision: s.optional(modelTargetSchema),
        clearAiVision: s.optional(s.boolean()),
        art: s.optional(modelTargetSchema),
        stt: s.optional(modelTargetSchema),
      }),
      ret: s.object({ updated: s.boolean() }),
      async run(args): Promise<ActionOutcome<{ readonly updated: boolean }>> {
        try {
          await ops.setRoutes(args);
          return { ok: true, data: { updated: true } };
        } catch (err) {
          return fail(err, "Verify provider IDs and coordinator standing, then retry embassy.setRoutes.");
        }
      },
    },
    saveCustomProvider: {
      doc: "Save a custom OpenAI-compatible provider endpoint (coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(64), "Custom provider ID"),
        label: s.doc(s.text(80), "Display label"),
        baseUrl: s.doc(s.text(512), "Endpoint base URL"),
        models: s.doc(s.array(s.text(160), 64), "Available model names"),
        key: s.optional(s.doc(s.string(4096), "Optional API key")),
      }),
      ret: s.object({
        id: s.string(),
        saved: s.boolean(),
      }),
      async run(args): Promise<ActionOutcome<{ readonly id: string; readonly saved: boolean }>> {
        try {
          await ops.saveCustomProvider(args);
          return { ok: true, data: { id: args.id, saved: true } };
        } catch (err) {
          return fail(err, "Verify endpoint URL, model names, and coordinator standing, then retry.");
        }
      },
    },
    removeCustomProvider: {
      doc: "Remove a custom provider endpoint (coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(64), "Custom provider ID"),
      }),
      ret: s.object({
        id: s.string(),
        removed: s.boolean(),
      }),
      async run({ id }): Promise<ActionOutcome<{ readonly id: string; readonly removed: boolean }>> {
        try {
          await ops.removeCustomProvider(id);
          return { ok: true, data: { id, removed: true } };
        } catch (err) {
          return fail(err, "Check provider ID and coordinator standing, then retry.");
        }
      },
    },
    setQuota: {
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
      async run({ meter, perPerson, perCity }): Promise<ActionOutcome<{ readonly meter: string; readonly updated: boolean }>> {
        try {
          await ops.setQuotaLimit(meter, perPerson, perCity);
          return { ok: true, data: { meter, updated: true } };
        } catch (err) {
          return fail(err, "Inspect valid meter keys via embassy.quota and retry embassy.setQuota.");
        }
      },
    },
    resetQuota: {
      doc: "Reset a person's current-window quota counters (coordinators only).",
      effect: "write",
      args: s.object({
        who: s.doc(s.text(256), "Person @handle, u-code, or DID"),
      }),
      ret: s.object({
        who: s.string(),
        reset: s.boolean(),
      }),
      async run({ who }): Promise<ActionOutcome<{ readonly who: string; readonly reset: boolean }>> {
        try {
          const { embassy } = await ops.readState();
          const did = resolveWho(embassy, who);
          if (!did) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "who",
                retryable: false,
                messageKey: "Person not found.",
                nextStep: "Pass a valid DID or @handle listed by embassy.people.",
              },
            };
          }
          await ops.resetQuota(did);
          return { ok: true, data: { who: did, reset: true } };
        } catch (err) {
          return fail(err, "Ensure the quota service is running and you are a coordinator, then retry.");
        }
      },
    },
    grantQuota: {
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
      async run({
        who,
        meter,
        amount,
        until,
      }): Promise<ActionOutcome<{ readonly who: string; readonly meter: string; readonly amount: number; readonly until: number }>> {
        try {
          const { embassy } = await ops.readState();
          const did = resolveWho(embassy, who);
          if (!did) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "who",
                retryable: false,
                messageKey: "Person not found.",
                nextStep: "Pass a valid DID or @handle listed by embassy.people.",
              },
            };
          }
          await ops.grantQuota({ to: did, meter, amount, until });
          return { ok: true, data: { who: did, meter, amount, until } };
        } catch (err) {
          return fail(err, "Check meter keys via embassy.quota (with refresh=true) and ensure amount > 0 and until is in the future.");
        }
      },
    },
    revokeQuota: {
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
      async run(args): Promise<ActionOutcome<{ readonly id: string; readonly revoked: boolean }>> {
        try {
          const { embassy, quota } = await ops.readState();
          const matched = quota.person?.grants.find((g) => g.id === args.id || g.key === args.id);
          let grant: QuotaGrant | undefined = matched;
          if (!grant && args.type && args.key && args.to) {
            const toDid = resolveWho(embassy, args.to) ?? args.to;
            grant = {
              id: args.id,
              type: args.type,
              key: args.key,
              to: toDid,
              by: args.by ?? embassy.me,
              service: "",
              meter: "",
              amount: 0,
              until: 0,
            };
          }
          if (!grant) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Quota grant not found.",
                nextStep: "Run embassy.quotaPerson first or pass --type, --key, and --to alongside --id.",
              },
            };
          }
          await ops.revokeQuota(grant);
          return { ok: true, data: { id: grant.id, revoked: true } };
        } catch (err) {
          return fail(err, "Only the coordinator who created the quota grant can revoke it; check embassy.quotaPerson and retry.");
        }
      },
    },
    revokeGarden: {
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
      async run({ who, reason }): Promise<ActionOutcome<{ readonly who: string; readonly revoked: boolean }>> {
        try {
          const { embassy } = await ops.readState();
          const did = resolveWho(embassy, who);
          if (!did) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "who",
                retryable: false,
                messageKey: "Visitor not found.",
                nextStep: "Run embassy.people with includeVisitors=true to list visitor DIDs and handles.",
              },
            };
          }
          await ops.revokeGarden(did, reason);
          return { ok: true, data: { who: did, revoked: true } };
        } catch (err) {
          return fail(err, "Ensure the target is a visitor (not a resident) and you are a coordinator, then retry.");
        }
      },
    },
    refreshSocial: {
      doc: "Refresh connected city social accounts from enabled social bridges.",
      effect: "write",
      args: s.object({}),
      ret: s.object({ accounts: s.int() }),
      async run(): Promise<ActionOutcome<{ readonly accounts: number }>> {
        try {
          await ops.refreshSocialAccounts();
          const { embassy } = await ops.readState();
          return { ok: true, data: { accounts: (embassy.socialAccounts ?? []).length } };
        } catch (err) {
          return fail(err, "Check enabled social bridges via embassy.services and retry.");
        }
      },
    },
    startSocialAuth: {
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
      async run({ platform, returnTo }): Promise<ActionOutcome<EmbassySocialAuthOut>> {
        try {
          const out = await ops.startSocialAuth(platform, returnTo);
          return { ok: true, data: out };
        } catch (err) {
          return fail(err, "Configure the platform's API keys first via embassy.setAppKeys, then retry.");
        }
      },
    },
    createSocialConnectLink: {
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
      async run({ platform, origin }): Promise<ActionOutcome<{ readonly url: string; readonly state: string }>> {
        try {
          const out = await ops.createSocialConnectLink(platform, origin);
          return { ok: true, data: out };
        } catch (err) {
          return fail(err, "Set platform application credentials first, then retry embassy.createSocialConnectLink.");
        }
      },
    },
    connectSocial: {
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
      async run(args): Promise<ActionOutcome<{ readonly platform: SocialPlatform; readonly connected: boolean }>> {
        try {
          await ops.connectSocialAccount(args.platform, {
            secret: args.secret,
            ...(args.handle !== undefined ? { handle: args.handle } : {}),
            ...(args.pds !== undefined ? { pds: args.pds } : {}),
            ...(args.fid !== undefined ? { fid: args.fid } : {}),
            ...(args.apiKey !== undefined ? { apiKey: args.apiKey } : {}),
          });
          return { ok: true, data: { platform: args.platform, connected: true } };
        } catch (err) {
          return fail(err, "Check credentials and enabled social bridge via embassy.services, then retry.");
        }
      },
    },
    disconnectSocial: {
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
      async run({
        platform,
        account,
      }): Promise<ActionOutcome<{ readonly platform: SocialPlatform; readonly account: string; readonly disconnected: boolean }>> {
        try {
          await ops.disconnectSocialAccount(platform, account);
          return { ok: true, data: { platform, account, disconnected: true } };
        } catch (err) {
          return fail(err, "Verify account ID and coordinator standing, then retry embassy.disconnectSocial.");
        }
      },
    },
    setSocialGrant: {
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
      async run(args): Promise<ActionOutcome<{ readonly platform: SocialPlatform; readonly account: string; readonly updated: boolean }>> {
        try {
          const { embassy } = await ops.readState();
          const resolvedMembers = args.members.map((m) => resolveWho(embassy, m) ?? m);
          await ops.setSocialGrant({
            platform: args.platform,
            account: args.account,
            ...(args.handle !== undefined ? { handle: args.handle } : {}),
            ...(args.name !== undefined ? { name: args.name } : {}),
            members: resolvedMembers,
            roles: args.roles,
          });
          return { ok: true, data: { platform: args.platform, account: args.account, updated: true } };
        } catch (err) {
          return fail(err, "Check coordinator standing and member identifiers, then retry embassy.setSocialGrant.");
        }
      },
    },
    saveSocialEntity: {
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
      async run(args): Promise<ActionOutcome<{ readonly key: string }>> {
        try {
          const key = await ops.saveSocialEntity(args);
          return { ok: true, data: { key } };
        } catch (err) {
          return fail(err, "Check entity name and account uniqueness, then retry embassy.saveSocialEntity.");
        }
      },
    },
    removeSocialEntity: {
      doc: "Remove a social entity by key (coordinators only).",
      effect: "write",
      args: s.object({
        key: s.doc(s.text(256), "Social entity key"),
      }),
      ret: s.object({
        key: s.string(),
        removed: s.boolean(),
      }),
      async run({ key }): Promise<ActionOutcome<{ readonly key: string; readonly removed: boolean }>> {
        try {
          await ops.removeSocialEntity(key);
          return { ok: true, data: { key, removed: true } };
        } catch (err) {
          return fail(err, "Verify entity key and coordinator standing, then retry embassy.removeSocialEntity.");
        }
      },
    },
  });
}

export type EmbassyCommands = ReturnType<typeof embassyCommands>;
