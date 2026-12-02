import {
  type AppContext,
  type CityHold,
  canManageSpaces,
  cell,
  cleanLine,
  DAY_MS,
  derive,
  type FoldedFormEntry,
  FormReviews,
  localReady,
  newKey,
  type PAGE_SERVICES,
  type ResolvedFormDef,
  refused,
  resolveSpaceScreenDef,
  reviewDecisionOf,
  SpaceHolds,
  SpaceItems,
  SpaceReviews,
  sameData,
  spaceConflict,
  submitScreenedSpaceHold,
  type Tile,
} from "@pol/app-kit";
import { actionErrorOf } from "@pol/contract/outcome";
import type { ActionOutcome } from "@pol-market/events";
import {
  HOLD_TITLE_MAX,
  REVIEW_WHY_MAX,
  SPACE_ABOUT_MAX,
  SPACE_HOURS_MAX,
  SPACE_NAME_MAX,
  SPACE_PLACE_MAX,
  SPACE_SCREEN_FORM_MAX,
  type SpacesBoard,
  type SpacesModel,
} from "./model.ts";
import { spaceFormsUnit, spacesUnit } from "./units.ts";

export type SpacesCtx = AppContext<(typeof PAGE_SERVICES)[number]>;

const ERR_OFFICE_MANAGE = "仅协调者或策展人可管理空间";
const ERR_OFFICE_REVIEW = "仅协调者或策展人可审核";
const ERR_NO_SPACE_NAME = "请填写空间名称";
const ERR_SPACE_MISSING = "空间不存在";
const ERR_PICK_SPACE = "请选择空间";
const ERR_NO_HOLD_TITLE = "请填写用途";
const ERR_TIME_ORDER = "结束时间须晚于开始时间";
const ERR_SLOT_TAKEN = "该时段已有安排";
const ERR_HOLD_MISSING = "记录不存在";
const ERR_CANCEL_OWN = "只能取消自己的预订";
const ERR_CITY_CLOSED = "这座城已关闭，不能再更改预订。";

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null;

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
    city: keep(was.city, next.city),
    me: next.me,
    canManage: next.canManage,
    now: next.now,
    zone: next.zone,
    todayFrom: next.todayFrom,
    todayTo: next.todayTo,
    spaces: keep(was.spaces, next.spaces),
    holds: keep(was.holds, next.holds),
    screenDefs: keep(was.screenDefs, next.screenDefs),
    screenEntries: keep(was.screenEntries, next.screenEntries),
  };
  return (Object.keys(out) as (keyof SpacesBoard)[]).every((k) => out[k] === was[k]) ? was : out;
}

export function spacesOf(ctx: SpacesCtx): SpacesModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(spacesUnit(cityDid));
  const formsSlice = ctx.projections.register(spaceFormsUnit(cityDid));
  const day = ctx.clock.day ?? cell(dayBounds(ctx.clock.now(), ctx.clock.zone()));
  void ctx.city.refresh().catch(() => undefined);

  let lastBoard: SpacesBoard = EMPTY_BOARD;
  const board = derive(
    [slice, slice.status, formsSlice, formsSlice.status, ctx.city.source, day],
    (data, status, formsData, formsStatus, view, [from, to]): SpacesBoard => {
      if (!status.ready) return lastBoard;
      const now = ctx.clock.now();
      const zone = ctx.clock.zone(now);
      const folded = data.fold(view);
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
      const next: SpacesBoard = {
        loaded: true,
        city: view.did ? { id: view.did, name: view.label } : null,
        me: view.me ?? "",
        canManage: canManageSpaces(view, view.me),
        now,
        zone,
        todayFrom: from,
        todayTo: to,
        spaces: folded.spaces,
        holds: folded.holds,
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
    const waiting = snap.holds.filter((h) => h.standing === "wait").length;
    const next: Tile = waiting > 0 ? { waiting } : EMPTY_TILE;
    if (lastTile.waiting === next.waiting) return lastTile;
    lastTile = next;
    return lastTile;
  });

  return {
    sources: { board },
    tile,
    async saveSpace(input) {
      const view = ctx.city.source.getSnapshot();
      if (!canManageSpaces(view, view.me)) throw new Error(ERR_OFFICE_MANAGE);
      const name = input.name.trim().slice(0, SPACE_NAME_MAX);
      if (name === "") throw new Error(ERR_NO_SPACE_NAME);
      const snap = board.getSnapshot();
      const existing = input.id ? snap.spaces.find((s) => s.id === input.id) : undefined;
      const key = input.id ?? newKey(ctx.clock.now(), name);
      const place = (input.place ?? "").trim().slice(0, SPACE_PLACE_MAX);
      const hours = (input.hours ?? "").trim().slice(0, SPACE_HOURS_MAX);
      const about = (input.about ?? "").trim().slice(0, SPACE_ABOUT_MAX);
      const screenForm = (input.screenForm ?? "").trim().slice(0, SPACE_SCREEN_FORM_MAX);
      const cap = input.cap !== undefined && Number.isFinite(input.cap) && input.cap > 0 ? Math.floor(input.cap) : undefined;
      const order = existing ? existing.order : snap.spaces.length;
      await SpaceItems.put(ctx.store, {
        key,
        to: ctx.city.now().did,
        body: {
          name,
          kind: input.kind,
          rule: input.rule,
          order,
          ...(place ? { place } : {}),
          ...(cap !== undefined ? { cap } : {}),
          ...(hours ? { hours } : {}),
          ...(about ? { about } : {}),
          ...(screenForm ? { screenForm } : {}),
        },
      });
      return key;
    },
    async removeSpace(id) {
      const view = ctx.city.source.getSnapshot();
      if (!canManageSpaces(view, view.me)) throw new Error(ERR_OFFICE_MANAGE);
      const snap = board.getSnapshot();
      const existing = snap.spaces.find((s) => s.id === id);
      if (!existing) throw new Error(ERR_SPACE_MISSING);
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
    },
    async book(input) {
      const snap = board.getSnapshot();
      const sp = snap.spaces.find((s) => s.id === input.space);
      if (!sp) throw new Error(ERR_PICK_SPACE);
      const title = input.title.trim().slice(0, HOLD_TITLE_MAX);
      if (title === "") throw new Error(ERR_NO_HOLD_TITLE);
      if (!Number.isFinite(input.start) || !Number.isFinite(input.end) || !(input.end > input.start)) {
        throw new Error(ERR_TIME_ORDER);
      }
      if (spaceConflict(snap.holds, sp.id, input.start, input.end)) {
        throw new Error(ERR_SLOT_TAKEN);
      }
      if (sp.screenForm || input.answers) {
        await localReady(formsSlice);
        const view = ctx.city.now();
        const def = resolveSpaceScreenDef(sp, formsSlice.getSnapshot().fold(view).defs);
        const res = await submitScreenedSpaceHold(ctx.store, {
          city: view.did,
          space: sp,
          holds: snap.holds,
          start: input.start,
          end: input.end,
          zoneOffset: snap.zone,
          ...(input.tz ? { tz: input.tz } : {}),
          title,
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
          ...(input.tz ? { tz: input.tz } : {}),
          ...(input.from ? { from: input.from } : {}),
          ...(input.ref ? { ref: input.ref } : {}),
        },
      });
      return key;
    },
    async cancelHold(id) {
      const snap = board.getSnapshot();
      const view = ctx.city.source.getSnapshot();
      const hold = snap.holds.find((h) => h.id === id);
      if (!hold) throw new Error(ERR_HOLD_MISSING);
      if (view.me !== undefined && hold.by === view.me && !hold.eventHold) {
        await SpaceHolds.remove(ctx.store, { key: hold.key, to: ctx.city.now().did });
        return;
      }
      if (canManageSpaces(view, view.me)) {
        await SpaceReviews.put(ctx.store, {
          key: hold.id,
          to: ctx.city.now().did,
          body: { ok: false, space: hold.space, start: hold.start, end: hold.end },
        });
        return;
      }
      throw new Error(ERR_CANCEL_OWN);
    },
    async reviewHold(input) {
      const said = reviewOf(input);
      if (!said.ok) return said;
      await localReady(slice);
      const view = ctx.city.source.getSnapshot();
      if (input.city !== view.did) return refused("not_found", ERR_HOLD_MISSING);
      if (!canManageSpaces(view, view.me)) return refused("forbidden", ERR_OFFICE_REVIEW);
      if (view.closed !== undefined) return refused("forbidden", ERR_CITY_CLOSED);
      const snap = board.getSnapshot();
      const hold = snap.holds.find((h) => h.id === input.holdId);
      if (!hold) return refused("not_found", ERR_HOLD_MISSING);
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
    },
  };
}
