import {
  type ActionError,
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  type CommandConfirm,
  type CommandEffect,
  type CommandEnv,
  defineCommands,
  type Infer,
  isCreatorDid,
  type NextStepResolver,
  recordCodeMap,
  resolveRecordSlug,
  type Schema,
  s,
  shortCodeOfId,
} from "@pol/app-kit";
import {
  FROM,
  NO_EVENT,
  NOT_IN_OFFICE,
  SERVICE_MISSING,
  type SolaAccount,
  type SolaAccountRow,
  type SolaBoard,
  type SolaBoardEvent,
  type SolaCity,
  type SolaDrift,
  type SolaEvent,
  type SolaFollow,
  type SolaGroupRef,
  type SolaLayer,
  type SolaRemote,
  type SolaRule,
  SPACE_FIRST,
} from "./model.ts";
import { type Group, type MemberGroup, type Peeked, pullState } from "./pull.ts";

export interface SolaCommandOps {
  readLayer(): Promise<SolaLayer>;
  readBoard(): Promise<SolaBoard>;
  save(group: string, on: boolean): Promise<void>;
  choose(id: string, send: boolean): Promise<void>;
  setRule(c: SolaCity, patch: Partial<Pick<SolaRule, "policy" | "kind" | "venues" | "names">>): Promise<void>;
  pick(e: SolaEvent, on: boolean, extra?: { readonly venue?: string; readonly kind?: string }): Promise<void>;
  bindGroup(c: SolaCity, group: SolaGroupRef, account: SolaAccount | null, via: string): Promise<void>;
  unbindGroup(c: SolaCity): Promise<void>;
  follow(c: SolaCity, group: SolaGroupRef, on: boolean): Promise<void>;
  unfollow(c: SolaCity, f: SolaFollow): Promise<void>;
  skip(c: SolaCity, ids: readonly string[]): Promise<void>;
  take(c: SolaCity, list: readonly SolaRemote[], enrich?: boolean): Promise<void>;
  follow2(c: SolaCity, fixes: readonly (readonly [SolaEvent, SolaDrift])[]): Promise<void>;
  autoOn(
    c: SolaCity,
    f: SolaFollow,
    settings: { readonly since: string; readonly tags: readonly string[]; readonly weekly: boolean },
  ): Promise<void>;
  autoOff(c: SolaCity, f: SolaFollow): Promise<void>;
  resolveWho?(c: SolaCity, raw: string): Promise<string | undefined>;
  linkAccount(c: SolaCity, a: SolaAccountRow, who: string): Promise<void>;
  unlinkAccount(c: SolaCity, a: SolaAccountRow): Promise<void>;
  connectWallet(c: SolaCity): Promise<{ readonly account: SolaAccount | null }>;
  requestCode(c: SolaCity, email: string): Promise<void>;
  login(c: SolaCity, email: string, code: string): Promise<{ readonly account: SolaAccount | null }>;
  logout(c: SolaCity): Promise<void>;
  retry(e: SolaEvent, novenue?: boolean): Promise<void>;
  pull(
    c: SolaCity,
    group: string,
    between?: { readonly from: number; readonly to: number },
    tags?: readonly string[],
  ): Promise<readonly SolaRemote[]>;
  peek(c: SolaCity, id: string): Promise<Peeked | null>;
  group(c: SolaCity, id: string): Promise<Group | null>;
  searchGroups(c: SolaCity, query: string): Promise<readonly Group[]>;
  accountGroups(c: SolaCity, account: { readonly id?: string; readonly name?: string } | null): Promise<readonly MemberGroup[]>;
}

const SID = /^[\w.:-]{1,80}$/;
const DID_PATTERN = /^did:[a-z0-9]+:[A-Za-z0-9._:%-]+$/i;
const isValidLinkDid = (value: string): boolean => isCreatorDid(value) || DID_PATTERN.test(value);
const REVIEWERS_ONLY = "Only coordinators and curators can do this.";
const COORDINATORS_ONLY = "Only coordinators can connect Social Layer.";
const BAD_GROUP = "Check the Social Layer group link and enter it again.";
const BAD_EVENT_ID = "Check the Social Layer event ID and enter it again.";
const BAD_DATE = "Enter a start date first.";

const groupOutputSchema = s.object({
  id: s.string(),
  name: s.string(),
  nickname: s.string(),
  image: s.string(),
  publish: s.oneOf("everyone", "member", "manager"),
  approval: s.boolean(),
  count: s.optional(s.int()),
  timezone: s.string(),
  venues: s.array(s.object({ id: s.string(), name: s.string() })),
  tags: s.array(s.string()),
});

const memberGroupOutputSchema = s.object({
  id: s.string(),
  name: s.string(),
  nickname: s.string(),
  image: s.string(),
  publish: s.oneOf("everyone", "member", "manager"),
  approval: s.boolean(),
  count: s.optional(s.int()),
  timezone: s.string(),
  venues: s.array(s.object({ id: s.string(), name: s.string() })),
  tags: s.array(s.string()),
  role: s.string(),
});

const remoteEventOutputSchema = s.object({
  id: s.string(),
  title: s.string(),
  about: s.string(),
  start: s.int(),
  end: s.optional(s.int()),
  tz: s.string(),
  place: s.string(),
  venueId: s.optional(s.string()),
  url: s.string(),
  external: s.string(),
  host: s.string(),
  groupId: s.string(),
  groupName: s.string(),
  groupNickname: s.string(),
  series: s.string(),
  cancelled: s.boolean(),
  image: s.string(),
  plan: s.optional(s.int()),
  hosts: s.array(
    s.object({
      id: s.string(),
      name: s.string(),
      image: s.string(),
      url: s.string(),
      own: s.optional(s.boolean()),
    }),
  ),
  tags: s.optional(s.array(s.string())),
  full: s.boolean(),
});

const hostSchema = s.object({
  id: s.string(80),
  name: s.string(120),
  image: s.string(500),
  url: s.string(500),
  own: s.optional(s.boolean()),
});

const remoteEventSchema = s.object({
  id: s.text(80),
  title: s.string(120),
  about: s.optional(s.string(4000)),
  start: s.int(),
  end: s.optional(s.int()),
  tz: s.optional(s.string(64)),
  place: s.optional(s.string(200)),
  venueId: s.optional(s.string(80)),
  url: s.optional(s.string(500)),
  external: s.optional(s.string(500)),
  host: s.optional(s.string(120)),
  groupId: s.optional(s.string(80)),
  groupName: s.optional(s.string(120)),
  groupNickname: s.optional(s.string(120)),
  series: s.optional(s.string(80)),
  cancelled: s.optional(s.boolean()),
  image: s.optional(s.string(500)),
  plan: s.optional(s.int()),
  hosts: s.optional(s.array(hostSchema, 8)),
  tags: s.optional(s.array(s.string(60), 8)),
  full: s.optional(s.boolean()),
});

const driftFixSchema = s.object({
  event: s.text(600),
  title: s.optional(s.string(120)),
  start: s.optional(s.int()),
  end: s.optional(s.int()),
  clearEnd: s.optional(s.boolean()),
  place: s.optional(s.string(200)),
  tz: s.optional(s.string(64)),
  plan: s.optional(s.int()),
  clearPlan: s.optional(s.boolean()),
  image: s.optional(s.string(500)),
  srcHosts: s.optional(s.array(hostSchema, 8)),
  cancelled: s.optional(s.boolean()),
  restore: s.optional(s.boolean()),
});

function cityOf(layer: SolaLayer): SolaCity | undefined {
  return layer.city ? { id: layer.city.id, name: layer.city.name } : undefined;
}

function noCityError(): ErrOutcome {
  return {
    ok: false,
    error: {
      code: "not_found",
      retryable: false,
      messageKey: "No city is selected on this device.",
      nextStep: "Pass --city <did-or-url> or join a city before running Social Layer commands.",
    },
  };
}

function eventNotFound(field = "event", nextStep = "Run sola.list to inspect available event IDs and short codes."): ErrOutcome {
  return {
    ok: false,
    error: { code: "not_found", field, retryable: false, messageKey: NO_EVENT, nextStep },
  };
}

function eventCodeMap(layer: SolaLayer): ReadonlyMap<string, string> {
  return recordCodeMap(layer.events.keys());
}

function resolveEvent(layer: SolaLayer, rawEvent: string): SolaEvent | undefined {
  const trimmed = rawEvent.trim();
  if (trimmed === "") return undefined;
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {}
  const direct = layer.events.get(decoded) ?? layer.events.get(trimmed);
  if (direct) return direct;
  const codes = eventCodeMap(layer);
  return resolveRecordSlug(
    decoded,
    layer.events.values(),
    (e) => e.id,
    (e) => e.title,
    codes,
  );
}

function resolveBoardEvent(
  events: readonly SolaBoardEvent[],
  codes: ReadonlyMap<string, string>,
  rawEvent: string,
): SolaBoardEvent | undefined {
  const trimmed = rawEvent.trim();
  if (trimmed === "") return undefined;
  let decoded = trimmed;
  try {
    decoded = decodeURIComponent(trimmed);
  } catch {}
  const direct = events.find((e) => e.id === decoded || e.id === trimmed);
  if (direct) return direct;
  return resolveRecordSlug(
    decoded,
    events,
    (e) => e.id,
    (e) => e.title,
    codes,
  );
}

function serializeGroup(g: Group) {
  return {
    id: g.id,
    name: g.name,
    nickname: g.nickname,
    image: g.image,
    publish: g.publish,
    approval: g.approval,
    ...(g.count !== null ? { count: g.count } : {}),
    timezone: g.timezone,
    venues: g.venues.map((v) => ({ id: v.id, name: v.name })),
    tags: [...(g.tags ?? [])],
  };
}

function serializeRemote(x: SolaRemote) {
  return {
    id: x.id,
    title: x.title,
    about: x.about,
    start: x.start,
    ...(x.end !== null ? { end: x.end } : {}),
    tz: x.tz,
    place: x.place,
    ...(x.venueId !== undefined ? { venueId: x.venueId } : {}),
    url: x.url,
    external: x.external,
    host: x.host,
    groupId: x.group.id,
    groupName: x.group.name,
    groupNickname: x.group.nickname,
    series: x.series,
    cancelled: x.cancelled,
    image: x.image,
    ...(x.plan !== null ? { plan: x.plan } : {}),
    hosts: x.hosts,
    ...(x.tags && x.tags.length > 0 ? { tags: [...x.tags] } : {}),
    full: x.full,
  };
}

function toSolaRemote(arg: Infer<typeof remoteEventSchema>): SolaRemote {
  return {
    id: arg.id,
    title: arg.title,
    about: arg.about ?? "",
    start: arg.start,
    end: arg.end ?? null,
    tz: arg.tz ?? "UTC",
    place: arg.place ?? "",
    ...(arg.venueId !== undefined ? { venueId: arg.venueId } : {}),
    url: arg.url ?? "",
    external: arg.external ?? "",
    host: arg.host ?? "",
    group: {
      id: arg.groupId ?? "",
      name: arg.groupName ?? arg.groupId ?? "",
      nickname: arg.groupNickname ?? arg.groupName ?? arg.groupId ?? "",
    },
    series: arg.series ?? "",
    cancelled: arg.cancelled === true,
    image: arg.image ?? "",
    plan: arg.plan ?? null,
    hosts: arg.hosts ?? [],
    ...(arg.tags && arg.tags.length > 0 ? { tags: [...arg.tags] } : {}),
    full: arg.full === true,
  };
}

function mapSolaError(err: unknown, fallbackNextStep: string): ErrOutcome {
  if (err instanceof Error) {
    const msg = err.message;
    const known: readonly (readonly [string, ActionErrorCode, string, string | undefined])[] = [
      [NOT_IN_OFFICE, "forbidden", "Sign in as a city coordinator or curator before changing Social Layer settings.", undefined],
      [REVIEWERS_ONLY, "forbidden", "Sign in as a city coordinator or curator before running this Social Layer action.", undefined],
      [COORDINATORS_ONLY, "forbidden", "Sign in as a city coordinator before connecting or binding Social Layer.", undefined],
      [SERVICE_MISSING, "unavailable", "Enable svc.sola on the city host before calling Social Layer outbox or pull commands.", undefined],
      [SPACE_FIRST, "conflict", "Approve the event's space booking first, then retry sola.retry.", "event"],
      [NO_EVENT, "not_found", "Run sola.list to inspect available event IDs and short codes.", "event"],
      [BAD_GROUP, "invalid", "Pass a valid Social Layer group ID or handle in --group.", "group"],
      [BAD_DATE, "invalid", "Pass --since YYYY-MM-DD when enabling automatic import.", "since"],
    ];
    for (const [text, code, nextStep, field] of known) {
      if (msg === text) {
        return {
          ok: false,
          error: {
            code,
            ...(field !== undefined ? { field } : {}),
            retryable: false,
            messageKey: text,
            nextStep,
          },
        };
      }
    }
  }
  const base = actionErrorOf(err);
  return { ok: false, error: { ...base, nextStep: base.nextStep ?? fallbackNextStep } };
}

type ErrOutcome = Readonly<{ readonly ok: false; readonly error: ActionError }>;

function cmd<A = Record<never, never>, R = never>(spec: {
  readonly doc: string;
  readonly effect: CommandEffect;
  readonly args?: Schema<A>;
  readonly ret?: Schema<unknown>;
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

const LIMIT_ARG = s.optional(s.doc(s.int(), "Maximum number of items to return"));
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

export const settingsCommands = ["status", "setAuto", "setRule"] as const satisfies readonly (keyof ReturnType<typeof solaCommands>)[];

export function solaCommands(ops: SolaCommandOps) {
  const guard = async <T>(nextStep: string, fn: () => Promise<ActionOutcome<T>>): Promise<ActionOutcome<T>> => {
    try {
      return await fn();
    } catch (err) {
      return mapSolaError(err, nextStep);
    }
  };

  const withCity = <T>(nextStep: string, fn: (city: SolaCity, layer: SolaLayer) => Promise<ActionOutcome<T>>): Promise<ActionOutcome<T>> =>
    guard(nextStep, async () => {
      const layer = await ops.readLayer();
      const city = cityOf(layer);
      return city ? fn(city, layer) : noCityError();
    });

  const defs = {
    status: cmd({
      doc: "Read Social Layer group binding, posting rule, follows, skips, and outbox status from local state.",
      effect: "read",
      ret: s.object({
        city: s.optional(s.object({ id: s.string(), name: s.string() })),
        me: s.string(),
        reviewer: s.boolean(),
        coordinator: s.boolean(),
        served: s.boolean(),
        bind: s.optional(
          s.object({
            groupId: s.string(),
            groupName: s.string(),
            groupNickname: s.string(),
            via: s.string(),
            account: s.optional(s.object({ id: s.string(), name: s.string() })),
          }),
        ),
        rule: s.object({
          policy: s.oneOf("auto", "pick", "off"),
          kind: s.string(),
          venuesCount: s.int(),
        }),
        followsCount: s.int(),
        skipsCount: s.int(),
        accountsCount: s.int(),
        board: s.object({
          may: s.boolean(),
          served: s.boolean(),
          group: s.string(),
          on: s.boolean(),
          upcomingCount: s.int(),
        }),
        outbox: s.optional(
          s.object({
            on: s.boolean(),
            broken: s.boolean(),
            host: s.string(),
            account: s.optional(s.object({ id: s.string(), name: s.string(), address: s.optional(s.string()) })),
            sentCount: s.int(),
            failedCount: s.int(),
            queuedCount: s.int(),
          }),
        ),
      }),
      nextStep: "Check local device storage and retry sola.status.",
      async run() {
        const [layer, board] = await Promise.all([ops.readLayer(), ops.readBoard()]);
        const sentEntries = Object.values(layer.status?.events ?? {});
        return {
          ok: true,
          data: {
            ...(layer.city ? { city: layer.city } : {}),
            me: layer.me,
            reviewer: layer.reviewer,
            coordinator: layer.coordinator,
            served: layer.served,
            ...(layer.bind
              ? {
                  bind: {
                    groupId: layer.bind.group.id,
                    groupName: layer.bind.group.name,
                    groupNickname: layer.bind.group.nickname,
                    via: layer.bind.via,
                    ...(layer.bind.account ? { account: layer.bind.account } : {}),
                  },
                }
              : {}),
            rule: {
              policy: layer.rule.policy,
              kind: layer.rule.kind,
              venuesCount: Object.keys(layer.rule.venues).length,
            },
            followsCount: layer.follows.length,
            skipsCount: layer.skips.size,
            accountsCount: layer.accounts.length,
            board: {
              may: board.may,
              served: board.served,
              group: board.read?.group ?? "",
              on: board.read?.on ?? false,
              upcomingCount: board.read?.events.length ?? 0,
            },
            ...(layer.status
              ? {
                  outbox: {
                    on: layer.status.on,
                    broken: layer.status.broken,
                    host: layer.status.host,
                    ...(layer.status.account ? { account: layer.status.account } : {}),
                    sentCount: sentEntries.filter((x) => x.state === "sent").length,
                    failedCount: sentEntries.filter((x) => x.state === "failed").length,
                    queuedCount: sentEntries.filter((x) => x.state === "queued" || x.state === "pending").length,
                  },
                }
              : {}),
          },
        };
      },
    }),
    list: cmd({
      doc: "List city events alongside their Social Layer import and outbox send status from local state.",
      effect: "read",
      args: s.object({
        filter: s.optional(s.doc(s.oneOf("all", "outgoing", "imported", "failed", "sent", "queued"), "Filter events by sync status")),
        limit: s.optional(s.doc(s.int(), "Maximum number of events to return")),
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        city: s.optional(s.object({ id: s.string(), name: s.string() })),
        total: s.int(),
        events: s.array(
          s.object({
            id: s.string(),
            code: s.string(),
            title: s.string(),
            start: s.int(),
            end: s.optional(s.int()),
            tz: s.string(),
            place: s.string(),
            scope: s.oneOf("public", "polis", "link"),
            review: s.string(),
            state: s.oneOf("upcoming", "cancelled"),
            imported: s.boolean(),
            sourceId: s.optional(s.string()),
            sendState: s.optional(s.string()),
            sendUrl: s.optional(s.string()),
            sendError: s.optional(s.string()),
            hostPick: s.optional(s.boolean()),
            cityPick: s.optional(s.boolean()),
          }),
        ),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry sola.list.",
      async run(args) {
        const layer = await ops.readLayer();
        const codes = eventCodeMap(layer);
        const filter = args.filter ?? "all";
        let items = [...layer.events.values()]
          .sort((a, b) => a.start - b.start || (a.id < b.id ? -1 : 1))
          .map((e) => {
            const sent = layer.status?.events[e.id];
            const picks = layer.picks.get(e.id);
            return {
              id: e.id,
              code: codes.get(e.id) ?? shortCodeOfId(e.id, codes),
              title: e.title,
              start: e.start,
              ...(e.end !== null ? { end: e.end } : {}),
              tz: e.tz,
              place: e.place,
              scope: e.scope,
              review: e.review,
              state: e.state,
              imported: e.src?.from === FROM,
              ...(e.src?.id ? { sourceId: e.src.id } : {}),
              ...(sent ? { sendState: sent.state } : {}),
              ...(sent?.url ? { sendUrl: sent.url } : {}),
              ...(sent?.said ? { sendError: sent.said } : {}),
              ...(picks && picks.host !== null ? { hostPick: picks.host } : {}),
              ...(picks && picks.city !== null ? { cityPick: picks.city } : {}),
            };
          });

        if (filter === "outgoing") items = items.filter((e) => !e.imported && e.state !== "cancelled");
        else if (filter === "imported") items = items.filter((e) => e.imported);
        else if (filter === "failed") items = items.filter((e) => e.sendState === "failed");
        else if (filter === "sent") items = items.filter((e) => e.sendState === "sent");
        else if (filter === "queued") items = items.filter((e) => e.sendState === "queued" || e.sendState === "pending");

        const total = items.length;
        const page = paginateItems(items, args.limit, args.cursor, (e) => e.id);
        return {
          ok: true,
          data: {
            ...(layer.city ? { city: layer.city } : {}),
            total,
            events: page.items,
            ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
          },
        };
      },
    }),
    pull: cmd({
      doc: "Pull events from a Social Layer group via svc.sola, classify pull states, and optionally import open events.",
      effect: "write",
      args: s.object({
        group: s.doc(s.text(80), "Social Layer group ID or handle"),
        from: s.optional(s.doc(s.int(), "Optional window start timestamp in milliseconds")),
        to: s.optional(s.doc(s.int(), "Optional window end timestamp in milliseconds")),
        import: s.optional(s.doc(s.boolean(), "When true, immediately import all open pulled events")),
      }),
      ret: s.object({
        group: s.string(),
        count: s.int(),
        openCount: s.int(),
        importedCount: s.int(),
        events: s.array(
          s.object({
            id: s.string(),
            title: s.string(),
            start: s.int(),
            end: s.optional(s.int()),
            tz: s.string(),
            place: s.string(),
            url: s.string(),
            cancelled: s.boolean(),
            pullState: s.oneOf("taken", "ours", "cancelled", "skipped", "open"),
          }),
        ),
      }),
      errs: {
        invalid: "Invalid Social Layer group ID.",
        unavailable: "This server doesn't have Social Layer Outbox turned on.",
      },
      run: (args) =>
        withCity("Verify svc.sola is enabled and the group ID is valid, then retry sola.pull.", async (city, layer) => {
          const between = args.from !== undefined && args.to !== undefined ? { from: args.from, to: args.to } : undefined;
          const pulled = await ops.pull(city, args.group.trim(), between);
          const taken = new Map<string, SolaEvent>();
          for (const e of layer.events.values()) {
            if (e.src?.from === FROM && e.src.id) taken.set(e.src.id, e);
          }
          const ctx = {
            taken,
            ours: (x: SolaRemote) => Boolean(layer.bind?.via && x.external.startsWith(layer.bind.via)),
            skips: layer.skips,
          };
          const classified = pulled.map((x) => ({ remote: x, state: pullState(x, ctx) }));
          const openEvents = classified.filter((x) => x.state === "open").map((x) => x.remote);
          let importedCount = 0;
          if (args.import === true && openEvents.length > 0) {
            await ops.take(city, openEvents);
            importedCount = openEvents.length;
          }
          return {
            ok: true,
            data: {
              group: args.group.trim(),
              count: pulled.length,
              openCount: openEvents.length,
              importedCount,
              events: classified.map(({ remote: x, state }) => ({
                id: x.id,
                title: x.title,
                start: x.start,
                ...(x.end !== null ? { end: x.end } : {}),
                tz: x.tz,
                place: x.place,
                url: x.url,
                cancelled: x.cancelled,
                pullState: state,
              })),
            },
          };
        }),
    }),
    bind: cmd({
      doc: "Bind or unbind the city's target Social Layer group (coordinators only).",
      effect: "write",
      args: s.object({
        group: s.optional(s.doc(s.string(80), "Social Layer group ID (required when on is true)")),
        name: s.optional(s.doc(s.string(120), "Group slug name")),
        nickname: s.optional(s.doc(s.string(120), "Group display name")),
        on: s.optional(s.doc(s.boolean(), "True to bind (default), false to unbind")),
        accountId: s.optional(s.doc(s.string(80), "Optional Social Layer account ID")),
        accountName: s.optional(s.doc(s.string(120), "Optional Social Layer account name")),
        via: s.optional(s.doc(s.string(256), "Optional city origin URL for backlinks")),
      }),
      ret: s.object({
        bound: s.boolean(),
        groupId: s.string(),
      }),
      errs: {
        invalid: "Group ID is required when binding.",
        forbidden: "Only coordinators can connect Social Layer.",
      },
      run: (args) =>
        withCity("Verify coordinator permissions and retry sola.bind.", async (city, layer) => {
          if (args.on === false) {
            await ops.unbindGroup(city);
            return { ok: true, data: { bound: false, groupId: layer.bind?.group.id ?? "" } };
          }
          const gid = args.group?.trim() ?? "";
          if (gid === "") {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "group",
                retryable: false,
                messageKey: BAD_GROUP,
                nextStep: "Pass --group <sola-group-id> or pass --on false to unbind.",
              },
            };
          }
          const group: SolaGroupRef = {
            id: gid,
            name: args.name?.trim() || gid,
            nickname: args.nickname?.trim() || args.name?.trim() || gid,
          };
          const account: SolaAccount | null =
            args.accountId !== undefined && args.accountId.trim() !== ""
              ? { id: args.accountId.trim(), name: args.accountName?.trim() ?? "" }
              : null;
          await ops.bindGroup(city, group, account, args.via ?? "");
          return { ok: true, data: { bound: true, groupId: gid } };
        }),
    }),
    saveBoard: cmd({
      doc: "Save the simplified Social Layer board group and on/off switch (coordinators and curators).",
      effect: "write",
      args: s.object({
        group: s.doc(s.string(120), "Group name or ID to post to"),
        on: s.doc(s.boolean(), "Enable or disable posting"),
      }),
      ret: s.object({
        group: s.string(),
        on: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators and curators can choose what's posted.",
      },
      run: (args) =>
        guard("Verify coordinator or curator permissions and retry sola.saveBoard.", async () => {
          await ops.readBoard();
          await ops.save(args.group, args.on);
          return { ok: true, data: { group: args.group.trim(), on: args.on } };
        }),
    }),
    choose: cmd({
      doc: "Toggle whether an upcoming city event is chosen for Social Layer posting (coordinators and curators).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        send: s.doc(s.boolean(), "True to post this event, false to skip"),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        send: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators and curators can choose what's posted.",
        not_found: "Can't find this event.",
      },
      run: (args) =>
        guard("Verify permissions and event ID via sola.list, then retry sola.choose.", async () => {
          const [layer, board] = await Promise.all([ops.readLayer(), ops.readBoard()]);
          if (!board.may) {
            return {
              ok: false,
              error: {
                code: "forbidden",
                retryable: false,
                messageKey: NOT_IN_OFFICE,
                nextStep: "Sign in as a city coordinator or curator before changing Social Layer settings.",
              },
            };
          }
          const resolvedLayer = resolveEvent(layer, args.event);
          const boardEvents = board.read?.events ?? [];
          const boardCodes = recordCodeMap(boardEvents.map((e) => e.id));
          const id = resolvedLayer?.id ?? resolveBoardEvent(boardEvents, boardCodes, args.event)?.id;
          if (!id) return eventNotFound();
          await ops.choose(id, args.send);
          const codes = eventCodeMap(layer);
          return {
            ok: true,
            data: { eventId: id, eventCode: codes.get(id) ?? boardCodes.get(id) ?? shortCodeOfId(id, codes), send: args.send },
          };
        }),
    }),
    setRule: cmd({
      doc: "Update the city's Social Layer posting policy, default event kind, and venue mappings (reviewers only).",
      effect: "write",
      args: s.object({
        policy: s.optional(s.doc(s.oneOf("auto", "pick", "off"), "Posting policy: auto, pick, or off")),
        kind: s.optional(s.doc(s.string(40), "Default Social Layer event kind")),
        venues: s.optional(s.doc(s.record(s.string(80)), "Map of city place/space keys to Social Layer venue IDs")),
        names: s.optional(s.doc(s.record(s.string(120)), "Map of Social Layer venue IDs to display names")),
      }),
      ret: s.object({
        policy: s.oneOf("auto", "pick", "off"),
        kind: s.string(),
        venuesCount: s.int(),
      }),
      errs: {
        forbidden: "Only coordinators and curators can update Social Layer rules.",
      },
      run: (args) =>
        withCity("Verify reviewer permissions and retry sola.setRule.", async (city) => {
          await ops.setRule(city, {
            ...(args.policy !== undefined ? { policy: args.policy } : {}),
            ...(args.kind !== undefined ? { kind: args.kind } : {}),
            ...(args.venues !== undefined ? { venues: args.venues } : {}),
            ...(args.names !== undefined ? { names: args.names } : {}),
          });
          const next = await ops.readLayer();
          return {
            ok: true,
            data: { policy: next.rule.policy, kind: next.rule.kind, venuesCount: Object.keys(next.rule.venues).length },
          };
        }),
    }),
    pick: cmd({
      doc: "Set per-event Social Layer posting toggle and optional venue or kind override.",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        send: s.doc(s.boolean(), "True to send this event to Social Layer, false to hold back"),
        venue: s.optional(s.doc(s.string(80), "Optional Social Layer venue ID override")),
        kind: s.optional(s.doc(s.string(40), "Optional Social Layer event kind override")),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        send: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators, curators, or the event host can change Social Layer posting for this event.",
        not_found: "Can't find this event.",
      },
      run: (args) =>
        guard("Verify event ID via sola.list and retry sola.pick.", async () => {
          const layer = await ops.readLayer();
          const e = resolveEvent(layer, args.event);
          if (!e) return eventNotFound();
          const isReviewer = layer.reviewer && layer.city?.id === e.polis;
          const isHost = layer.me !== "" && layer.me === e.host;
          if (!isReviewer && !isHost) {
            return {
              ok: false,
              error: {
                code: "forbidden",
                retryable: false,
                messageKey: REVIEWERS_ONLY,
                nextStep: "Sign in as a city coordinator, curator, or the event host before running sola.pick.",
              },
            };
          }
          if (!isReviewer && (args.venue !== undefined || args.kind !== undefined)) {
            return {
              ok: false,
              error: {
                code: "forbidden",
                retryable: false,
                messageKey: REVIEWERS_ONLY,
                nextStep: "Only city coordinators and curators can override Social Layer venue or event kind.",
              },
            };
          }
          const extra = {
            ...(args.venue !== undefined ? { venue: args.venue } : {}),
            ...(args.kind !== undefined ? { kind: args.kind } : {}),
          };
          await ops.pick(e, args.send, Object.keys(extra).length > 0 ? extra : undefined);
          const codes = eventCodeMap(layer);
          return { ok: true, data: { eventId: e.id, eventCode: codes.get(e.id) ?? shortCodeOfId(e.id, codes), send: args.send } };
        }),
    }),
    follow: cmd({
      doc: "Follow or unfollow a Social Layer group for importing events (reviewers only).",
      effect: "write",
      args: s.object({
        group: s.doc(s.text(80), "Social Layer group ID"),
        name: s.optional(s.doc(s.string(120), "Group slug name")),
        nickname: s.optional(s.doc(s.string(120), "Group display name")),
        on: s.optional(s.doc(s.boolean(), "True to follow (default), false to unfollow")),
      }),
      ret: s.object({
        groupId: s.string(),
        on: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators and curators can follow groups.",
      },
      run: (args) =>
        withCity("Verify reviewer permissions and retry sola.follow.", async (city, layer) => {
          const gid = args.group.trim();
          const on = args.on ?? true;
          if (!on) {
            const existing = layer.follows.find((f) => f.group.id === gid) ?? {
              group: { id: gid, name: args.name ?? gid, nickname: args.nickname ?? args.name ?? gid },
              on: true,
              tags: [],
              rec: "",
              at: 0,
            };
            await ops.unfollow(city, existing);
            return { ok: true, data: { groupId: gid, on: false } };
          }
          await ops.follow(
            city,
            { id: gid, name: args.name?.trim() || gid, nickname: args.nickname?.trim() || args.name?.trim() || gid },
            true,
          );
          return { ok: true, data: { groupId: gid, on: true } };
        }),
    }),
    skip: cmd({
      doc: "Mark one or more Social Layer remote event IDs as skipped so they are excluded from future imports (reviewers only).",
      effect: "write",
      args: s.object({
        ids: s.doc(s.array(s.text(80), 200), "Social Layer remote event IDs to skip"),
      }),
      ret: s.object({
        skipped: s.int(),
        ids: s.array(s.string()),
      }),
      errs: {
        invalid: "One or more Social Layer remote event IDs are invalid.",
        forbidden: "Only coordinators and curators can skip remote events.",
      },
      run: (args) =>
        withCity("Verify reviewer permissions and remote event IDs, then retry sola.skip.", async (city) => {
          if (args.ids.some((id) => !SID.test(id))) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "ids",
                retryable: false,
                messageKey: BAD_EVENT_ID,
                nextStep: "Pass valid Social Layer remote event IDs matching /^[\\w.:-]{1,80}$/ to sola.skip.",
              },
            };
          }
          await ops.skip(city, args.ids);
          return { ok: true, data: { skipped: args.ids.length, ids: [...args.ids] } };
        }),
    }),
    take: cmd({
      doc: "Import one or more Social Layer remote event records into the city calendar (reviewers only).",
      effect: "write",
      args: s.object({
        events: s.doc(s.array(remoteEventSchema, 100), "Social Layer remote event payloads to import"),
        enrich: s.optional(s.doc(s.boolean(), "When true, fetch full Social Layer event details via svc.sola before importing")),
      }),
      ret: s.object({
        imported: s.int(),
      }),
      errs: {
        invalid: "One or more Social Layer remote event IDs are invalid.",
        forbidden: "Only coordinators and curators can import remote events.",
      },
      run: (args) =>
        withCity("Verify reviewer permissions and retry sola.take.", async (city) => {
          if (args.events.some((x) => !SID.test(x.id))) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "events",
                retryable: false,
                messageKey: BAD_EVENT_ID,
                nextStep: "Pass valid Social Layer remote event IDs matching /^[\\w.:-]{1,80}$/ to sola.take.",
              },
            };
          }
          await ops.take(city, args.events.map(toSolaRemote), args.enrich === true);
          return { ok: true, data: { imported: args.events.length } };
        }),
    }),
    syncDrift: cmd({
      doc: "Apply upstream Social Layer schedule or metadata drift updates onto imported city events (reviewers only).",
      effect: "write",
      args: s.object({
        fixes: s.doc(s.array(driftFixSchema, 100), "List of event IDs/codes with upstream drift fields to apply"),
      }),
      ret: s.object({
        updated: s.int(),
      }),
      errs: {
        forbidden: "Only coordinators and curators who imported the event can apply drift updates.",
        not_found: "Can't find one of the target events.",
      },
      run: (args) =>
        withCity("Verify reviewer permissions and retry sola.syncDrift.", async (city, layer) => {
          const pairs: (readonly [SolaEvent, SolaDrift])[] = [];
          for (const fix of args.fixes) {
            const e = resolveEvent(layer, fix.event);
            if (!e) return eventNotFound("fixes", "Run sola.list --filter imported to inspect imported event IDs and short codes.");
            const d: SolaDrift = {
              ...(fix.title !== undefined ? { title: fix.title } : {}),
              ...(fix.start !== undefined ? { start: fix.start } : {}),
              ...(fix.clearEnd === true ? { end: null } : fix.end !== undefined ? { end: fix.end } : {}),
              ...(fix.place !== undefined ? { place: fix.place } : {}),
              ...(fix.tz !== undefined ? { tz: fix.tz } : {}),
              ...(fix.clearPlan === true ? { plan: null } : fix.plan !== undefined ? { plan: fix.plan } : {}),
              ...(fix.image !== undefined ? { image: fix.image } : {}),
              ...(fix.srcHosts !== undefined ? { srcHosts: fix.srcHosts } : {}),
              ...(fix.cancelled === true ? { cancelled: true } : {}),
              ...(fix.restore === true ? { restore: true } : {}),
            };
            pairs.push([e, d]);
          }
          await ops.follow2(city, pairs);
          return { ok: true, data: { updated: pairs.length } };
        }),
    }),
    setAuto: cmd({
      doc: "Enable or disable automatic scheduled importing for a followed Social Layer group (reviewers only).",
      effect: "write",
      args: s.object({
        group: s.doc(s.text(80), "Social Layer group ID"),
        name: s.optional(s.doc(s.string(120), "Name to use for a new group. Defaults to the group ID.")),
        nickname: s.optional(s.doc(s.string(120), "Display name to use for a new group. Defaults to its name.")),
        on: s.doc(s.boolean(), "True to enable auto-import, false to disable"),
        since: s.optional(s.doc(s.string(16), "Start date YYYY-MM-DD (required when enabling)")),
        tags: s.optional(s.doc(s.array(s.string(60), 8), "Optional tag filters")),
        weekly: s.optional(s.doc(s.boolean(), "Include recurring weekly series (default true)")),
      }),
      ret: s.object({
        groupId: s.string(),
        on: s.boolean(),
      }),
      errs: {
        invalid: "Enter a start date first (YYYY-MM-DD).",
        forbidden: "Only coordinators and curators can configure auto-import.",
      },
      run: (args) =>
        withCity("Pass --since YYYY-MM-DD and verify reviewer permissions, then retry sola.setAuto.", async (city, layer) => {
          const gid = args.group.trim();
          const follow = layer.follows.find((f) => f.group.id === gid) ?? {
            group: { id: gid, name: args.name ?? gid, nickname: args.nickname ?? args.name ?? gid },
            on: true,
            tags: [],
            rec: "",
            at: 0,
          };
          if (!args.on) {
            await ops.autoOff(city, follow);
            return { ok: true, data: { groupId: gid, on: false } };
          }
          await ops.autoOn(city, follow, {
            since: args.since ?? "",
            tags: args.tags ?? [],
            weekly: args.weekly ?? true,
          });
          return { ok: true, data: { groupId: gid, on: true } };
        }),
    }),
    linkAccount: cmd({
      doc: "Link or unlink a Social Layer host account to a city resident identity by DID or @handle (reviewers only).",
      effect: "write",
      args: s.object({
        accountId: s.doc(s.text(80), "Social Layer account ID"),
        who: s.optional(s.doc(s.string(128), "Resident DID or @handle to link (required when unlink is false)")),
        unlink: s.optional(s.doc(s.boolean(), "When true, remove the link")),
      }),
      ret: s.object({
        accountId: s.string(),
        linked: s.boolean(),
        who: s.optional(s.string()),
      }),
      errs: {
        invalid: "Resident DID or @handle is required when linking.",
        forbidden: "Only coordinators and curators can link host accounts.",
      },
      run: (args) =>
        withCity<{ readonly accountId: string; readonly linked: boolean; readonly who?: string }>(
          "Verify reviewer permissions and retry sola.linkAccount.",
          async (city, layer) => {
            const acct = layer.accounts.find((a) => a.id === args.accountId) ?? {
              id: args.accountId,
              name: "",
              image: "",
              url: "",
              n: 0,
              who: "",
            };
            if (args.unlink === true) {
              await ops.unlinkAccount(city, acct);
              return { ok: true, data: { accountId: args.accountId, linked: false } };
            }
            const rawWho = args.who?.trim() ?? "";
            if (rawWho === "") {
              return {
                ok: false,
                error: {
                  code: "invalid",
                  field: "who",
                  retryable: false,
                  messageKey: "Resident DID or @handle is required.",
                  nextStep: "Pass --who <resident-did-or-@handle> or pass --unlink true.",
                },
              };
            }
            const resolved = ops.resolveWho
              ? await ops.resolveWho(city, rawWho)
              : isValidLinkDid(rawWho) && rawWho !== city.id
                ? rawWho
                : undefined;
            if (!resolved || !isValidLinkDid(resolved) || resolved === city.id) {
              return {
                ok: false,
                error: {
                  code: "invalid",
                  field: "who",
                  retryable: false,
                  messageKey: "Enter a valid resident DID or @handle.",
                  nextStep: "Pass an existing resident @handle or valid did:zu:/did:seat: DID in --who.",
                },
              };
            }
            await ops.linkAccount(city, acct, resolved);
            return { ok: true, data: { accountId: args.accountId, linked: true, who: resolved } };
          },
        ),
    }),
    retry: cmd({
      doc: "Retry sending an event to Social Layer via the city outbox (reviewers only).",
      effect: "write",
      args: s.object({
        event: s.doc(s.text(600), "Event ID, slug, or short code"),
        noVenue: s.optional(s.doc(s.boolean(), "Retry without attaching a Social Layer venue ID")),
      }),
      ret: s.object({
        eventId: s.string(),
        eventCode: s.string(),
        retried: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators and curators can retry outbox sends.",
        conflict: "Event cannot be sent until its space booking is approved.",
        unavailable: "This server doesn't have Social Layer Outbox turned on.",
        not_found: "Can't find this event.",
      },
      run: (args) =>
        guard("Verify svc.sola availability and event space standing, then retry sola.retry.", async () => {
          const layer = await ops.readLayer();
          const e = resolveEvent(layer, args.event);
          if (!e) return eventNotFound();
          await ops.retry(e, args.noVenue === true);
          const codes = eventCodeMap(layer);
          return { ok: true, data: { eventId: e.id, eventCode: codes.get(e.id) ?? shortCodeOfId(e.id, codes), retried: true } };
        }),
    }),
    connectWallet: cmd({
      doc: "Create or renew the city's dedicated SIWE machine account on Social Layer (coordinators only).",
      effect: "write",
      ret: s.object({
        account: s.optional(s.object({ id: s.string(), name: s.string(), address: s.optional(s.string()) })),
      }),
      errs: {
        forbidden: "Only coordinators can connect Social Layer.",
        unavailable: "This server doesn't have Social Layer Outbox turned on.",
      },
      run: () =>
        withCity("Verify coordinator permissions and svc.sola availability, then retry sola.connectWallet.", async (city) => {
          const res = await ops.connectWallet(city);
          const data: { readonly account?: SolaAccount } = res.account ? { account: res.account } : {};
          return { ok: true, data };
        }),
    }),
    requestCode: cmd({
      doc: "Request an email verification code from Social Layer for city outbox sign-in (coordinators only).",
      effect: "write",
      args: s.object({
        email: s.doc(s.text(256), "Email address registered on Social Layer"),
      }),
      ret: s.object({
        sent: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators can connect Social Layer.",
        unavailable: "This server doesn't have Social Layer Outbox turned on.",
      },
      run: (args) =>
        withCity("Verify email address and svc.sola availability, then retry sola.requestCode.", async (city) => {
          await ops.requestCode(city, args.email);
          return { ok: true, data: { sent: true } };
        }),
    }),
    login: cmd({
      doc: "Sign the city outbox into Social Layer using an email and verification code (coordinators only).",
      effect: "write",
      args: s.object({
        email: s.doc(s.text(256), "Email address registered on Social Layer"),
        code: s.doc(s.text(32), "Verification code sent to email"),
      }),
      ret: s.object({
        account: s.optional(s.object({ id: s.string(), name: s.string() })),
      }),
      errs: {
        forbidden: "Only coordinators can connect Social Layer.",
        unavailable: "This server doesn't have Social Layer Outbox turned on.",
      },
      run: (args) =>
        withCity("Request a fresh code via sola.requestCode and retry sola.login.", async (city) => {
          const res = await ops.login(city, args.email, args.code);
          const data: { readonly account?: SolaAccount } = res.account ? { account: res.account } : {};
          return { ok: true, data };
        }),
    }),
    logout: cmd({
      doc: "Sign the city outbox out of Social Layer and clear its host session token (coordinators only).",
      effect: "write",
      ret: s.object({
        loggedOut: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators can connect Social Layer.",
        unavailable: "This server doesn't have Social Layer Outbox turned on.",
      },
      run: () =>
        withCity("Verify coordinator permissions and retry sola.logout.", async (city) => {
          await ops.logout(city);
          return { ok: true, data: { loggedOut: true } };
        }),
    }),
    group: cmd({
      doc: "Look up a Social Layer group's details, venues, and tags via svc.sola.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(80), "Social Layer group ID or handle"),
      }),
      ret: s.object({
        group: s.optional(groupOutputSchema),
      }),
      errs: {
        invalid: "Invalid Social Layer group ID.",
        unavailable: "This server doesn't have Social Layer Outbox turned on.",
      },
      run: (args) =>
        withCity("Verify svc.sola availability and group ID, then retry sola.group.", async (city) => {
          const id = args.id.trim();
          if (!SID.test(id)) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "id",
                retryable: false,
                messageKey: BAD_GROUP,
                nextStep: "Pass a valid Social Layer group ID or handle in --id.",
              },
            };
          }
          const g = await ops.group(city, id);
          const data: { readonly group?: ReturnType<typeof serializeGroup> } = g ? { group: serializeGroup(g) } : {};
          return { ok: true, data };
        }),
    }),
    searchGroups: cmd({
      doc: "Search Social Layer groups by keyword or handle via svc.sola.",
      effect: "read",
      args: s.object({
        query: s.doc(s.text(120), "Search keyword or group handle"),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        groups: s.array(groupOutputSchema),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        unavailable: "This server doesn't have Social Layer Outbox turned on.",
      },
      run: (args) =>
        withCity("Verify svc.sola availability and retry sola.searchGroups.", async (city) => {
          const groups = (await ops.searchGroups(city, args.query.trim())).map(serializeGroup);
          const page = paginateItems(groups, args.limit, args.cursor, (g) => g.id);
          return {
            ok: true,
            data: {
              groups: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    accountGroups: cmd({
      doc: "List Social Layer groups that a Social Layer account belongs to via svc.sola.",
      effect: "read",
      args: s.object({
        id: s.optional(s.doc(s.string(80), "Social Layer account ID")),
        name: s.optional(s.doc(s.string(120), "Social Layer account handle")),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        groups: s.array(memberGroupOutputSchema),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        unavailable: "This server doesn't have Social Layer Outbox turned on.",
      },
      run: (args) =>
        withCity("Verify svc.sola availability and retry sola.accountGroups.", async (city) => {
          const id = args.id?.trim() ?? "";
          const name = args.name?.trim() ?? "";
          if (id === "" && name === "") return { ok: true, data: { groups: [] } };
          const groups = await ops.accountGroups(city, {
            ...(id !== "" ? { id } : {}),
            ...(name !== "" ? { name } : {}),
          });
          const mapped = groups.map((g) => ({ ...serializeGroup(g), role: g.role }));
          const page = paginateItems(mapped, args.limit, args.cursor, (g) => g.id);
          return {
            ok: true,
            data: {
              groups: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
    peek: cmd({
      doc: "Fetch full details for a single Social Layer event by ID via svc.sola.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(80), "Social Layer event ID"),
      }),
      ret: s.object({
        event: s.optional(remoteEventOutputSchema),
        gone: s.optional(s.boolean()),
      }),
      errs: {
        invalid: "Invalid Social Layer event ID.",
        unavailable: "This server doesn't have Social Layer Outbox turned on.",
      },
      run: (args) =>
        withCity("Verify svc.sola availability and event ID, then retry sola.peek.", async (city) => {
          const id = args.id.trim();
          if (!SID.test(id)) {
            return {
              ok: false,
              error: {
                code: "invalid",
                field: "id",
                retryable: false,
                messageKey: BAD_EVENT_ID,
                nextStep: "Pass a valid Social Layer event ID in --id.",
              },
            };
          }
          const got = await ops.peek(city, id);
          const data: { readonly event?: ReturnType<typeof serializeRemote>; readonly gone?: boolean } = !got
            ? {}
            : "gone" in got
              ? { gone: true }
              : { event: serializeRemote(got) };
          return { ok: true, data };
        }),
    }),
    remoteEvents: cmd({
      doc: "Read remote Social Layer events for a group via svc.sola without writing to local state.",
      effect: "read",
      args: s.object({
        group: s.doc(s.text(80), "Social Layer group ID or handle"),
        from: s.optional(s.doc(s.int(), "Optional window start timestamp in milliseconds")),
        to: s.optional(s.doc(s.int(), "Optional window end timestamp in milliseconds")),
        tags: s.optional(s.doc(s.array(s.string(60), 8), "Optional tag filters")),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        events: s.array(remoteEventOutputSchema),
        nextCursor: s.optional(s.string()),
      }),
      errs: {
        invalid: "Invalid Social Layer group ID.",
        unavailable: "This server doesn't have Social Layer Outbox turned on.",
      },
      run: (args) =>
        withCity("Verify svc.sola availability and group ID, then retry sola.remoteEvents.", async (city) => {
          const between = args.from !== undefined && args.to !== undefined ? { from: args.from, to: args.to } : undefined;
          const events = (await ops.pull(city, args.group.trim(), between, args.tags)).map(serializeRemote);
          const page = paginateItems(events, args.limit, args.cursor, (e) => e.id);
          return {
            ok: true,
            data: {
              events: page.items,
              ...(page.nextCursor !== undefined ? { nextCursor: page.nextCursor } : {}),
            },
          };
        }),
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type SolaCommands = ReturnType<typeof solaCommands>;
