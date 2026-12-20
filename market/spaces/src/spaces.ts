import {
  type AppContext,
  BadgeDefs,
  BadgeGrants,
  badgeGrantKey,
  type CityHold,
  type CohortAtomId,
  type CohortExpr,
  canIssueBadge,
  canManageAnySpace,
  canManageSpace,
  canManageSpaces,
  cell,
  cleanLine,
  cohortSlugOf,
  compileSimpleAccessPolicy,
  DAY_MS,
  DEFAULT_BADGE_ISSUER,
  type DomainCalendarSnap,
  derive,
  deriveVenueCheckinPub,
  domainCalendarOf,
  evaluateSpaceForPerson,
  type FileRef,
  type FoldedFormEntry,
  FormReviews,
  formatVenueQrToken,
  local,
  localReady,
  newKey,
  newRoleSlug,
  type PAGE_SERVICES,
  parseVenueQrToken,
  type ResolvedFormDef,
  refusal,
  refused,
  resolveCityDid,
  resolveSpaceScreenDef,
  reviewDecisionOf,
  SpaceCheckins,
  SpaceHolds,
  SpaceItems,
  type SpacePersonAccess,
  type SpacePhotoItem,
  SpacePolicies,
  type SpacePolicyBody,
  SpaceReviews,
  s,
  sameData,
  signSpaceCheckinProof,
  spaceConflict,
  submitScreenedSpaceHold,
  type Tile,
  venueSeedHex,
  verifySpaceCheckinProof,
} from "@pol/app-kit";
import { actionErrorOf } from "@pol/contract/outcome";
import type { ActionOutcome } from "@pol-market/events";
import { type SpacesCommandOps, spacesCommands } from "./commands.ts";
import {
  BADGE_ABOUT_MAX,
  BADGE_NOTE_MAX,
  BADGE_TITLE_MAX,
  HOLD_NOTE_MAX,
  HOLD_TITLE_MAX,
  REVIEW_WHY_MAX,
  SPACE_ABOUT_MAX,
  SPACE_EXHIBITION_MAX,
  SPACE_HIGHLIGHT_MAX,
  SPACE_HOURS_MAX,
  SPACE_NAME_MAX,
  SPACE_PLACE_MAX,
  SPACE_SCREEN_FORM_MAX,
  type SpacesBoard,
  type SpacesModel,
} from "./model.ts";
import { spaceFormsUnit, spacesUnit } from "./units.ts";

export type SpacesCtx = AppContext<(typeof PAGE_SERVICES)[number], "files" | "data" | "random" | "domain.events">;

const ERR_OFFICE_MANAGE = "Only coordinators or curators can manage spaces.";
const ERR_OFFICE_REVIEW = "Only coordinators or curators can review.";
const ERR_BADGE_ISSUE = "You don’t have permission to grant this role.";
const ERR_NO_SPACE_NAME = "Enter a space name.";
const ERR_SPACE_MISSING = "Space not found";
const ERR_PICK_SPACE = "Choose a space.";
const ERR_NO_HOLD_TITLE = "Enter a purpose.";
const ERR_TIME_ORDER = "Choose an end time after the start time.";
const ERR_SLOT_TAKEN = "This time slot is already booked.";
const ERR_HOLD_MISSING = "Booking not found";
const ERR_CANCEL_OWN = "You can only cancel your own bookings.";
const ERR_CITY_CLOSED = "This city has closed. You can no longer change bookings.";
const ERR_NO_BADGE_TITLE = "Enter a role name.";
const ERR_BADGE_MISSING = "Role not found";
const ERR_PICK_RESIDENT = "Select a resident.";
const ERR_FILES_UNAVAILABLE = "Photo storage isn’t available on this device.";
const ERR_QR_UNAVAILABLE = "Turn on check-in for this space first.";
const ERR_CHECKIN_MISMATCH = "Invalid check-in code. Scan the QR code at the room.";

const VenueSeeds = local("spaces/venue", s.object({ seed: s.text(128) }));

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null;

function deterministicFallbackSeed(spaceId: string, now: number): Uint8Array {
  const out = new Uint8Array(32);
  let h = (0x811c9dc5 ^ (now & 0xffffffff)) >>> 0;
  for (let i = 0; i < spaceId.length; i++) {
    h = Math.imul(h ^ spaceId.charCodeAt(i), 0x01000193) >>> 0;
  }
  for (let i = 0; i < 32; i++) {
    h = Math.imul(h ^ (i + 1), 0x85ebca6b) >>> 0;
    out[i] = h & 0xff;
  }
  return out;
}

function screenedBy(entry: FoldedFormEntry, hold: CityHold): FoldedFormEntry {
  if (hold.reviewBy === "" || hold.reviewAt < entry.reviewAt) return entry;
  if (hold.standing !== "ok" && hold.standing !== "no") return entry;
  if (entry.status === hold.standing && entry.reviewAt >= hold.reviewAt) return entry;
  return { ...entry, status: hold.standing, note: hold.why, reviewBy: hold.reviewBy, reviewAt: hold.reviewAt };
}

function reviewOf(input: unknown): ActionOutcome<{ readonly ok: boolean; readonly why?: string }> {
  if (!isRecord(input)) return refused("invalid", ERR_HOLD_MISSING, "holdId");
  const raw = input;
  if (typeof raw.holdId !== "string" || raw.holdId === "") return refused("invalid", ERR_HOLD_MISSING, "holdId");
  const unsaid = raw.reason === undefined || (typeof raw.reason === "string" && cleanLine(raw.reason) === "");
  if (raw.decision === "decline" && unsaid) return { ok: true, data: { ok: false } };
  return reviewDecisionOf(raw, REVIEW_WHY_MAX);
}

function dayBounds(now: number, zone: number): readonly [from: number, to: number] {
  const shift = zone * 60_000;
  const from = Math.floor((now + shift) / DAY_MS) * DAY_MS - shift;
  return [from, from + DAY_MS];
}

const EMPTY_BOARD: SpacesBoard = {
  loaded: false,
  city: null,
  me: "",
  canManage: false,
  canManageCity: false,
  now: 0,
  zone: 0,
  todayFrom: 0,
  todayTo: 0,
  spaces: [],
  holds: [],
};

const EMPTY_TILE: Tile = {};

function keptBoard(was: SpacesBoard, next: SpacesBoard): SpacesBoard {
  const keep = <T>(a: T, b: T): T => (sameData(a, b) ? a : b);
  const out: SpacesBoard = {
    loaded: next.loaded,
    ...(next.syncing ? { syncing: true } : {}),
    city: keep(was.city, next.city),
    me: next.me,
    canManage: next.canManage,
    canManageCity: next.canManageCity,
    now: next.now,
    zone: next.zone,
    todayFrom: next.todayFrom,
    todayTo: next.todayTo,
    spaces: keep(was.spaces, next.spaces),
    holds: keep(was.holds, next.holds),
    accessBySpace: keep(was.accessBySpace, next.accessBySpace),
    policies: keep(was.policies, next.policies),
    cohorts: keep(was.cohorts, next.cohorts),
    residents: keep(was.residents, next.residents),
    screenDefs: keep(was.screenDefs, next.screenDefs),
    screenEntries: keep(was.screenEntries, next.screenEntries),
  };
  return Boolean(out.syncing) === Boolean(was.syncing) && (Object.keys(out) as (keyof SpacesBoard)[]).every((k) => out[k] === was[k])
    ? was
    : out;
}

export function spacesOf(ctx: SpacesCtx): SpacesModel {
  const cityDid = ctx.city.now().did;
  const sharedCalendar = domainCalendarOf(ctx["domain.events"]);
  const calendarSource = sharedCalendar ?? cell<DomainCalendarSnap>({ ready: true, happenings: [] });
  const slice = ctx.projections.register(spacesUnit(cityDid, sharedCalendar === undefined));
  const formsSlice = ctx.projections.register(spaceFormsUnit(cityDid));
  const day = ctx.clock.day ?? cell(dayBounds(ctx.clock.now(), ctx.clock.zone()));
  void ctx.city.refresh().catch(() => undefined);

  const readLocalSeed = async (spaceId: string): Promise<Uint8Array | null> => {
    if (!ctx.data) return null;
    const rows = await VenueSeeds.list(ctx.data);
    const hit = rows.find((r) => r.key === spaceId);
    return hit ? parseVenueQrToken(hit.value.seed) : null;
  };

  const ensureLocalSeed = async (spaceId: string): Promise<Uint8Array> => {
    const existing = await readLocalSeed(spaceId);
    if (existing) return existing;
    const fresh = ctx.random ? ctx.random.bytes(32) : deterministicFallbackSeed(spaceId, ctx.clock.now());
    if (ctx.data) {
      await VenueSeeds.put(ctx.data, spaceId, { seed: venueSeedHex(fresh) });
    }
    return fresh;
  };

  let lastBoard: SpacesBoard = EMPTY_BOARD;
  const board = derive(
    [slice, slice.status, formsSlice, formsSlice.status, ctx.city.source, day, calendarSource],
    (data, status, formsData, formsStatus, view, [from, to], cal): SpacesBoard => {
      if (!status.ready || (sharedCalendar !== undefined && !cal.ready)) return lastBoard;
      const now = ctx.clock.now();
      const zone = ctx.clock.zone(now);
      const folded = data.fold(view, now, sharedCalendar ? cal : undefined);
      const screenDefs = new Map<string, ResolvedFormDef>();
      const screenEntries = new Map<string, FoldedFormEntry>();
      if (formsStatus.ready) {
        const formsFolded = formsData.fold(view);
        const usedForms = new Set(folded.spaces.map((sp) => sp.screenForm ?? "").filter(Boolean));
        for (const [id, def] of formsFolded.defs) {
          if (def.scope === "space-screen" || usedForms.has(id)) screenDefs.set(id, def);
        }
        const holdIds = new Set(folded.holds.map((h) => h.id));
        for (const entry of formsFolded.entries) {
          if (entry.scope !== "space-screen") continue;
          const holdId = holdIds.has(entry.target) ? entry.target : entry.ref && holdIds.has(entry.ref) ? entry.ref : "";
          if (!holdId) continue;
          const prev = screenEntries.get(holdId);
          if (!prev || entry.at >= prev.at) screenEntries.set(holdId, entry);
        }
        for (const hold of folded.holds) {
          const entry = screenEntries.get(hold.id);
          if (entry) screenEntries.set(hold.id, screenedBy(entry, hold));
        }
      }
      const accessBySpace = new Map<string, SpacePersonAccess>();
      for (const sp of folded.spaces) {
        accessBySpace.set(sp.id, evaluateSpaceForPerson(view, sp, folded.policies?.get(sp.id), folded.cohorts, view.me));
      }
      const canManageCity = canManageSpaces(view, view.me);
      const canManage = canManageAnySpace(view, folded.spaces, folded.policies, folded.cohorts, view.me);
      const rosterSet = new Set<string>([...view.residents, ...view.holders.coordinator, ...view.holders.curator, ...view.holders.inviter]);
      if (view.me) rosterSet.add(view.me);

      const next: SpacesBoard = {
        loaded: true,
        ...(status.syncing ? { syncing: true } : {}),
        city: view.did ? { id: view.did, name: view.label } : null,
        me: view.me ?? "",
        canManage,
        canManageCity,
        now,
        zone,
        todayFrom: from,
        todayTo: to,
        spaces: folded.spaces,
        holds: folded.holds,
        accessBySpace,
        policies: folded.policies,
        cohorts: folded.cohorts,
        residents: [...rosterSet],
        screenDefs,
        screenEntries,
      };
      lastBoard = keptBoard(lastBoard, next);
      return lastBoard;
    },
  );

  let lastTile: Tile = EMPTY_TILE;
  const tile = derive([board], (snap): Tile => {
    if (!snap.canManage) {
      lastTile = EMPTY_TILE;
      return lastTile;
    }
    const waiting = snap.holds.filter((h) => {
      if (h.standing !== "wait") return false;
      return snap.accessBySpace ? snap.accessBySpace.get(h.space)?.canManage === true : snap.canManage;
    }).length;
    const next: Tile = waiting > 0 ? { waiting } : EMPTY_TILE;
    if (lastTile.waiting === next.waiting) return lastTile;
    lastTile = next;
    return lastTile;
  });

  const uploadedRefs = new Map<string, FileRef>();

  const uploadPhoto: SpacesCommandOps["uploadPhoto"] = async (input) => {
    if (!ctx.files) throw refusal(ERR_FILES_UNAVAILABLE);
    const mime = input.type.startsWith("image/") ? input.type : "image/jpeg";
    const kept = await ctx.files.put(input.bytes, mime);
    uploadedRefs.set(kept.cid, kept.ref);
    return {
      cid: kept.cid,
      mime: kept.type,
      size: kept.size,
      ...(input.caption ? { caption: input.caption.trim().slice(0, 120) } : {}),
      ref: kept.ref,
    };
  };

  const readyAll = async (): Promise<void> => {
    await Promise.all([localReady(slice), localReady(formsSlice)]);
  };

  const saveSpace: SpacesCommandOps["saveSpace"] = async (input) => {
    await readyAll();
    const view = ctx.city.source.getSnapshot();
    if (view.closed !== undefined) throw refusal(ERR_CITY_CLOSED);
    const snap = board.getSnapshot();
    const existing = input.id ? snap.spaces.find((s) => s.id === input.id) : undefined;
    const changesStewards = input.stewardPermission !== undefined || input.stewardBadge !== undefined;
    if (changesStewards && !canManageSpaces(view, view.me)) throw refusal(ERR_OFFICE_MANAGE);
    if (existing) {
      if (!canManageSpace(view, existing.id, snap.policies, snap.cohorts, view.me)) {
        throw refusal(ERR_OFFICE_MANAGE);
      }
    } else if (!canManageSpaces(view, view.me)) {
      throw refusal(ERR_OFFICE_MANAGE);
    }
    const name = input.name.trim().slice(0, SPACE_NAME_MAX);
    if (name === "") throw refusal(ERR_NO_SPACE_NAME);
    const key = input.id ?? newKey(ctx.clock.now(), name);
    const place = (input.place ?? existing?.place ?? "").trim().slice(0, SPACE_PLACE_MAX);
    const hours = (input.hours ?? existing?.hours ?? "").trim().slice(0, SPACE_HOURS_MAX);
    const about = (input.about ?? existing?.about ?? "").trim().slice(0, SPACE_ABOUT_MAX);
    const exhibition = (input.exhibition !== undefined ? input.exhibition : (existing?.exhibition ?? ""))
      .trim()
      .slice(0, SPACE_EXHIBITION_MAX);
    const rawHighlights = input.highlights !== undefined ? input.highlights : (existing?.highlights ?? []);
    const highlights = rawHighlights
      .map((h) => h.trim().slice(0, SPACE_HIGHLIGHT_MAX))
      .filter((h) => h !== "")
      .slice(0, 8);
    const existingRefByCid = new Map((existing?.photos ?? []).map((p) => [p.cid, p.ref]));
    const rawPhotos =
      input.photos !== undefined
        ? input.photos
        : (existing?.photos ?? []).map((p) => ({
            cid: p.cid,
            mime: p.mime,
            size: p.size,
            caption: p.caption,
            ref: p.ref,
          }));
    const photos: SpacePhotoItem[] = [];
    for (const p of rawPhotos.slice(0, 8)) {
      const ref = uploadedRefs.get(p.cid) ?? existingRefByCid.get(p.cid);
      if (!ref) continue;
      photos.push({
        image: ref,
        ...(p.caption?.trim() ? { caption: p.caption.trim().slice(0, 120) } : {}),
      });
    }
    const screenForm = (input.screenForm !== undefined ? input.screenForm : (existing?.screenForm ?? ""))
      .trim()
      .slice(0, SPACE_SCREEN_FORM_MAX);
    const cap =
      input.cap !== undefined
        ? Number.isFinite(input.cap) && input.cap > 0
          ? Math.floor(input.cap)
          : undefined
        : existing && existing.cap > 0
          ? existing.cap
          : undefined;
    const category = input.category ?? existing?.category;
    const graceMin = input.graceMin !== undefined ? (input.graceMin > 0 ? Math.floor(input.graceMin) : undefined) : existing?.graceMin;
    const cooldownDays =
      input.cooldownDays !== undefined
        ? input.cooldownDays > 0
          ? Math.floor(input.cooldownDays)
          : undefined
        : graceMin !== undefined
          ? (existing?.cooldownDays ?? 7)
          : undefined;
    let checkinPub = existing?.checkinPub;
    if (graceMin !== undefined && graceMin > 0 && !checkinPub) {
      const seed = await ensureLocalSeed(key);
      checkinPub = deriveVenueCheckinPub(seed);
    }
    const maxHours = input.maxHours !== undefined ? (input.maxHours > 0 ? Math.floor(input.maxHours) : undefined) : existing?.maxHours;
    const reviewMaxHours =
      input.reviewMaxHours !== undefined
        ? input.reviewMaxHours > 0
          ? Math.floor(input.reviewMaxHours)
          : undefined
        : existing?.reviewMaxHours;
    const order = existing ? existing.order : snap.spaces.length;
    const targetCity = ctx.city.now().did;

    await SpaceItems.put(ctx.store, {
      key,
      to: targetCity,
      body: {
        name,
        kind: input.kind,
        rule: input.rule,
        order,
        ...(category ? { category } : {}),
        ...(place ? { place } : {}),
        ...(cap !== undefined ? { cap } : {}),
        ...(hours ? { hours } : {}),
        ...(about ? { about } : {}),
        ...(exhibition ? { exhibition } : {}),
        ...(highlights.length > 0 ? { highlights } : {}),
        ...(photos.length > 0 ? { photos } : {}),
        ...(graceMin !== undefined ? { graceMin } : {}),
        ...(cooldownDays !== undefined ? { cooldownDays } : {}),
        ...(checkinPub ? { checkinPub } : {}),
        ...(maxHours !== undefined ? { maxHours } : {}),
        ...(reviewMaxHours !== undefined ? { reviewMaxHours } : {}),
        ...(screenForm ? { screenForm } : {}),
      },
    });

    if (input.access !== undefined || changesStewards) {
      const prevPolicy = snap.policies?.get(key);
      const compiledInstant = input.access !== undefined ? compileSimpleAccessPolicy(input.access) : prevPolicy?.instant;
      let stewards: CohortExpr | undefined = prevPolicy?.stewards;
      if (input.stewardPermission !== undefined) {
        stewards = { op: "atom", id: `permission:${input.stewardPermission}` };
      } else if (input.stewardBadge !== undefined) {
        const slug = input.stewardBadge.trim();
        stewards = slug ? { op: "atom", id: `badge:${slug}` } : undefined;
      }
      const policyBody: SpacePolicyBody = {
        space: key,
        ...(stewards ? { stewards } : {}),
        ...(compiledInstant ? { instant: compiledInstant } : {}),
        ...(prevPolicy?.review ? { review: prevPolicy.review } : {}),
        ...(maxHours !== undefined ? { instantMaxHours: maxHours } : {}),
        ...(reviewMaxHours !== undefined ? { reviewMaxHours } : {}),
      };
      await SpacePolicies.put(ctx.store, {
        key,
        to: targetCity,
        body: policyBody,
      });
    }
    return key;
  };

  const removeSpace: SpacesCommandOps["removeSpace"] = async (id) => {
    await readyAll();
    const view = ctx.city.source.getSnapshot();
    if (!canManageSpaces(view, view.me)) throw refusal(ERR_OFFICE_MANAGE);
    if (view.closed !== undefined) throw refusal(ERR_CITY_CLOSED);
    const snap = board.getSnapshot();
    const existing = snap.spaces.find((s) => s.id === id);
    if (!existing) throw refusal(ERR_SPACE_MISSING);
    await SpaceItems.put(ctx.store, {
      key: id,
      to: ctx.city.now().did,
      body: {
        name: existing.name,
        kind: existing.kind,
        rule: existing.rule,
        order: existing.order,
        off: true,
      },
    });
  };

  const book: SpacesCommandOps["book"] = async (input) => {
    await readyAll();
    const view = ctx.city.source.getSnapshot();
    if (view.closed !== undefined) throw refusal(ERR_CITY_CLOSED);
    const snap = board.getSnapshot();
    const sp = snap.spaces.find((s) => s.id === input.space);
    if (!sp) throw refusal(ERR_PICK_SPACE);
    const title = input.title.trim().slice(0, HOLD_TITLE_MAX);
    if (title === "") throw refusal(ERR_NO_HOLD_TITLE);
    const note = input.note?.trim().slice(0, HOLD_NOTE_MAX);
    if (!Number.isFinite(input.start) || !Number.isFinite(input.end) || !(input.end > input.start)) {
      throw refusal(ERR_TIME_ORDER);
    }
    if (spaceConflict(snap.holds, sp.id, input.start, input.end)) {
      throw refusal(ERR_SLOT_TAKEN);
    }
    if (sp.screenForm || input.answers) {
      await localReady(formsSlice);
      const nowView = ctx.city.now();
      const def = resolveSpaceScreenDef(sp, formsSlice.getSnapshot().fold(nowView).defs);
      const res = await submitScreenedSpaceHold(ctx.store, {
        city: nowView.did,
        space: sp,
        holds: snap.holds,
        start: input.start,
        end: input.end,
        zoneOffset: snap.zone,
        ...(input.tz ? { tz: input.tz } : {}),
        title,
        ...(note ? { note } : {}),
        from: input.from ?? "spaces",
        now: ctx.clock.now(),
        def,
        answers: input.answers ?? {},
      });
      return res.holdKey;
    }
    const key = newKey(ctx.clock.now(), `${sp.id}:${title}`);
    await SpaceHolds.put(ctx.store, {
      key,
      to: ctx.city.now().did,
      body: {
        space: sp.id,
        start: Math.floor(input.start),
        end: Math.floor(input.end),
        title,
        ...(note ? { note } : {}),
        ...(input.tz ? { tz: input.tz } : {}),
        ...(input.from ? { from: input.from } : {}),
        ...(input.ref ? { ref: input.ref } : {}),
      },
    });
    return key;
  };

  const cancelHold: SpacesCommandOps["cancelHold"] = async (id) => {
    await readyAll();
    const snap = board.getSnapshot();
    const view = ctx.city.source.getSnapshot();
    if (view.closed !== undefined) throw refusal(ERR_CITY_CLOSED);
    const hold = snap.holds.find((h) => h.id === id);
    if (!hold) throw refusal(ERR_HOLD_MISSING);
    if (view.me !== undefined && hold.by === view.me && !hold.eventHold) {
      await SpaceHolds.remove(ctx.store, { key: hold.key, to: ctx.city.now().did });
      return;
    }
    if (canManageSpace(view, hold.space, snap.policies, snap.cohorts, view.me)) {
      await SpaceReviews.put(ctx.store, {
        key: hold.id,
        to: ctx.city.now().did,
        body: { ok: false, space: hold.space, start: hold.start, end: hold.end },
      });
      return;
    }
    throw refusal(ERR_CANCEL_OWN);
  };

  const reviewHold: SpacesCommandOps["reviewHold"] = async (input) => {
    const said = reviewOf(input);
    if (!said.ok) return said;
    await readyAll();
    const view = ctx.city.source.getSnapshot();
    if (input.city !== view.did) return refused("not_found", ERR_HOLD_MISSING);
    const snap = board.getSnapshot();
    const hold = snap.holds.find((h) => h.id === input.holdId);
    if (!hold) {
      if (!canManageSpaces(view, view.me)) return refused("forbidden", ERR_OFFICE_REVIEW);
      return refused("not_found", ERR_HOLD_MISSING);
    }
    if (!canManageSpace(view, hold.space, snap.policies, snap.cohorts, view.me)) {
      return refused("forbidden", ERR_OFFICE_REVIEW);
    }
    if (view.closed !== undefined) return refused("forbidden", ERR_CITY_CLOSED);
    if (said.data.ok && spaceConflict(snap.holds, hold.space, hold.start, hold.end, { holdId: hold.id })) {
      return refused("conflict", ERR_SLOT_TAKEN);
    }
    try {
      await SpaceReviews.put(ctx.store, {
        key: hold.id,
        to: view.did,
        body: { ...said.data, space: hold.space, start: hold.start, end: hold.end },
      });
    } catch (err) {
      return { ok: false, error: actionErrorOf(err) };
    }
    const entry = snap.screenEntries?.get(hold.id);
    if (entry) {
      await FormReviews.put(ctx.store, {
        key: entry.id,
        to: view.did,
        body: {
          entry: entry.id,
          status: said.data.ok ? "ok" : "no",
          ...(said.data.why ? { note: said.data.why } : {}),
        },
      }).catch(() => undefined);
    }
    return { ok: true, data: undefined };
  };

  const venueQrToken: SpacesCommandOps["venueQrToken"] = async (spaceId) => {
    await localReady(slice);
    const view = ctx.city.source.getSnapshot();
    const snap = board.getSnapshot();
    const sp = snap.spaces.find((s) => s.id === spaceId);
    if (!sp) throw refusal(ERR_SPACE_MISSING);
    if (!canManageSpace(view, sp.id, snap.policies, snap.cohorts, view.me)) throw refusal(ERR_OFFICE_MANAGE);
    if (!sp.graceMin || !sp.checkinPub) throw refusal(ERR_QR_UNAVAILABLE);
    const seed = await readLocalSeed(sp.id);
    if (!seed || deriveVenueCheckinPub(seed) !== sp.checkinPub) {
      const fresh = await ensureLocalSeed(sp.id);
      const pub = deriveVenueCheckinPub(fresh);
      await SpaceItems.put(ctx.store, {
        key: sp.id,
        to: view.did,
        body: {
          name: sp.name,
          kind: sp.kind,
          rule: sp.rule,
          order: sp.order,
          ...(sp.category ? { category: sp.category } : {}),
          ...(sp.place ? { place: sp.place } : {}),
          ...(sp.cap > 0 ? { cap: sp.cap } : {}),
          ...(sp.hours ? { hours: sp.hours } : {}),
          ...(sp.about ? { about: sp.about } : {}),
          ...(sp.exhibition ? { exhibition: sp.exhibition } : {}),
          ...(sp.highlights ? { highlights: sp.highlights } : {}),
          ...(sp.photos
            ? {
                photos: sp.photos.map((p) => ({
                  image: p.ref,
                  ...(p.caption ? { caption: p.caption } : {}),
                })),
              }
            : {}),
          graceMin: sp.graceMin,
          ...(sp.cooldownDays ? { cooldownDays: sp.cooldownDays } : {}),
          checkinPub: pub,
          ...(sp.maxHours ? { maxHours: sp.maxHours } : {}),
          ...(sp.reviewMaxHours ? { reviewMaxHours: sp.reviewMaxHours } : {}),
          ...(sp.screenForm ? { screenForm: sp.screenForm } : {}),
        },
      });
      return formatVenueQrToken(sp.id, fresh);
    }
    return formatVenueQrToken(sp.id, seed);
  };

  const checkInHold: SpacesCommandOps["checkInHold"] = async (holdId, qrToken) => {
    await localReady(slice);
    const view = ctx.city.source.getSnapshot();
    if (view.closed !== undefined) throw refusal(ERR_CITY_CLOSED);
    const snap = board.getSnapshot();
    const hold = snap.holds.find((h) => h.id === holdId);
    if (!hold) throw refusal(ERR_HOLD_MISSING);
    const sp = snap.spaces.find((s) => s.id === hold.space);
    if (!sp) throw refusal(ERR_SPACE_MISSING);
    const now = ctx.clock.now();
    const me = view.me ?? "";
    const isManager = canManageSpace(view, sp.id, snap.policies, snap.cohorts, me);

    if (isManager && (!qrToken || qrToken.trim() === "") && hold.by !== me) {
      await SpaceCheckins.put(ctx.store, {
        key: hold.id,
        to: view.did,
        body: { space: sp.id, holdId: hold.id, at: now, bySteward: true },
      });
      return;
    }

    const seed = qrToken?.trim() ? parseVenueQrToken(qrToken, sp.id) : await readLocalSeed(sp.id);
    if (!seed || !sp.checkinPub) {
      if (isManager) {
        await SpaceCheckins.put(ctx.store, {
          key: hold.id,
          to: view.did,
          body: { space: sp.id, holdId: hold.id, at: now, bySteward: true },
        });
        return;
      }
      throw refusal(ERR_CHECKIN_MISMATCH);
    }
    const proof = signSpaceCheckinProof(seed, { city: view.did, space: sp.id, holdId: hold.id, by: me, at: now });
    if (!verifySpaceCheckinProof(sp.checkinPub, { city: view.did, space: sp.id, holdId: hold.id, by: me, at: now }, proof)) {
      throw refusal(ERR_CHECKIN_MISMATCH);
    }
    await SpaceCheckins.put(ctx.store, {
      key: hold.id,
      to: view.did,
      body: { space: sp.id, holdId: hold.id, at: now, proof },
    });
  };

  const saveBadge: SpacesCommandOps["saveBadge"] = async (input) => {
    await localReady(slice);
    const view = ctx.city.source.getSnapshot();
    if (view.closed !== undefined) throw refusal(ERR_CITY_CLOSED);
    if (!canManageSpaces(view, view.me)) throw refusal(ERR_OFFICE_MANAGE);
    const title = input.title.trim().slice(0, BADGE_TITLE_MAX);
    if (title === "") throw refusal(ERR_NO_BADGE_TITLE);
    const { cohorts } = board.getSnapshot();
    const slug = input.slug?.trim() ?? newRoleSlug(cohorts, cohortSlugOf(title, "badge"));
    const existing = cohorts?.badges.find((badge) => badge.slug === slug);
    const includes = existing?.declaredIncludes ?? existing?.includes;
    const about = (input.about ?? existing?.about ?? "").trim().slice(0, BADGE_ABOUT_MAX);
    const issuerBadge = input.issuerBadge?.trim();
    const delegatedAtom: CohortAtomId | undefined = issuerBadge ? `badge:${issuerBadge}` : undefined;
    const issuer: CohortExpr | undefined = delegatedAtom
      ? {
          op: "any",
          of: [DEFAULT_BADGE_ISSUER, { op: "atom", id: delegatedAtom }],
        }
      : input.issuerBadge === undefined
        ? existing?.issuer
        : undefined;
    await BadgeDefs.put(ctx.store, {
      key: slug,
      to: view.did,
      body: {
        title,
        ...(about ? { about } : {}),
        ...(issuer ? { issuer } : {}),
        ...(includes?.length ? { includes } : {}),
        ...(existing?.permissions?.length ? { permissions: existing.permissions } : {}),
      },
    });
    return slug;
  };

  const grantBadge: SpacesCommandOps["grantBadge"] = async (input) => {
    await localReady(slice);
    const view = ctx.city.source.getSnapshot();
    if (view.closed !== undefined) throw refusal(ERR_CITY_CLOSED);
    const snap = board.getSnapshot();
    const badgeDef = snap.cohorts?.badges.find((b) => b.slug === input.badge);
    if (!badgeDef || !snap.cohorts) throw refusal(ERR_BADGE_MISSING);
    if (!canIssueBadge(badgeDef, snap.cohorts, view.me)) throw refusal(ERR_BADGE_ISSUE);
    const subject = resolveCityDid(view, input.subject.trim());
    if (!subject) throw refusal(ERR_PICK_RESIDENT);
    const note = (input.note ?? "").trim().slice(0, BADGE_NOTE_MAX);
    await BadgeGrants.put(ctx.store, {
      key: badgeGrantKey(badgeDef.slug, subject),
      to: view.did,
      body: {
        badge: badgeDef.slug,
        subject,
        active: true,
        ...(note ? { note } : {}),
        ...(input.expiresAt !== undefined ? { expiresAt: Math.floor(input.expiresAt) } : {}),
      },
    });
  };

  const revokeBadge: SpacesCommandOps["revokeBadge"] = async (badge, subject) => {
    await localReady(slice);
    const view = ctx.city.source.getSnapshot();
    if (view.closed !== undefined) throw refusal(ERR_CITY_CLOSED);
    const snap = board.getSnapshot();
    const badgeDef = snap.cohorts?.badges.find((b) => b.slug === badge);
    if (!badgeDef || !snap.cohorts) throw refusal(ERR_BADGE_MISSING);
    if (!canIssueBadge(badgeDef, snap.cohorts, view.me)) throw refusal(ERR_BADGE_ISSUE);
    const cleanSubject = resolveCityDid(view, subject.trim());
    await BadgeGrants.put(ctx.store, {
      key: badgeGrantKey(badgeDef.slug, cleanSubject),
      to: view.did,
      body: {
        badge: badgeDef.slug,
        subject: cleanSubject,
        active: false,
      },
    });
  };

  const commands = spacesCommands({
    async readBoard(): Promise<SpacesBoard> {
      await readyAll();
      return board.getSnapshot();
    },
    isClosed: () => ctx.city.source.getSnapshot().closed !== undefined,
    hasFiles: () => ctx.files !== undefined,
    saveSpace,
    removeSpace,
    book,
    cancelHold,
    reviewHold,
    uploadPhoto,
    venueQrToken,
    checkInHold,
    saveBadge,
    grantBadge,
    revokeBadge,
  });

  return {
    sources: { board },
    commands,
    tile,
  };
}
