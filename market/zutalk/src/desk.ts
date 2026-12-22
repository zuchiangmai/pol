import {
  type AppContext,
  ARCHIVE_TEXT_LIMIT,
  cell,
  type DomainCalendarSnap,
  dayBounds,
  deriveKept,
  domainCalendarOf,
  domainCalendarReady,
  type Item,
  keepFields,
  localReady,
  newKey,
  type PAGE_SERVICES,
  type RecordType,
  refusal,
  resolveCityDid,
  resolveServiceReadiness,
  v02FromHeld,
} from "@pol/app-kit";
import { type SaveToArchiveInput, zutalkCommands } from "./commands.ts";
import {
  DEFAULT_ASYNC_MICROS_PER_SECOND,
  DEFAULT_MICROS_PER_SECOND,
  DEFAULT_RESIDENT_MONTHLY_MICROS,
  type ZutalkDesk,
  type ZutalkEvent,
  type ZutalkGrant,
  type ZutalkGrantPurse,
  type ZutalkLiveQuota,
  type ZutalkMine,
  type ZutalkModel,
  type ZutalkOverview,
  type ZutalkRecipientUsage,
} from "./model.ts";
import type { GrantBody } from "./records.ts";
import { buildArchiveDemosHref, formatZutalkTokens } from "./transcript-archive.ts";
import { zutalkEvents, zutalkEventsUnit, zutalkUnit } from "./units.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], "svc.zutalk" | "domain.services" | "domain.events" | "commandBus">;

const DAY_MS = 86_400_000;

const EMPTY_MINE: ZutalkMine = {
  cents: 0,
  count: 0,
  until: 0,
};

const EMPTY_DESK: ZutalkDesk = {
  loaded: false,
  city: null,
  me: "",
  resident: false,
  can: false,
  served: false,
  residents: [],
  coordinators: [],
  activeCents: 0,
  activeRecipients: 0,
  mine: EMPTY_MINE,
  liveQuota: null,
  overview: null,
  grants: [],
  events: new Map(),
};

const keepMine = keepFields<ZutalkMine>;

function isPlainRecord(value: unknown): value is Readonly<Record<string, unknown>> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function intOr(value: unknown, fallback = 0): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.floor(value)) : fallback;
}

function parseGrantPurses(raw: unknown): readonly ZutalkGrantPurse[] {
  if (!Array.isArray(raw)) return [];
  const out: ZutalkGrantPurse[] = [];
  for (const entry of raw) {
    if (!isPlainRecord(entry) || typeof entry.by !== "string") continue;
    const cid = typeof entry.id === "string" ? entry.id : typeof entry.cid === "string" ? entry.cid : "";
    if (cid === "") continue;
    const cents = typeof entry.cents === "number" ? intOr(entry.cents) : Math.round(intOr(entry.micros) / 10_000);
    out.push({
      cid,
      by: entry.by,
      cents,
      until: intOr(entry.until),
      usedMicros: intOr(entry.usedMicros),
      leftMicros: intOr(entry.leftMicros),
    });
  }
  return out;
}

function parseLiveQuota(raw: unknown, fallbackResident: boolean): ZutalkLiveQuota | null {
  if (!isPlainRecord(raw) || typeof raw.left !== "number") return null;
  const isResident = typeof raw.isResident === "boolean" ? raw.isResident : fallbackResident;
  const monthlyLimitMicros = intOr(raw.monthlyLimit, isResident ? DEFAULT_RESIDENT_MONTHLY_MICROS : 0);
  const monthlyLeftMicros = intOr(raw.monthlyLeft, Math.min(monthlyLimitMicros, intOr(raw.left)));
  const monthlyUsedMicros = intOr(raw.monthlyUsed, Math.max(0, monthlyLimitMicros - monthlyLeftMicros));
  const grantTotalMicros = intOr(raw.grantTotal);
  const grantLeftMicros = intOr(raw.grantLeft);
  const grantUsedMicros = intOr(raw.grantUsed, Math.max(0, grantTotalMicros - grantLeftMicros));
  return {
    isResident,
    microsPerSecond: intOr(raw.microsPerSecond, DEFAULT_MICROS_PER_SECOND) || DEFAULT_MICROS_PER_SECOND,
    asyncMicrosPerSecond: intOr(raw.asyncMicrosPerSecond, DEFAULT_ASYNC_MICROS_PER_SECOND) || DEFAULT_ASYNC_MICROS_PER_SECOND,
    leftMicros: intOr(raw.left),
    totalLimitMicros: intOr(raw.quota, monthlyLimitMicros + grantTotalMicros),
    monthlyLimitMicros,
    monthlyUsedMicros,
    monthlyLeftMicros,
    monthResetsAt: intOr(raw.monthResetsAt),
    grantTotalMicros,
    grantUsedMicros,
    grantLeftMicros,
    grants: parseGrantPurses(raw.grants),
    sonioxUsed: intOr(raw.sonioxUsed),
    sonioxLimit: intOr(raw.sonioxLimit, 1_000_000),
    aiUsed: intOr(raw.aiUsed),
    aiLimit: intOr(raw.aiLimit, 1_000_000),
    ...(typeof raw.maxAsyncPerUser === "number" ? { maxAsyncPerUser: intOr(raw.maxAsyncPerUser, 5) } : {}),
    sttReady: raw.sttReady !== false,
    aiReady: raw.aiReady !== false,
  };
}

function parseOverview(raw: unknown): ZutalkOverview | null {
  if (!isPlainRecord(raw) || typeof raw.residentMonthlyMicros !== "number") return null;
  const usageMap: Record<string, ZutalkRecipientUsage> = {};
  const list = Array.isArray(raw.recipientUsage) ? raw.recipientUsage : Array.isArray(raw.recipients) ? raw.recipients : [];
  for (const entry of list) {
    if (!isPlainRecord(entry) || typeof entry.did !== "string" || entry.did === "") continue;
    usageMap[entry.did] = {
      did: entry.did,
      grantTotalMicros: intOr(entry.grantTotalMicros),
      grantUsedMicros: intOr(entry.grantUsedMicros),
      grantLeftMicros: intOr(entry.grantLeftMicros),
      monthResidentUsedMicros: intOr(entry.monthlyUsedMicros ?? entry.monthResidentUsedMicros),
      liveSeconds: intOr(entry.liveSeconds),
      liveMicros: intOr(entry.liveMicros),
      asyncSeconds: intOr(entry.asyncSeconds),
      asyncMicros: intOr(entry.asyncMicros),
      aiCalls: intOr(entry.aiCalls),
      ...(typeof entry.aiMicros === "number" ? { aiMicros: intOr(entry.aiMicros) } : {}),
      openLanes: intOr(entry.openLanes),
      lastUsedAt: intOr(entry.lastUsedAt),
    };
  }
  return {
    sttReady: raw.sttReady === true,
    aiReady: raw.aiReady === true,
    microsPerSecond: intOr(raw.microsPerSecond, DEFAULT_MICROS_PER_SECOND) || DEFAULT_MICROS_PER_SECOND,
    asyncMicrosPerSecond: intOr(raw.asyncMicrosPerSecond, DEFAULT_ASYNC_MICROS_PER_SECOND) || DEFAULT_ASYNC_MICROS_PER_SECOND,
    residentMonthlyMicros: intOr(raw.residentMonthlyMicros, DEFAULT_RESIDENT_MONTHLY_MICROS),
    monthResetsAt: intOr(raw.monthResetsAt),
    monthLiveSeconds: intOr(raw.monthLiveSeconds),
    monthLiveMicros: intOr(raw.monthLiveMicros),
    monthAsyncSeconds: intOr(raw.monthAsyncSeconds),
    monthAsyncMicros: intOr(raw.monthAsyncMicros),
    monthAiCalls: intOr(raw.monthAiCalls),
    ...(typeof raw.monthAiMicros === "number" ? { monthAiMicros: intOr(raw.monthAiMicros) } : {}),
    monthActiveUsers: intOr(raw.monthActiveUsers),
    openLanes: intOr(raw.openLanes),
    maxOpenLanes: intOr(raw.maxOpenLanes, 80),
    recipientUsage: usageMap,
  };
}

function sameEvents(was: ReadonlyMap<string, ZutalkEvent>, next: ReadonlyMap<string, ZutalkEvent>): ReadonlyMap<string, ZutalkEvent> {
  if (was.size !== next.size) return next;
  for (const [ref, e] of next) {
    const had = was.get(ref);
    if (!had || had.hosts.join("\n") !== e.hosts.join("\n")) return next;
  }
  return was;
}

export function deskOf(ctx: Ctx, Grants: RecordType<GrantBody>): ZutalkModel {
  const cityDid = ctx.city.now().did;
  const sharedCalendar = domainCalendarOf(ctx["domain.events"]);
  const calendarSource = sharedCalendar ?? cell<DomainCalendarSnap>({ ready: true, happenings: [] });
  const slice = ctx.projections.register(zutalkUnit(cityDid, Grants));
  const held = sharedCalendar ? undefined : ctx.projections.register(zutalkEventsUnit(cityDid));
  const fallbackHeld = held ?? cell({ all: [], v02: v02FromHeld([], cityDid) });
  const fallbackStatus = held?.status ?? cell({ ready: true });
  const day = ctx.clock.day ?? cell(dayBounds(ctx.clock.now(), ctx.clock.zone()));
  const isZutalkReady = (): boolean => {
    const dirSource = ctx["domain.services"];
    if (dirSource !== undefined) {
      const dir = dirSource.getSnapshot();
      return (
        resolveServiceReadiness(dir, "zutalk", dir === undefined ? { available: ctx["svc.zutalk"] !== undefined } : undefined) === "ready"
      );
    }
    return ctx["svc.zutalk"] !== undefined;
  };
  const servedCell = cell<boolean>(isZutalkReady());
  const quotaCell = cell<ZutalkLiveQuota | null>(null);
  const overviewCell = cell<ZutalkOverview | null>(null);
  void ctx.city.refresh().catch(() => undefined);

  let disposed = false;
  let quotaSeq = 0;
  let overviewSeq = 0;
  let trackedWho = "";
  let trackedCan = false;
  let trackedGrantsSig = "";

  const refreshRemote = async (): Promise<void> => {
    const svc = isZutalkReady() ? ctx["svc.zutalk"] : undefined;
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const isResident = me !== "" && (view.resident || view.residents.includes(me));
    const can = me !== "" && view.holders.coordinator.includes(me);
    if (!svc || me === "") {
      quotaSeq += 1;
      overviewSeq += 1;
      if (quotaCell.getSnapshot() !== null) quotaCell.set(null);
      if (overviewCell.getSnapshot() !== null) overviewCell.set(null);
      return;
    }
    const qToken = ++quotaSeq;
    const quotaTask = svc.call("quota", {}).then(
      (raw) => {
        if (disposed || qToken !== quotaSeq) return;
        const parsed = parseLiveQuota(raw, isResident);
        if (parsed !== null) quotaCell.set(parsed);
      },
      () => undefined,
    );
    if (!can) {
      overviewSeq += 1;
      if (overviewCell.getSnapshot() !== null) overviewCell.set(null);
      await quotaTask;
      return;
    }
    const oToken = ++overviewSeq;
    const overviewTask = svc.call("overview", {}).then(
      (raw) => {
        if (disposed || oToken !== overviewSeq) return;
        const parsed = parseOverview(raw);
        if (parsed !== null) overviewCell.set(parsed);
      },
      () => undefined,
    );
    await Promise.all([quotaTask, overviewTask]);
  };

  ctx.effect(() => {
    const checkSync = (): void => {
      const view = ctx.city.source.getSnapshot();
      const me = view.me ?? "";
      const can = me !== "" && view.holders.coordinator.includes(me);
      const sig = slice
        .getSnapshot()
        .map((g) => g.cid)
        .join(",");
      if (me !== trackedWho) {
        if (quotaCell.getSnapshot() !== null) quotaCell.set(null);
        if (overviewCell.getSnapshot() !== null) overviewCell.set(null);
      } else if (!can && trackedCan && overviewCell.getSnapshot() !== null) {
        overviewCell.set(null);
      }
      if (me === trackedWho && can === trackedCan && sig === trackedGrantsSig) return;
      trackedWho = me;
      trackedCan = can;
      trackedGrantsSig = sig;
      void refreshRemote();
    };
    const syncServed = (): void => {
      const next = isZutalkReady();
      if (servedCell.getSnapshot() !== next) servedCell.set(next);
      void refreshRemote();
    };
    checkSync();
    const offCity = ctx.city.source.subscribe(checkSync);
    const offSlice = slice.subscribe(checkSync);
    const offSvc = ctx.on?.("services/changed", (svcName) => {
      if (svcName === "zutalk") syncServed();
    });
    const offDomain = ctx["domain.services"]?.subscribe(syncServed);
    return () => {
      disposed = true;
      quotaSeq += 1;
      overviewSeq += 1;
      offCity();
      offSlice();
      offSvc?.();
      offDomain?.();
    };
  }, "zutalk.remote");

  let entries: ReadonlyMap<string, { readonly by: string; readonly key: string }> = new Map();
  let lastMine: ZutalkMine = EMPTY_MINE;
  let lastEvents: ReadonlyMap<string, ZutalkEvent> = EMPTY_DESK.events;

  const desk = deriveKept(
    EMPTY_DESK,
    [slice, slice.status, fallbackHeld, fallbackStatus, ctx.city.source, day, quotaCell, overviewCell, calendarSource, servedCell],
    (prev, data, status, eventsHeld, heldStatus, view, _day, liveQuota, overview, cal, served): ZutalkDesk => {
      if (!status.ready || (sharedCalendar !== undefined ? !cal.ready : !heldStatus.ready)) return prev;
      const now = ctx.clock.now();
      const me = view.me ?? "";
      const residentSet = new Set(view.residents);
      const resident = me !== "" && (view.resident || residentSet.has(me));
      const coordinators = new Set(view.holders.coordinator);
      const can = me !== "" && coordinators.has(me);

      const valid = data
        .filter((item: Item<GrantBody>) => coordinators.has(item.by))
        .sort((a, b) => b.at - a.at || (b.key < a.key ? -1 : b.key > a.key ? 1 : 0));

      const nextEntries = new Map<string, { readonly by: string; readonly key: string }>();
      let activeCents = 0;
      const recipients = new Set<string>();
      let mineCents = 0;
      let mineCount = 0;
      let mineUntil = 0;

      const grants = valid.map((item): ZutalkGrant => {
        const id = `${item.by}~${item.key}`;
        nextEntries.set(id, { by: item.by, key: item.key });
        const to = resolveCityDid(view, item.body.to);
        const active = item.body.until > now;
        if (active) {
          activeCents += item.body.cents;
          recipients.add(to);
          if (me !== "" && to === me) {
            mineCents += item.body.cents;
            mineCount += 1;
            if (item.body.until > mineUntil) mineUntil = item.body.until;
          }
        }
        return {
          id,
          cid: item.cid,
          by: item.by,
          to,
          toResident: residentSet.has(to),
          at: item.at,
          cents: item.body.cents,
          until: item.body.until,
          active,
          pending: item.pending,
          mineToRevoke: can && item.by === me,
        };
      });
      entries = nextEntries;

      lastMine = keepMine(lastMine, { cents: mineCents, count: mineCount, until: mineUntil });
      const residents = [...view.residents].sort();
      const coordList = [...coordinators].sort();
      const nextEvents = sharedCalendar
        ? new Map(cal.happenings.map((e) => [e.ref, { hosts: e.hosts ?? [e.host] }]))
        : zutalkEvents(eventsHeld, view);
      lastEvents = sameEvents(lastEvents, nextEvents);
      return {
        loaded: true,
        city: view.did !== "" ? { id: view.did, name: view.label } : null,
        me,
        resident,
        can,
        served,
        residents,
        coordinators: coordList,
        activeCents,
        activeRecipients: recipients.size,
        mine: lastMine,
        liveQuota,
        overview: can ? overview : null,
        grants,
        events: lastEvents,
      };
    },
  );

  const guardCoordinator = (): { readonly city: string; readonly me: string } => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    if (me !== "" && !view.holders.coordinator.includes(me)) {
      throw refusal("Only coordinators can allocate caption quota");
    }
    return { city: view.did, me };
  };

  const issueGrant = async (
    target: string,
    cents: number,
    days: number,
  ): Promise<{ readonly id: string; readonly key: string; readonly until: number }> => {
    const { city, me } = guardCoordinator();
    const resolvedTarget = resolveCityDid(ctx.city.source.getSnapshot(), target);
    const now = ctx.clock.now();
    const until = now + days * DAY_MS;
    const key = newKey(now, `${resolvedTarget}:${cents}:${until}`);
    await Grants.put(ctx.store, { key, to: city, body: { to: resolvedTarget, cents, until } });
    return { id: `${me}~${key}`, key, until };
  };

  const readyLocal = async (): Promise<void> => {
    await Promise.all([
      localReady(slice),
      sharedCalendar !== undefined ? domainCalendarReady(sharedCalendar) : held ? localReady(held) : Promise.resolve(),
    ]);
  };

  const revokeGrant = async (id: string): Promise<boolean> => {
    await readyLocal();
    desk.getSnapshot();
    const found = entries.get(id);
    if (found === undefined) return false;
    const { city, me } = guardCoordinator();
    if (me !== "" && found.by !== me) {
      throw refusal("Only the coordinator who issued this grant can withdraw it");
    }
    await Grants.remove(ctx.store, { key: found.key, to: city });
    return true;
  };

  const saveToArchive = async (
    input: SaveToArchiveInput,
  ): Promise<{
    readonly archiveId: string;
    readonly code: string;
    readonly channelId: string;
    readonly title: string;
    readonly private: boolean;
    readonly demosHref: string;
  }> => {
    const view = ctx.city.source.getSnapshot();
    const me = view.me ?? "";
    const city = view.did;
    if (!me || !city) throw refusal("Sign in to save transcripts to Archive.");
    const bus = ctx.commandBus;
    if (!bus) throw refusal("Archive command bus is unavailable.");

    const rawJob = input.job?.trim() ?? "";
    let body = input.text?.trim() ?? "";
    if (!body && rawJob) {
      const zutalk = ctx["svc.zutalk"];
      if (!zutalk) throw refusal("ZuTalk transcription service is unavailable.");
      const result = await zutalk.call("job", { job: rawJob });
      if (!isPlainRecord(result)) throw refusal("ZuTalk returned an unreadable transcription job.");
      if (result.status !== "done") {
        throw refusal(`Transcription job is not ready yet (${String(result.status ?? "pending")}).`);
      }
      body = formatZutalkTokens(result.tokens, ARCHIVE_TEXT_LIMIT);
      if (!body) throw refusal("This transcription job has no transcript text.");
    }
    if (!body) throw refusal("Provide a completed ZuTalk job ID or transcript text.");
    if (body.length > ARCHIVE_TEXT_LIMIT) body = body.slice(0, ARCHIVE_TEXT_LIMIT).trimEnd();

    const firstLine =
      body
        .split("\n")[0]
        ?.replace(/^\[[^\]]+\]\s*/, "")
        .trim() ?? "";
    const title = (input.title?.trim() || firstLine.slice(0, 80) || "ZuTalk transcript").slice(0, 120);
    const isPrivate = input.private !== false;

    let channel = input.channel?.trim() ?? "";
    if (!channel) {
      const channelsRes = await bus.invoke("archive", "channels", {});
      const list = channelsRes.ok && isPlainRecord(channelsRes.data) && Array.isArray(channelsRes.data.items) ? channelsRes.data.items : [];
      const isPersonalChannel = (entry: Record<string, unknown>): boolean =>
        entry.kind !== "event" &&
        (entry.city === undefined || entry.city === "") &&
        (entry.owner === undefined || entry.owner === me) &&
        (entry.by === undefined || entry.by === me);
      const writable = list.find(
        (entry) =>
          isPlainRecord(entry) &&
          typeof entry.id === "string" &&
          entry.id.trim() !== "" &&
          entry.canAdd !== false &&
          (!isPrivate || isPersonalChannel(entry)),
      );
      if (isPlainRecord(writable) && typeof writable.id === "string") {
        channel = writable.id;
      } else {
        const created = await bus.invoke("archive", "newChannel", { title: "ZuTalk" });
        if (!created.ok || !isPlainRecord(created.data) || typeof created.data.id !== "string") {
          throw refusal("Could not open or create an Archive channel.");
        }
        channel = created.data.id;
      }
    }

    const added = await bus.invoke("archive", "addItem", {
      channel,
      kind: "text",
      title,
      body,
      private: isPrivate,
    });
    if (!added.ok || !isPlainRecord(added.data) || typeof added.data.id !== "string") {
      throw refusal(added.ok ? "Archive did not return a saved record ID." : added.error.messageKey);
    }
    const archiveId = added.data.id;
    const code = typeof added.data.code === "string" ? added.data.code : archiveId;
    const channelId = typeof added.data.channelId === "string" ? added.data.channelId : channel;
    return {
      archiveId,
      code,
      channelId,
      title,
      private: isPrivate,
      demosHref: buildArchiveDemosHref(archiveId, title),
    };
  };

  const commands = zutalkCommands({
    async readDesk(): Promise<ZutalkDesk> {
      await readyLocal();
      return desk.getSnapshot();
    },
    issueGrant,
    revokeGrant: async (id) => ({ removed: await revokeGrant(id) }),
    refreshRemote,
    saveToArchive,
  });

  return {
    sources: { desk },
    commands,
  };
}
