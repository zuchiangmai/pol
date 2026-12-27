import {
  type ActionOutcome,
  ARCHIVE_TEXT_KINDS,
  type CommandData,
  type CommandDefinition,
  creatorFields,
  defineCommands,
  recordCodeMap,
  recordSlug,
  refused,
  resolveRecordSlug,
  type Schema,
  s,
  shortCodeOfId,
} from "@pol/app-kit";
import type { Plaza, PlazaConfig, PlazaEvent, PlazaWork, ShowcaseEvent } from "./model.ts";
import { recommend } from "./recommend.ts";
import { discoverPresets, matchesRule, rulesOf } from "./rules.ts";
import { inMaterialLibrary, isRulePresentable, searchPlazaLibrary } from "./search.ts";
import { exposureOf, soonOf, splitShowcase, startedAt, under } from "./when.ts";
import { editionOf, editionPath, filterWorks } from "./works.ts";

interface PlazaCommandOps {
  readPlaza(): Promise<Plaza>;
  now(): number;
  curateCity(): Promise<string | undefined>;
  isClosed(): boolean;
  setVisibility(id: string, on: boolean, hideSeries: boolean): Promise<void>;
  canStar(): boolean;
  setStar(blockId: string, on: boolean): Promise<void>;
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
  kind: s.oneOf("audio", "deck", ...ARCHIVE_TEXT_KINDS, "link"),
  title: s.string(),
  meta: s.string(),
  href: s.string(),
  who: s.optional(s.string()),
});

const workKind = s.oneOf("photo", "recap", "article", "video");
const filterWorkKind = s.oneOf("photo", "recap", "article", "video");
const editionSchema = s.object({ ...creatorFields, key: s.string(), lang: s.string(), title: s.string() });
const workSchema = s.object({
  id: s.string(),
  blockId: s.string(),
  href: s.string(),
  kind: workKind,
  starred: s.optional(s.boolean()),
  at: s.int(),
  title: s.string(),
  eventId: s.optional(s.string()),
  eventTitle: s.optional(s.string()),
  cover: s.optional(s.object({ cid: s.string(), mime: s.string(), w: s.int(), h: s.int() })),
  video: s.optional(s.object({ cid: s.string(), mime: s.string(), durationMs: s.int() })),
  editions: s.optional(s.array(editionSchema)),
  ...creatorFields,
});
const workCursor: Schema<string | null> = {
  is: (value: unknown): value is string | null => value === null || typeof value === "string",
  field: { type: "any" },
};
const workLanguage = s.optional(s.doc(s.text(40), "Preferred work language, such as en or zh-Hans"));
function exactWork(snap: Plaza, id: string) {
  return snap.works?.find((w) => w.id === id || w.blockId === id);
}

function workPresenter(snap: Plaza, lang?: string) {
  const codes = recordCodeMap((snap.works ?? []).map((w) => w.id));
  const events = new Map(snap.events.map((e) => [e.id, e.title]));
  return (work: PlazaWork) => {
    const edition = editionOf(work, lang);
    const title = edition?.title || work.title;
    const eventTitle = work.eventId && events.get(work.eventId);
    const { slides: _slides, photos: _photos, ...publicWork } = work;
    return {
      ...publicWork,
      title,
      href: editionPath(`/plaza/work/${recordSlug(work.id, title, codes)}`, work, edition),
      ...(eventTitle ? { eventTitle } : {}),
      ...(edition?.creator ? { creator: edition.creator } : {}),
      ...(edition?.creditText ? { creditText: edition.creditText } : {}),
    };
  };
}

const ruleSummarySchema = s.object({
  id: s.string(),
  label: s.string(),
  kind: s.oneOf("topic", "organizer", "group", "tag", "resident", "person"),
  value: s.string(),
  on: s.boolean(),
  hits: s.int(),
});

const forbiddenCurator = () =>
  refused(
    "forbidden",
    "Only coordinators and curators can curate the plaza.",
    undefined,
    "Sign in with a curator or coordinator identity before updating plaza presentation.",
  );

const cityClosedError = () =>
  refused("forbidden", "This city has closed.", undefined, "Switch to an active city before modifying plaza presentation.");

const eventNotFound = () => refused("not_found", "Event not found in plaza.", "id", "Run plaza.list to inspect event short codes and IDs.");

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
  return (snap.hidden ?? []).find((h) => h.id === trimmed || codes.get(h.id) === trimmed)?.id;
}

function serializeEvent(e: ShowcaseEvent, codes: ReadonlyMap<string, string>, now: number, hitReason?: string) {
  return {
    id: e.id,
    code: codes.get(e.id) ?? shortCodeOfId(e.id, codes),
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

function serializeComing(e: PlazaEvent, codes: ReadonlyMap<string, string>, now: number) {
  return {
    id: e.id,
    code: codes.get(e.id) ?? shortCodeOfId(e.id, codes),
    title: e.title,
    start: e.start,
    end: e.end,
    tz: e.tz,
    place: e.place,
    href: e.href,
    live: under(e, now),
  };
}

async function resolveMutableEvent(ops: PlazaCommandOps, id: string) {
  if (ops.isClosed()) return { error: cityClosedError() };
  if ((await ops.curateCity()) === undefined) return { error: forbiddenCurator() };
  const snap = await ops.readPlaza();
  const codes = recordCodeMap(allEventIds(snap));
  const resolvedId = resolveEventId(id, snap, codes);
  if (!resolvedId || exposureOf(snap, resolvedId).key === "none") return { error: eventNotFound() };
  return { resolvedId, code: codes.get(resolvedId) ?? shortCodeOfId(resolvedId, codes) };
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

const LIMIT_ARG = s.optional(s.doc(s.int(), "Maximum number of items to return"));
const CURSOR_ARG = s.optional(s.doc(s.string(256), "Pagination cursor from a previous call"));

function multiPageWindow(
  lengths: readonly number[],
  limit: number | undefined,
  cursor: string | undefined,
): { readonly active: boolean; readonly start: number; readonly end?: number; readonly nextCursor?: string } {
  const trimmed = cursor?.trim() ?? "";
  if (limit === undefined && trimmed === "") return { active: false, start: 0 };
  const maxLen = lengths.reduce((m, n) => Math.max(m, n), 0);
  const m = trimmed === "" ? undefined : /^(?:offset:)?(\d+)$/.exec(trimmed);
  const start = trimmed === "" ? 0 : m ? Math.min(maxLen, Number.parseInt(m[1] ?? "0", 10)) : maxLen;
  const cap = limit !== undefined ? Math.max(1, Math.trunc(limit)) : undefined;
  const end = cap !== undefined ? start + cap : undefined;
  const nextCursor = end !== undefined && end < maxLen ? String(end) : undefined;
  return {
    active: true,
    start,
    ...(end !== undefined ? { end } : {}),
    ...(nextCursor !== undefined ? { nextCursor } : {}),
  };
}

export const settingsCommands = ["rules", "configure", "setCover"] as const satisfies readonly (keyof ReturnType<typeof plazaCommands>)[];

export function plazaCommands(ops: PlazaCommandOps) {
  const defs = {
    works: cmd({
      doc: "Browse recommended photos, recaps, articles, and videos with related events and explicit credits.",
      effect: "read",
      args: s.object({
        q: s.optional(s.doc(s.string(256), "Search titles, creators or events")),
        eventId: s.optional(s.doc(s.text(), "Full event ID returned by plaza.list")),
        kind: s.optional(s.doc(filterWorkKind, "Filter by medium: photo, recap, article, or video")),
        lang: workLanguage,
        sort: s.optional(
          s.doc(
            s.oneOf("recommended", "latest", "oldest"),
            "Default recommended. Choose latest or oldest for publication order. Single-event results default to latest.",
          ),
        ),
        limit: s.optional(s.doc(s.int(), "Page size from 1 to 50, default 24")),
        cursor: s.optional(s.doc(s.text(), "Last work ID from the previous page")),
      }),
      ret: s.object({ items: s.array(workSchema, 50), nextCursor: workCursor }),
      errs: { conflict: "The previous page no longer matches." },
      nextStep: "Restart plaza.works without a cursor after changing filters.",
      async run(args) {
        const snap = await ops.readPlaza();
        const { sort = "recommended", eventId } = args;
        const filtered = filterWorks(snap.works ?? [], snap.events, { ...args, oldest: sort === "oldest" });
        const works = sort === "recommended" && !eventId ? recommend(filtered, snap.events) : filtered;
        const limit = Math.min(50, Math.max(1, args.limit ?? 24));
        const page: PlazaWork[] = [];
        let collecting = !args.cursor;
        let more = false;
        for (const work of works) {
          if (!collecting) collecting = work.id === args.cursor;
          else if (page.length < limit) page.push(work);
          else {
            more = true;
            break;
          }
        }
        if (!collecting)
          return refused("conflict", "That work is no longer in this list.", "cursor", "Restart plaza.works without a cursor.");
        const items = page.map(workPresenter(snap, args.lang));
        return { ok: true, data: { items, nextCursor: more ? (items.at(-1)?.id ?? null) : null } };
      },
    }),
    work: cmd({
      doc: "Read one visible plaza work with its archive block, event, language editions and credits.",
      effect: "read",
      args: s.object({ id: s.doc(s.text(), "Work ID, slug or Archive block ID from plaza.works"), lang: workLanguage }),
      ret: s.object({ work: workSchema }),
      errs: { not_found: "No visible work matches this ID." },
      nextStep: "Run plaza.works to browse available work IDs.",
      async run({ id, lang }) {
        const snap = await ops.readPlaza();
        const work = exactWork(snap, id) ?? resolveRecordSlug(id, snap.works ?? [], (w) => w.id);
        if (!work) return refused("not_found", "Work not found.", "id", "Run plaza.works to browse available work IDs.");
        return { ok: true, data: { work: workPresenter(snap, lang)(work) } };
      },
    }),
    star: cmd({
      doc: "Raise or restore the recommendation weight of one visible work for the city. Coordinators only.",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(), "Full work ID or Archive block ID from plaza.works"),
        on: s.doc(s.boolean(), "Set the community star without stacking boosts"),
      }),
      ret: s.object({ id: s.string(), starred: s.boolean() }),
      errs: { forbidden: "Only coordinators can star a work.", not_found: "No visible work matches this ID." },
      nextStep: "Check coordinator access and select a visible work from plaza.works.",
      async run({ id, on }) {
        const snap = await ops.readPlaza();
        if (ops.isClosed()) return cityClosedError();
        if (!ops.canStar()) return refused("forbidden", "Only coordinators can star a work.", undefined, "Sign in as a coordinator.");
        const work = exactWork(snap, id);
        if (!work) return refused("not_found", "Work not found.", "id", "Run plaza.works to browse available work IDs.");
        if (Boolean(work.starred) !== on) await ops.setStar(work.blockId, on);
        return { ok: true, data: { id: work.id, starred: on } };
      },
    }),
    list: cmd({
      doc: "List curated plaza events, upcoming events, and resident scholars with optional search and filters.",
      effect: "read",
      args: s.object({
        q: s.optional(s.doc(s.string(256), "Full-text query matching event titles, organizers, tags, posts, text, or audio")),
        tab: s.optional(s.doc(s.oneOf("all", "shown", "hidden", "library", "heroes", "scenes"), "Subset filter (default all)")),
        rule: s.optional(s.doc(s.string(80), "Filter events matching the given theme rule ID")),
        limit: s.optional(s.doc(s.int(), "Maximum number of events to return")),
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        city: s.optional(citySchema),
        mine: s.boolean(),
        shownCount: s.int(),
        config: configSchema,
        events: s.array(eventSummarySchema),
        coming: s.array(comingSchema),
        residents: s.array(residentSchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry plaza.list.",
      async run(args) {
        const snap = await ops.readPlaza();
        const now = ops.now();
        const rules = rulesOf(snap.config);
        const codes = recordCodeMap(allEventIds(snap));
        const { heroes, scenes, shownCount } = splitShowcase(snap.events, rules, now);
        const tab = args.tab ?? "all";
        const query = args.q?.trim() ?? "";
        const searchResult = query !== "" ? searchPlazaLibrary(snap.events, query, 12) : undefined;
        let list: readonly ShowcaseEvent[] = tab === "heroes" ? heroes : tab === "scenes" ? scenes : snap.events;
        if (searchResult) list = list.filter((e) => searchResult.matchedIds.has(e.id));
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
        const soon = snap.config.showSoon ? soonOf(snap.coming, now, snap.config.dedup) : [];
        const allResidents = snap.config.showResidents
          ? snap.residents.map((r) => ({ did: r.did, name: r.name, role: r.role, href: r.href, at: r.at }))
          : [];
        const allEvents = list.map((e) => serializeEvent(e, codes, now, searchResult?.hitReasons.get(e.id)));
        const allComing = soon.map((c) => serializeComing(c, codes, now));
        const win = multiPageWindow([allEvents.length, allComing.length, allResidents.length], args.limit, args.cursor);
        return {
          ok: true,
          data: {
            ...(snap.city ? { city: snap.city } : {}),
            mine: snap.mine,
            shownCount,
            config: snap.config,
            events: win.active ? allEvents.slice(win.start, win.end) : allEvents,
            coming: win.active ? allComing.slice(win.start, win.end) : allComing,
            residents: win.active ? allResidents.slice(win.start, win.end) : allResidents,
            ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
          },
        };
      },
    }),
    show: cmd({
      doc: "Inspect one plaza event, its exposure state, photos, and materials by short code, slug, or ID.",
      effect: "read",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        id: s.string(),
        code: s.string(),
        exposure: s.string(),
        event: s.optional(eventSummarySchema),
        photos: s.array(photoSchema),
        materials: s.array(materialSchema),
        nextCursor: s.optional(s.string()),
      }),
      errs: { not_found: "No plaza event matches the given code or ID." },
      nextStep: "Run plaza.list to inspect event codes and retry plaza.show.",
      async run({ id, limit, cursor }) {
        const snap = await ops.readPlaza();
        const now = ops.now();
        const codes = recordCodeMap(allEventIds(snap));
        const resolvedId = resolveEventId(id, snap, codes);
        if (!resolvedId) return eventNotFound();
        const exposure = exposureOf(snap, resolvedId);
        if (exposure.key === "none") return eventNotFound();
        const ev = snap.events.find((e) => e.id === resolvedId);
        const allPhotos = ev?.photos ?? [];
        const allMaterials = ev?.materials ?? [];
        const win = multiPageWindow([allPhotos.length, allMaterials.length], limit, cursor);
        return {
          ok: true,
          data: {
            id: resolvedId,
            code: codes.get(resolvedId) ?? shortCodeOfId(resolvedId, codes),
            exposure: exposure.key,
            ...(ev ? { event: serializeEvent(ev, codes, now) } : {}),
            photos: win.active ? allPhotos.slice(win.start, win.end) : allPhotos,
            materials: win.active ? allMaterials.slice(win.start, win.end) : allMaterials,
            ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
          },
        };
      },
    }),
    rules: cmd({
      doc: "List active and inactive plaza theme rules with matching counts and suggested presets.",
      effect: "read",
      args: s.object({
        includePresets: s.optional(s.doc(s.boolean(), "Include discovered preset rules (default true)")),
        limit: LIMIT_ARG,
        cursor: CURSOR_ARG,
      }),
      ret: s.object({
        mode: s.oneOf("smart", "manual"),
        media: s.oneOf("photos", "covers"),
        rules: s.array(ruleSummarySchema),
        presets: s.array(ruleSchema),
        nextCursor: s.optional(s.string()),
      }),
      nextStep: "Check local device storage and retry plaza.rules.",
      async run(args) {
        const snap = await ops.readPlaza();
        const rules = rulesOf(snap.config);
        const includePosters = snap.config.media === "covers";
        const allRules = rules.map((r) => ({
          id: r.id,
          label: r.label,
          kind: r.kind,
          value: r.value,
          on: r.on,
          hits: snap.events.filter((e) => isRulePresentable(e, includePosters) && matchesRule(e, r)).length,
        }));
        const allPresets = args.includePresets === false ? [] : discoverPresets(snap.events, snap.coming, rules, "Hosted by individuals");
        const win = multiPageWindow([allRules.length, allPresets.length], args.limit, args.cursor);
        return {
          ok: true,
          data: {
            mode: snap.config.mode,
            media: snap.config.media,
            rules: win.active ? allRules.slice(win.start, win.end) : allRules,
            presets: win.active ? allPresets.slice(win.start, win.end) : allPresets,
            ...(win.nextCursor !== undefined ? { nextCursor: win.nextCursor } : {}),
          },
        };
      },
    }),
    present: cmd({
      doc: "Show or hide an event (or its recurring series) on the city plaza (curators/coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        on: s.doc(s.boolean(), "True to show on the plaza, false to hide"),
        hideSeries: s.optional(s.doc(s.boolean(), "When hiding, also hide the entire recurring series")),
      }),
      ret: s.object({ id: s.string(), code: s.string(), on: s.boolean(), hideSeries: s.boolean() }),
      errs: {
        forbidden: "Only coordinators and curators can curate the plaza.",
        not_found: "No plaza event matches the given code or ID.",
      },
      nextStep: "Verify curator permissions and event ID via plaza.list, then retry plaza.present.",
      async run(args) {
        const target = await resolveMutableEvent(ops, args.id);
        if ("error" in target) return target.error;
        const hideSeries = args.hideSeries === true;
        await ops.setVisibility(target.resolvedId, args.on, hideSeries);
        return { ok: true, data: { id: target.resolvedId, code: target.code, on: args.on, hideSeries } };
      },
    }),
    pin: cmd({
      doc: "Pin or unpin an event in the plaza hero slots (curators/coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        on: s.doc(s.boolean(), "True to pin to the top 3 hero slots, false to unpin"),
      }),
      ret: s.object({ id: s.string(), code: s.string(), pinned: s.boolean() }),
      errs: {
        forbidden: "Only coordinators and curators can curate the plaza.",
        not_found: "No plaza event matches the given code or ID.",
      },
      nextStep: "Verify curator permissions and event ID via plaza.list, then retry plaza.pin.",
      async run(args) {
        const target = await resolveMutableEvent(ops, args.id);
        if ("error" in target) return target.error;
        await ops.setPin(target.resolvedId, args.on);
        return { ok: true, data: { id: target.resolvedId, code: target.code, pinned: args.on } };
      },
    }),
    movePin: cmd({
      doc: "Move a pinned hero event up or down in the plaza hero order (curators/coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Pinned event short code, slug, or full did~key ID"),
        direction: s.doc(s.oneOf("up", "down"), "Move direction in hero order"),
      }),
      ret: s.object({ id: s.string(), code: s.string(), direction: s.oneOf("up", "down") }),
      errs: {
        forbidden: "Only coordinators and curators can curate the plaza.",
        not_found: "Pinned event cannot be moved in that direction.",
      },
      nextStep: "Verify pinned events via plaza.list --tab heroes and retry plaza.movePin.",
      async run(args) {
        const target = await resolveMutableEvent(ops, args.id);
        if ("error" in target) return target.error;
        const { moved } = await ops.reorderPin(target.resolvedId, args.direction === "up" ? -1 : 1);
        if (!moved) {
          return refused(
            "not_found",
            "Pinned event cannot be moved.",
            "id",
            "Run plaza.list --tab heroes to check pinned events and their current positions.",
          );
        }
        return { ok: true, data: { id: target.resolvedId, code: target.code, direction: args.direction } };
      },
    }),
    setCover: cmd({
      doc: "Choose the cover photo CID or URL for a plaza event (curators/coordinators only).",
      effect: "write",
      args: s.object({
        id: s.doc(s.text(256), "Event short code, slug, or full did~key ID"),
        cover: s.doc(s.string(600), "Cover photo CID or URL"),
      }),
      ret: s.object({ id: s.string(), code: s.string(), cover: s.string() }),
      errs: {
        forbidden: "Only coordinators and curators can curate the plaza.",
        not_found: "No plaza event matches the given code or ID.",
      },
      nextStep: "Verify curator permissions and cover value, then retry plaza.setCover.",
      async run(args) {
        const target = await resolveMutableEvent(ops, args.id);
        if ("error" in target) return target.error;
        await ops.setCover(target.resolvedId, args.cover);
        return { ok: true, data: { id: target.resolvedId, code: target.code, cover: args.cover } };
      },
    }),
    configure: cmd({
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
      ret: s.object({ config: configSchema }),
      errs: { forbidden: "Only coordinators and curators can curate the plaza." },
      nextStep: "Verify curator permissions and config fields, then retry plaza.configure.",
      async run(args) {
        if (ops.isClosed()) return cityClosedError();
        if ((await ops.curateCity()) === undefined) return forbiddenCurator();
        const patch: Partial<PlazaConfig> = {
          ...(args.mode !== undefined ? { mode: args.mode } : {}),
          ...(args.media !== undefined ? { media: args.media } : {}),
          ...(args.dedup !== undefined ? { dedup: args.dedup } : {}),
          ...(args.showResidents !== undefined ? { showResidents: args.showResidents } : {}),
          ...(args.showSoon !== undefined ? { showSoon: args.showSoon } : {}),
          ...(args.showStats !== undefined ? { showStats: args.showStats } : {}),
          ...(args.rules !== undefined ? { rules: args.rules } : {}),
        };
        return { ok: true, data: { config: await ops.updateConfig(patch) } };
      },
    }),
  };
  return defineCommands<ArgsOf<typeof defs>, RetOf<typeof defs>>(defs);
}

export type PlazaCommands = ReturnType<typeof plazaCommands>;
export type PlazaPresentOutput = CommandData<PlazaCommands["present"]>;
export type PlazaStarOutput = CommandData<PlazaCommands["star"]>;
export type PlazaPinOutput = CommandData<PlazaCommands["pin"]>;
export type PlazaMovePinOutput = CommandData<PlazaCommands["movePin"]>;
export type PlazaCoverOutput = CommandData<PlazaCommands["setCover"]>;
export type PlazaConfigureOutput = CommandData<PlazaCommands["configure"]>;
