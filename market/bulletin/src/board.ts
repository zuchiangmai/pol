import {
  type AppContext,
  cell,
  type DomainCalendarSnap,
  dayBounds,
  deriveKept,
  domainCalendarOf,
  type Item,
  localReady,
  newKey,
  type PAGE_SERVICES,
  type RecordType,
} from "@pol/app-kit";
import { bulletinCommands } from "./commands.ts";
import type { Board, BoardDay, BoardNotice, BulletinModel } from "./model.ts";
import type { NoticeBody } from "./records.ts";
import { bulletinUnit } from "./units.ts";

export type { NoticeBody } from "./records.ts";

type Ctx = AppContext<(typeof PAGE_SERVICES)[number], "domain.events">;

export const dayOf = dayBounds;

export function textOf(body: NoticeBody): string {
  return [body.title ?? "", body.text].filter((part) => part.trim() !== "").join("\n");
}

const EMPTY_BOARD: Board = {
  loaded: false,
  city: null,
  can: false,
  residents: 0,
  notices: [],
  programs: [],
  today: { from: 0, to: 0, events: [], joined: 0, posted: 0 },
};

export function boardOf(ctx: Ctx, Notices: RecordType<NoticeBody>): BulletinModel {
  const cityDid = ctx.city.now().did;
  const sharedCalendar = domainCalendarOf(ctx["domain.events"]);
  const calendarSource = sharedCalendar ?? cell<DomainCalendarSnap>({ ready: true, happenings: [] });
  const slice = ctx.projections.register(bulletinUnit(cityDid, Notices, sharedCalendar === undefined));
  const day = ctx.clock.day ?? cell(dayBounds(ctx.clock.now(), ctx.clock.zone()));
  void ctx.city.refresh().catch(() => undefined);

  const board = deriveKept(
    EMPTY_BOARD,
    [slice, slice.status, ctx.city.source, day, calendarSource],
    (prev, data, status, view, [from, to], cal): Board => {
      if (!status.ready || (sharedCalendar !== undefined && !cal.ready)) return prev;
      const now = ctx.clock.now();
      const coordinators = new Set(view.holders.coordinator);
      const shown = data.notices
        .filter((n: Item<NoticeBody>) => (n.archived === true || coordinators.has(n.by)) && textOf(n.body) !== "")
        .sort((a, b) => b.at - a.at);

      const notices = shown.map((n): BoardNotice => {
        const id = `${n.by}~${n.key}`;
        if (n.archived === true) return { id, by: n.by, at: n.at, body: { text: textOf(n.body) }, pending: false, archived: true };
        return { id, by: n.by, at: n.at, body: { text: textOf(n.body) }, pending: n.pending };
      });

      const happenings = sharedCalendar ? cal.happenings : data.events(view);
      const events = happenings
        .filter((e) => e.standing === "on")
        .filter((e) => (e.body.start >= from && e.body.start < to) || (e.body.start < from && (e.body.end ?? e.body.start) > now))
        .map((e) => ({ id: e.ref, start: e.body.start, title: e.body.title, tz: e.body.tz ?? "" }));

      const residents = new Set(view.residents);
      let joined = 0;
      for (const [who, at] of data.admittedAt) {
        if (residents.has(who) && at >= from && at < to) joined++;
      }

      const today: BoardDay = {
        from,
        to,
        events,
        joined,
        posted: notices.filter((n) => n.at >= from && n.at < to).length,
      };
      return {
        loaded: true,
        city: view.did !== "" ? { id: view.did, name: view.label } : null,
        can: view.me !== undefined && view.me !== "" && coordinators.has(view.me),
        residents: view.residents.length,
        notices,
        programs: [],
        today,
      };
    },
  );

  const commands = bulletinCommands({
    async readBoard(): Promise<Board> {
      await localReady(slice);
      return board.getSnapshot();
    },
    canPost(): boolean {
      const view = ctx.city.source.getSnapshot();
      const who = view.me ?? "";
      return who !== "" && view.holders.coordinator.includes(who);
    },
    cityDid(): string {
      return ctx.city.source.getSnapshot().did;
    },
    async postNotice(input) {
      const view = ctx.city.source.getSnapshot();
      const who = view.me ?? "";
      const to = view.did;
      const at = ctx.clock.now();
      const key = newKey(at, input.text);
      const body: NoticeBody = {
        text: input.text,
        ...(input.title !== undefined ? { title: input.title } : {}),
        ...(input.pinned === true ? { pinned: true } : {}),
      };
      await Notices.put(ctx.store, { key, to, body });
      return {
        id: `${who}~${key}`,
        key,
        text: textOf(body),
        at,
      };
    },
    async removeNotice(key) {
      const to = ctx.city.source.getSnapshot().did;
      await Notices.remove(ctx.store, { key, to });
    },
  });

  return {
    sources: { board },
    commands,
    async post(text: string): Promise<boolean> {
      const outcome = await commands.post.run({ text });
      if (outcome.ok) return true;
      if (outcome.error.code === "invalid") return false;
      throw new Error(outcome.error.messageKey);
    },
    async takeDown(id: string): Promise<boolean> {
      await localReady(slice);
      const snap = board.getSnapshot();
      if (!snap.notices.some((n) => n.archived !== true && n.id === id)) return false;
      const outcome = await commands.takeDown.run({ id });
      if (outcome.ok) return true;
      if (outcome.error.code === "not_found") return false;
      throw new Error(outcome.error.messageKey);
    },
  };
}
