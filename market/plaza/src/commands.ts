import {
  type ActionErrorCode,
  type ActionOutcome,
  actionErrorOf,
  defineCommands,
  recordCodeMap,
  resolveRecordSlug,
  s,
  shortCodeOfId,
} from "@pol/app-kit";
import type {
  ExplicitChoice,
  Plaza,
  PlazaCity,
  PlazaConfig,
  PlazaEvent,
  PlazaRule,
  ShowcaseEvent,
  ShowcaseMaterial,
  ShowcasePhoto,
} from "./model.ts";
import { discoverPresets, matchesRule, rulesOf } from "./rules.ts";
import { inMaterialLibrary, isRulePresentable, searchPlazaLibrary } from "./search.ts";
import { exposureOf, soonOf, splitShowcase, startedAt, under } from "./when.ts";

interface PlazaEventSummary {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly tz: string;
  readonly place: string;
  readonly state: string;
  readonly href: string;
  readonly shown: boolean;
  readonly pinned: boolean;
  readonly pinOrder: number;
  readonly explicit: ExplicitChoice;
  readonly live: boolean;
  readonly realPhotos: number;
  readonly count: number;
  readonly people: number;
  readonly organizer?: string;
  readonly group?: string;
  readonly ruleId?: string;
  readonly hitReason?: string;
}

interface PlazaComingItem {
  readonly id: string;
  readonly code: string;
  readonly title: string;
  readonly start: number;
  readonly end: number;
  readonly tz: string;
  readonly place: string;
  readonly href: string;
  readonly live: boolean;
}

interface PlazaResidentItem {
  readonly did: string;
  readonly name: string;
  readonly role: string;
  readonly href: string;
  readonly at: number;
}

interface PlazaListOutput {
  readonly city?: PlazaCity;
  readonly mine: boolean;
  readonly shownCount: number;
  readonly config: PlazaConfig;
  readonly events: readonly PlazaEventSummary[];
  readonly coming: readonly PlazaComingItem[];
  readonly residents: readonly PlazaResidentItem[];
}

interface PlazaShowOutput {
  readonly id: string;
  readonly code: string;
  readonly exposure: string;
  readonly event?: PlazaEventSummary;
  readonly photos: readonly ShowcasePhoto[];
  readonly materials: readonly ShowcaseMaterial[];
}

interface PlazaRuleSummary {
  readonly id: string;
  readonly label: string;
  readonly kind: PlazaRule["kind"];
  readonly value: string;
  readonly on: boolean;
  readonly hits: number;
}

interface PlazaRulesOutput {
  readonly mode: PlazaConfig["mode"];
  readonly media: PlazaConfig["media"];
  readonly rules: readonly PlazaRuleSummary[];
  readonly presets: readonly PlazaRule[];
}

export interface PlazaPresentOutput {
  readonly id: string;
  readonly code: string;
  readonly on: boolean;
  readonly hideSeries: boolean;
}

export interface PlazaPinOutput {
  readonly id: string;
  readonly code: string;
  readonly pinned: boolean;
}

export interface PlazaMovePinOutput {
  readonly id: string;
  readonly code: string;
  readonly direction: "up" | "down";
}

export interface PlazaCoverOutput {
  readonly id: string;
  readonly code: string;
  readonly cover: string;
}

export interface PlazaConfigureOutput {
  readonly config: PlazaConfig;
}

interface PlazaCommandOps {
  readPlaza(): Promise<Plaza>;
  now(): number;
  curateCity(): Promise<string | undefined>;
  isClosed(): boolean;
  setVisibility(id: string, on: boolean, hideSeries: boolean): Promise<void>;
  setPin(id: string, on: boolean): Promise<void>;
  reorderPin(id: string, dir: -1 | 1): Promise<{ readonly moved: boolean }>;
  setCover(id: string, cover: string): Promise<void>;
  updateConfig(patch: Partial<PlazaConfig>): Promise<PlazaConfig>;
}

const ruleSchema = s.object({
  id: s.doc(s.string(80), "Stable rule identifier"),
  label: s.doc(s.text(60), "Display label for the rule"),
  kind: s.doc(s.oneOf("topic", "organizer", "group", "tag", "resident", "person"), "Matching rule kind"),
  value: s.doc(s.string(200), "Matching value or comma-separated keywords"),
  on: s.doc(s.boolean(), "Whether this rule is enabled"),
});

const citySchema = s.object({
  id: s.string(),
  name: s.string(),
  count: s.int(),
  eventsTotal: s.int(),
  worksTotal: s.int(),
});

const configSchema = s.object({
  mode: s.oneOf("smart", "manual"),
  media: s.oneOf("photos", "covers"),
  dedup: s.boolean(),
  showResidents: s.boolean(),
  showSoon: s.boolean(),
  showStats: s.boolean(),
  rules: s.optional(s.array(ruleSchema, 24)),
});

const eventSummarySchema = s.object({
  id: s.string(),
  code: s.string(),
  title: s.string(),
  start: s.int(),
  end: s.int(),
  tz: s.string(),
  place: s.string(),
  state: s.string(),
  href: s.string(),
  shown: s.boolean(),
  pinned: s.boolean(),
  pinOrder: s.int(),
  explicit: s.oneOf("shown", "hidden", "series-hidden", "auto"),
  live: s.boolean(),
  realPhotos: s.int(),
  count: s.int(),
  people: s.int(),
  organizer: s.optional(s.string()),
  group: s.optional(s.string()),
  ruleId: s.optional(s.string()),
  hitReason: s.optional(s.string()),
});

const comingSchema = s.object({
  id: s.string(),
  code: s.string(),
  title: s.string(),
  start: s.int(),
  end: s.int(),
  tz: s.string(),
  place: s.string(),
  href: s.string(),
  live: s.boolean(),
});

const residentSchema = s.object({
  did: s.string(),
  name: s.string(),
  role: s.string(),
  href: s.string(),
  at: s.int(),
});

const photoSchema = s.object({
  id: s.string(),
  cid: s.string(),
  mime: s.string(),
  url: s.string(),
  w: s.int(),
  h: s.int(),
  title: s.optional(s.string()),
  real: s.optional(s.boolean()),
  who: s.optional(s.string()),
});

const materialSchema = s.object({
  id: s.string(),
  kind: s.oneOf("audio", "deck", "note", "link"),
  title: s.string(),
  meta: s.string(),
  href: s.string(),
  who: s.optional(s.string()),
});

const ruleSummarySchema = s.object({
  id: s.string(),
  label: s.string(),
  kind: s.oneOf("topic", "organizer", "group", "tag", "resident", "person"),
  value: s.string(),
  on: s.boolean(),
  hits: s.int(),
});

interface PlazaCommandArgs {
  readonly list: {
    readonly q?: string;
    readonly tab?: "all" | "shown" | "hidden" | "library" | "heroes" | "scenes";
    readonly rule?: string;
    readonly limit?: number;
  };
  readonly show: {
    readonly id: string;
  };
  readonly rules: {
    readonly includePresets?: boolean;
  };
  readonly present: {
    readonly id: string;
    readonly on: boolean;
    readonly hideSeries?: boolean;
  };
  readonly pin: {
    readonly id: string;
    readonly on: boolean;
  };
  readonly movePin: {
    readonly id: string;
    readonly direction: "up" | "down";
  };
  readonly setCover: {
    readonly id: string;
    readonly cover: string;
  };
  readonly configure: {
    readonly mode?: "smart" | "manual";
    readonly media?: "photos" | "covers";
    readonly dedup?: boolean;
    readonly showResidents?: boolean;
    readonly showSoon?: boolean;
    readonly showStats?: boolean;
    readonly rules?: readonly PlazaRule[];
  };
}

interface PlazaCommandRet {
  readonly list: PlazaListOutput;
  readonly show: PlazaShowOutput;
  readonly rules: PlazaRulesOutput;
  readonly present: PlazaPresentOutput;
  readonly pin: PlazaPinOutput;
  readonly movePin: PlazaMovePinOutput;
  readonly setCover: PlazaCoverOutput;
  readonly configure: PlazaConfigureOutput;
}

function fail(
  err: unknown,
  nextStep: string,
  overrides?: { readonly code?: ActionErrorCode; readonly field?: string },
): ActionOutcome<never> {
  const base = actionErrorOf(err);
  return {
    ok: false,
    error: {
      ...base,
      ...(overrides?.code !== undefined ? { code: overrides.code } : {}),
      ...(overrides?.field !== undefined ? { field: overrides.field } : {}),
      nextStep: base.nextStep ?? nextStep,
    },
  };
}

function forbiddenCurator(): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "forbidden",
      retryable: false,
      messageKey: "Only coordinators and curators can curate the plaza.",
      nextStep: "Sign in with a curator or coordinator identity before updating plaza presentation.",
    },
  };
}

function cityClosedError(): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "forbidden",
      retryable: false,
      messageKey: "This city has closed.",
      nextStep: "Switch to an active city before modifying plaza presentation.",
    },
  };
}

function eventNotFound(): ActionOutcome<never> {
  return {
    ok: false,
    error: {
      code: "not_found",
      field: "id",
      retryable: false,
      messageKey: "Event not found in plaza.",
      nextStep: "Run plaza.list to inspect event short codes and IDs.",
    },
  };
}

function allEventIds(snap: Plaza): string[] {
  const ids = new Set<string>();
  for (const e of snap.events) ids.add(e.id);
  for (const c of snap.coming) ids.add(c.id);
  for (const h of snap.hidden ?? []) ids.add(h.id);
  return [...ids];
}

function resolveEventId(target: string, snap: Plaza, codes: ReadonlyMap<string, string>): string | undefined {
  const trimmed = target.trim();
  if (trimmed === "") return undefined;
  const combined: readonly PlazaEvent[] = [...snap.events, ...snap.coming.filter((c) => !snap.events.some((e) => e.id === c.id))];
  const hit = resolveRecordSlug(
    trimmed,
    combined,
    (e) => e.id,
    (e) => e.title,
    codes,
  );
  if (hit) return hit.id;
  const hiddenHit = (snap.hidden ?? []).find((h) => h.id === trimmed || codes.get(h.id) === trimmed);
  if (hiddenHit) return hiddenHit.id;
  return undefined;
}

function serializeEvent(e: ShowcaseEvent, codes: ReadonlyMap<string, string>, now: number, hitReason?: string): PlazaEventSummary {
  const code = codes.get(e.id) ?? shortCodeOfId(e.id, codes);
  return {
    id: e.id,
    code,
    title: e.title,
    start: e.start,
    end: e.end,
    tz: e.tz,
    place: e.place,
    state: e.state,
    href: e.href,
    shown: e.shown,
    pinned: e.pinned,
    pinOrder: e.pinOrder,
    explicit: e.explicit,
    live: under(e, now),
    realPhotos: e.realPhotos,
    count: e.count,
    people: e.people,
    ...(e.organizer !== undefined ? { organizer: e.organizer } : {}),
    ...(e.group !== undefined ? { group: e.group } : {}),
    ...(e.ruleId !== undefined ? { ruleId: e.ruleId } : {}),
    ...(hitReason !== undefined && hitReason !== "" ? { hitReason } : {}),
  };
}

function serializeComing(e: PlazaEvent, codes: ReadonlyMap<string, string>, now: number): PlazaComingItem {
  const code = codes.get(e.id) ?? shortCodeOfId(e.id, codes);
  return {
    id: e.id,
    code,
    title: e.title,
    start: e.start,
    end: e.end,
    tz: e.tz,
    place: e.place,
    href: e.href,
    live: under(e, now),
  };
}

export function plazaCommands(ops: PlazaCommandOps) {
  return defineCommands<PlazaCommandArgs, PlazaCommandRet>({
    list: {
      doc: "List curated plaza events, upcoming events, and resident scholars with optional search and filters.",
      effect: "read",
      args: s.object({
        q: s.optional(s.doc(s.string(256), "Full-text query matching event titles, organizers, tags, notes, or recordings")),
        tab: s.optional(s.doc(s.oneOf("all", "shown", "hidden", "library", "heroes", "scenes"), "Subset filter (default all)")),
        rule: s.optional(s.doc(s.string(80), "Filter events matching the given theme rule ID")),
        limit: s.optional(s.doc(s.int(), "Maximum number of events to return")),
      }),
      ret: s.object({
        city: s.optional(citySchema),
        mine: s.boolean(),
        shownCount: s.int(),
        config: configSchema,
        events: s.array(eventSummarySchema),
        coming: s.array(comingSchema),
        residents: s.array(residentSchema),
      }),
      async run(args): Promise<ActionOutcome<PlazaListOutput>> {
        try {
          const snap = await ops.readPlaza();
          const now = ops.now();
          const rules = rulesOf(snap.config);
          const codes = recordCodeMap(allEventIds(snap));
          const { heroes, scenes, shownCount } = splitShowcase(snap.events, rules, now);
          const tab = args.tab ?? "all";
          const query = args.q?.trim() ?? "";
          const searchResult = query !== "" ? searchPlazaLibrary(snap.events, query, 12) : undefined;
          let list: readonly ShowcaseEvent[] = tab === "heroes" ? heroes : tab === "scenes" ? scenes : snap.events;
          if (searchResult) {
            list = list.filter((e) => searchResult.matchedIds.has(e.id));
          }
          if (tab === "shown") {
            list = list.filter((e) => e.shown && startedAt(e, now));
          } else if (tab === "hidden") {
            list = list.filter((e) => e.explicit === "hidden" || e.explicit === "series-hidden");
          } else if (tab === "library") {
            const libOnly = list.filter(inMaterialLibrary);
            list = libOnly.length > 0 || query === "" ? libOnly : list;
          }
          if (args.rule !== undefined && args.rule.trim() !== "") {
            const ruleId = args.rule.trim();
            const matchedRule = rules.find((r) => r.id === ruleId);
            list = matchedRule ? list.filter((e) => matchesRule(e, matchedRule)) : [];
          }
          if (args.limit !== undefined) {
            list = list.slice(0, Math.max(0, Math.trunc(args.limit)));
          }
          const soon = snap.config.showSoon ? soonOf(snap.coming, now, snap.config.dedup) : [];
          const residents = snap.config.showResidents
            ? snap.residents.map((r) => ({ did: r.did, name: r.name, role: r.role, href: r.href, at: r.at }))
            : [];
          return {
            ok: true,
            data: {
              ...(snap.city ? { city: snap.city } : {}),
              mine: snap.mine,
              shownCount,
              config: snap.config,
              events: list.map((e) => serializeEvent(e, codes, now, searchResult?.hitReasons.get(e.id))),
              coming: soon.map((c) => serializeComing(c, codes, now)),
              residents,
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry plaza.list.");
        }
      },
    },
    show: {
      doc: "Inspect one plaza event, its exposure state, photos, and materials by short code, slug, or ID.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        exposure: s.string(),
        event: s.optional(eventSummarySchema),
        photos: s.array(photoSchema),
        materials: s.array(materialSchema),
      }),
      errs: {
        not_found: "No plaza event matches the given code or ID.",
      },
      async run({ id }): Promise<ActionOutcome<PlazaShowOutput>> {
        try {
          const snap = await ops.readPlaza();
          const now = ops.now();
          const codes = recordCodeMap(allEventIds(snap));
          const resolvedId = resolveEventId(id, snap, codes);
          if (!resolvedId) return eventNotFound();
          const exposure = exposureOf(snap, resolvedId);
          if (exposure.key === "none") return eventNotFound();
          const ev = snap.events.find((e) => e.id === resolvedId);
          const code = codes.get(resolvedId) ?? shortCodeOfId(resolvedId, codes);
          return {
            ok: true,
            data: {
              id: resolvedId,
              code,
              exposure: exposure.key,
              ...(ev ? { event: serializeEvent(ev, codes, now) } : {}),
              photos: ev?.photos ?? [],
              materials: ev?.materials ?? [],
            },
          };
        } catch (err) {
          return fail(err, "Run plaza.list to inspect event codes and retry plaza.show.");
        }
      },
    },
    rules: {
      doc: "List active and inactive plaza theme rules with matching counts and suggested presets.",
      effect: "read",
      args: s.object({
        includePresets: s.optional(s.doc(s.boolean(), "Include discovered preset rules (default true)")),
      }),
      ret: s.object({
        mode: s.oneOf("smart", "manual"),
        media: s.oneOf("photos", "covers"),
        rules: s.array(ruleSummarySchema),
        presets: s.array(ruleSchema),
      }),
      async run(args): Promise<ActionOutcome<PlazaRulesOutput>> {
        try {
          const snap = await ops.readPlaza();
          const rules = rulesOf(snap.config);
          const includePosters = snap.config.media === "covers";
          const summaries: PlazaRuleSummary[] = rules.map((r) => ({
            id: r.id,
            label: r.label,
            kind: r.kind,
            value: r.value,
            on: r.on,
            hits: snap.events.filter((e) => isRulePresentable(e, includePosters) && matchesRule(e, r)).length,
          }));
          const presets = args.includePresets === false ? [] : discoverPresets(snap.events, snap.coming, rules, "Hosted by individuals");
          return {
            ok: true,
            data: {
              mode: snap.config.mode,
              media: snap.config.media,
              rules: summaries,
              presets,
            },
          };
        } catch (err) {
          return fail(err, "Check local device storage and retry plaza.rules.");
        }
      },
    },
    present: {
      doc: "Show or hide an event (or its recurring series) on the city plaza (curators/coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        on: s.doc(s.boolean(), "True to show on the plaza, false to hide"),
        hideSeries: s.optional(s.doc(s.boolean(), "When hiding, also hide the entire recurring series")),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        on: s.boolean(),
        hideSeries: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators and curators can curate the plaza.",
        not_found: "No plaza event matches the given code or ID.",
      },
      async run(args): Promise<ActionOutcome<PlazaPresentOutput>> {
        if (ops.isClosed()) return cityClosedError();
        if ((await ops.curateCity()) === undefined) return forbiddenCurator();
        try {
          const snap = await ops.readPlaza();
          const codes = recordCodeMap(allEventIds(snap));
          const resolvedId = resolveEventId(args.id, snap, codes);
          if (!resolvedId || exposureOf(snap, resolvedId).key === "none") return eventNotFound();
          const hideSeries = args.hideSeries === true;
          await ops.setVisibility(resolvedId, args.on, hideSeries);
          const code = codes.get(resolvedId) ?? shortCodeOfId(resolvedId, codes);
          return { ok: true, data: { id: resolvedId, code, on: args.on, hideSeries } };
        } catch (err) {
          return fail(err, "Verify curator permissions and event ID via plaza.list, then retry plaza.present.");
        }
      },
    },
    pin: {
      doc: "Pin or unpin an event in the plaza hero slots (curators/coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        on: s.doc(s.boolean(), "True to pin to the top 3 hero slots, false to unpin"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        pinned: s.boolean(),
      }),
      errs: {
        forbidden: "Only coordinators and curators can curate the plaza.",
        not_found: "No plaza event matches the given code or ID.",
      },
      async run(args): Promise<ActionOutcome<PlazaPinOutput>> {
        if (ops.isClosed()) return cityClosedError();
        if ((await ops.curateCity()) === undefined) return forbiddenCurator();
        try {
          const snap = await ops.readPlaza();
          const codes = recordCodeMap(allEventIds(snap));
          const resolvedId = resolveEventId(args.id, snap, codes);
          if (!resolvedId || exposureOf(snap, resolvedId).key === "none") return eventNotFound();
          await ops.setPin(resolvedId, args.on);
          const code = codes.get(resolvedId) ?? shortCodeOfId(resolvedId, codes);
          return { ok: true, data: { id: resolvedId, code, pinned: args.on } };
        } catch (err) {
          return fail(err, "Verify curator permissions and event ID via plaza.list, then retry plaza.pin.");
        }
      },
    },
    movePin: {
      doc: "Move a pinned hero event up or down in the plaza hero order (curators/coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Pinned event short code, slug, or full did~key ID"),
        direction: s.doc(s.oneOf("up", "down"), "Move direction in hero order"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        direction: s.oneOf("up", "down"),
      }),
      errs: {
        forbidden: "Only coordinators and curators can curate the plaza.",
        not_found: "Pinned event cannot be moved in that direction.",
      },
      async run(args): Promise<ActionOutcome<PlazaMovePinOutput>> {
        if (ops.isClosed()) return cityClosedError();
        if ((await ops.curateCity()) === undefined) return forbiddenCurator();
        try {
          const snap = await ops.readPlaza();
          const codes = recordCodeMap(allEventIds(snap));
          const resolvedId = resolveEventId(args.id, snap, codes);
          if (!resolvedId || exposureOf(snap, resolvedId).key === "none") return eventNotFound();
          const dir: -1 | 1 = args.direction === "up" ? -1 : 1;
          const { moved } = await ops.reorderPin(resolvedId, dir);
          if (!moved) {
            return {
              ok: false,
              error: {
                code: "not_found",
                field: "id",
                retryable: false,
                messageKey: "Pinned event cannot be moved.",
                nextStep: "Run plaza.list --tab heroes to check pinned events and their current positions.",
              },
            };
          }
          const code = codes.get(resolvedId) ?? shortCodeOfId(resolvedId, codes);
          return { ok: true, data: { id: resolvedId, code, direction: args.direction } };
        } catch (err) {
          return fail(err, "Verify pinned events via plaza.list --tab heroes and retry plaza.movePin.");
        }
      },
    },
    setCover: {
      doc: "Choose the cover photo CID or URL for a plaza event (curators/coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        cover: s.doc(s.string(600), "Cover photo CID or URL"),
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        cover: s.string(),
      }),
      errs: {
        forbidden: "Only coordinators and curators can curate the plaza.",
        not_found: "No plaza event matches the given code or ID.",
      },
      async run(args): Promise<ActionOutcome<PlazaCoverOutput>> {
        if (ops.isClosed()) return cityClosedError();
        if ((await ops.curateCity()) === undefined) return forbiddenCurator();
        try {
          const snap = await ops.readPlaza();
          const codes = recordCodeMap(allEventIds(snap));
          const resolvedId = resolveEventId(args.id, snap, codes);
          if (!resolvedId || exposureOf(snap, resolvedId).key === "none") return eventNotFound();
          await ops.setCover(resolvedId, args.cover);
          const code = codes.get(resolvedId) ?? shortCodeOfId(resolvedId, codes);
          return { ok: true, data: { id: resolvedId, code, cover: args.cover } };
        } catch (err) {
          return fail(err, "Verify curator permissions and cover value, then retry plaza.setCover.");
        }
      },
    },
    configure: {
      doc: "Update plaza curation settings such as mode, media, section visibility, or theme rules.",
      effect: "write",
      args: s.object({
        mode: s.optional(s.doc(s.oneOf("smart", "manual"), "Automatic smart selection or manual curation")),
        media: s.optional(s.doc(s.oneOf("photos", "covers"), "Require real archive photos or allow calendar posters")),
        dedup: s.optional(s.doc(s.boolean(), "Group recurring events")),
        showResidents: s.optional(s.doc(s.boolean(), "Show resident scholars section")),
        showSoon: s.optional(s.doc(s.boolean(), "Show upcoming events section")),
        showStats: s.optional(s.doc(s.boolean(), "Show city stats header")),
        rules: s.optional(s.doc(s.array(ruleSchema, 24), "Ordered list of plaza theme rules")),
      }),
      ret: s.object({
        config: configSchema,
      }),
      errs: {
        forbidden: "Only coordinators and curators can curate the plaza.",
      },
      async run(args): Promise<ActionOutcome<PlazaConfigureOutput>> {
        if (ops.isClosed()) return cityClosedError();
        if ((await ops.curateCity()) === undefined) return forbiddenCurator();
        try {
          const patch: Partial<PlazaConfig> = {
            ...(args.mode !== undefined ? { mode: args.mode } : {}),
            ...(args.media !== undefined ? { media: args.media } : {}),
            ...(args.dedup !== undefined ? { dedup: args.dedup } : {}),
            ...(args.showResidents !== undefined ? { showResidents: args.showResidents } : {}),
            ...(args.showSoon !== undefined ? { showSoon: args.showSoon } : {}),
            ...(args.showStats !== undefined ? { showStats: args.showStats } : {}),
            ...(args.rules !== undefined ? { rules: args.rules } : {}),
          };
          const config = await ops.updateConfig(patch);
          return { ok: true, data: { config } };
        } catch (err) {
          return fail(err, "Verify curator permissions and config fields, then retry plaza.configure.");
        }
      },
    },
  });
}

export type PlazaCommands = ReturnType<typeof plazaCommands>;
