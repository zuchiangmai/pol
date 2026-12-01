import {
  type AppContext,
  canManageSpaces,
  cell,
  derive,
  localReady,
  newKey,
  type PAGE_SERVICES,
  SpaceHolds,
  SpaceItems,
  SpaceReviews,
  spaceConflict,
  type Tile,
} from "@pol/app-kit";
import { actionErrorOf } from "@pol/contract/outcome";
import type { ActionError, ActionErrorCode, ActionOutcome } from "@pol-market/events";
import {
  HOLD_TITLE_MAX,
  REVIEW_WHY_MAX,
  SPACE_ABOUT_MAX,
  SPACE_HOURS_MAX,
  SPACE_NAME_MAX,
  SPACE_PLACE_MAX,
  type SpacesBoard,
  type SpacesModel,
} from "./model.ts";
import { spacesUnit } from "./units.ts";

export type SpacesCtx = AppContext<(typeof PAGE_SERVICES)[number]>;

const DAY_MS = 86_400_000;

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
const ERR_PICK_DECISION = "请选择通过或驳回";
const ERR_NO_REASON_OK = "通过时不填写理由";
const ERR_NEED_REASON = "请填写驳回理由";
const ERR_REASON_LONG = "理由太长了";
const ERR_CITY_CLOSED = "这座城已关闭，不能再更改预订。";

const CONTROL = /[\p{Cc}\u2028\u2029]/gu;

const refused = (code: ActionErrorCode, messageKey: string, field?: string): Readonly<{ ok: false; error: ActionError }> => {
  const error: ActionError = { code, retryable: false, messageKey, ...(field === undefined ? {} : { field }) };
  return { ok: false, error };
};

const isRecord = (v: unknown): v is Readonly<Record<string, unknown>> => typeof v === "object" && v !== null;

function reviewOf(input: unknown): ActionOutcome<{ readonly ok: boolean; readonly why?: string }> {
  if (!isRecord(input)) return refused("invalid", ERR_HOLD_MISSING, "holdId");
  const raw = input;
  if (typeof raw.holdId !== "string" || raw.holdId === "") return refused("invalid", ERR_HOLD_MISSING, "holdId");
  if (raw.decision === "approve") {
    if (raw.reason !== undefined) return refused("invalid", ERR_NO_REASON_OK, "reason");
    return { ok: true, data: { ok: true } };
  }
  if (raw.decision !== "decline") return refused("invalid", ERR_PICK_DECISION, "decision");
  const why = typeof raw.reason === "string" ? raw.reason.replace(CONTROL, "").trim() : "";
  if (why === "") return refused("invalid", ERR_NEED_REASON, "reason");
  if (why.length > REVIEW_WHY_MAX) return refused("invalid", ERR_REASON_LONG, "reason");
  return { ok: true, data: { ok: false, why } };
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

const sameJson = (a: unknown, b: unknown): boolean => JSON.stringify(a) === JSON.stringify(b);

function keptBoard(was: SpacesBoard, next: SpacesBoard): SpacesBoard {
  const keep = <T>(a: T, b: T): T => (sameJson(a, b) ? a : b);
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
  };
  return (Object.keys(out) as (keyof SpacesBoard)[]).every((k) => out[k] === was[k]) ? was : out;
}

export function spacesOf(ctx: SpacesCtx): SpacesModel {
  const cityDid = ctx.city.now().did;
  const slice = ctx.projections.register(spacesUnit(cityDid));
  const day = ctx.clock.day ?? cell(dayBounds(ctx.clock.now(), ctx.clock.zone()));
  void ctx.city.refresh().catch(() => undefined);

  let lastBoard: SpacesBoard = EMPTY_BOARD;
  const board = derive([slice, slice.status, ctx.city.source, day], (data, status, view, [from, to]): SpacesBoard => {
    if (!status.ready) return lastBoard;
    const now = ctx.clock.now();
    const zone = ctx.clock.zone(now);
    const folded = data.fold(view);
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
    };
    lastBoard = keptBoard(lastBoard, next);
    return lastBoard;
  });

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
          body: { ok: false },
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
      return { ok: true, data: undefined };
    },
  };
}
