import { type DomainCalendarSnap, domainCalendarOf } from "@pol/app-kit/kinds";
import { type Cell, isSource } from "@pol/app-kit/source";
import type { AppsService } from "@pol/apps";
import type { Context } from "cordis";
import { blocksOf, type NowBlock, type NowFeed, type NowNotice, noticesOf, sameNotices } from "./now-rules.ts";

const MINUTE = 60_000;
const NO_CALENDAR: DomainCalendarSnap = { ready: false, happenings: [] };
const NO_BLOCKS: readonly NowBlock[] = [];
const NO_NOTICES: readonly NowNotice[] = [];

const EMPTY: NowFeed = { ready: false, at: 0, happenings: [], blocks: NO_BLOCKS, notices: NO_NOTICES };

/**
 * Fills `feed` while 此刻 is the home drawn: the city's calendar from `domain.events`, the archive's items from
 * `domain.archive`, the newest notices from `model.bulletin`, and the minute it is now. It starts 活动, 档案馆 and 布告栏,
 * whose services these are, and keeps them started as apps come and go. Returns the stop, which leaves `feed` empty.
 */
export function feedNow(ctx: Context, feed: Cell<NowFeed>): () => void {
  const clock = (): number => (ctx.get("clock") as { now(): number } | undefined)?.now() ?? Date.now();
  const minuteOf = (): number => Math.floor(clock() / MINUTE) * MINUTE;
  let calendar = NO_CALENDAR;
  let blocks = NO_BLOCKS;
  let notices = NO_NOTICES;
  let at = minuteOf();
  const show = (): void => feed.set({ ready: calendar.ready, at, happenings: calendar.happenings, blocks, notices });
  show();

  const timer = setInterval(() => {
    const next = minuteOf();
    if (next === at) return;
    at = next;
    show();
  }, MINUTE / 4);

  const events = ctx.inject(["domain.events"], (inner) => {
    const shared = domainCalendarOf(inner.get("domain.events"));
    if (shared === undefined) return;
    inner.effect(() => {
      const read = (): void => {
        calendar = shared.getSnapshot();
        show();
      };
      read();
      const off = shared.subscribe(read);
      return () => {
        off();
        calendar = NO_CALENDAR;
        show();
      };
    }, "ui-desk.now.events");
  });

  const archive = ctx.inject(["domain.archive"], (inner) => {
    const service: unknown = inner.get("domain.archive");
    const source = service !== null && typeof service === "object" && "archive" in service ? service.archive : undefined;
    if (!isSource(source)) return;
    inner.effect(() => {
      const read = (): void => {
        blocks = blocksOf(source.getSnapshot());
        show();
      };
      read();
      const off = source.subscribe(read);
      return () => {
        off();
        blocks = NO_BLOCKS;
        show();
      };
    }, "ui-desk.now.archive");
  });

  const bulletin = ctx.inject(["model.bulletin"], (inner) => {
    const service: unknown = inner.get("model.bulletin");
    const sources = service !== null && typeof service === "object" && "sources" in service ? service.sources : undefined;
    const source = sources !== null && typeof sources === "object" && "board" in sources ? sources.board : undefined;
    if (!isSource(source)) return;
    inner.effect(() => {
      const read = (): void => {
        const next = noticesOf(source.getSnapshot());
        if (sameNotices(next, notices)) return;
        notices = next;
        show();
      };
      read();
      const off = source.subscribe(read);
      return () => {
        off();
        notices = NO_NOTICES;
        show();
      };
    }, "ui-desk.now.bulletin");
  });

  const wake = (): void => {
    const apps = ctx.get("apps") as AppsService | undefined;
    for (const name of ["events", "archive", "bulletin"]) {
      void Promise.resolve()
        .then(() => apps?.activateByName(name))
        .catch((err: unknown) => ctx.logger("ui-desk").warn(err));
    }
  };
  wake();
  const offApps = ctx.on("apps/changed", wake);
  const offService = ctx.on("internal/service", (service) => {
    if (service === "apps") wake();
  });

  return () => {
    clearInterval(timer);
    offApps();
    offService();
    void events.dispose();
    void archive.dispose();
    void bulletin.dispose();
    feed.set(EMPTY);
  };
}
