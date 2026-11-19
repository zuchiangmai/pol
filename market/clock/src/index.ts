// 水钟: how long each opening of the city took and how much it loaded. Where
// the page draws views (packages/ui), 水钟 is V0.2's clock: the view takes the
// measurements, since an app's compartment cannot see the page, and this app
// keeps them on this device (log.ts). Elsewhere it is the page below, which
// counts how often the person opens it: each time its page is first loaded it
// keeps one clock/open item ({ at }). Both are kept with ctx.data: on this
// device only, sealed, never signed and never sent.

import { type AppContext, day, definePage, type Grants, local, newKey, PAGE_SERVICES, type Page, s, ui } from "@pol/app-kit";
import { logOf } from "./log.ts";

export const name = "clock";
export const inject = [...PAGE_SERVICES, "data"] as const;
export const grants: Grants = { data: { read: ["clock/open", "clock/log"], write: ["clock/open", "clock/log"] } };

export const Opens = local("clock/open", s.object({ at: s.int() }));

type Ctx = AppContext<(typeof inject)[number]>;

const DAY = 24 * 60 * 60_000;
const SHOWN = 14;

interface State {
  /** When the page was opened, each time. */
  opens: number[];
  read: boolean;
}

/** How many of `opens` fall on each of the last `count` days, today first. */
export function perDay(opens: readonly number[], now: number, zone: number, count: number): { start: number; opens: number }[] {
  const shift = zone * 60_000;
  const today = Math.floor((now + shift) / DAY) * DAY - shift;
  return Array.from({ length: count }, (_, i) => {
    const start = today - i * DAY;
    return { start, opens: opens.filter((at) => at >= start && at < start + DAY).length };
  });
}

export function apply(ctx: Ctx): void {
  ctx.slots.show("clock", logOf(ctx));

  const load = async (page: Page<State>): Promise<void> => {
    const now = ctx.clock.now();
    await Opens.put(ctx.data, newKey(now, "open"), { at: now });
    const kept = await Opens.list(ctx.data);
    page.set({ opens: kept.map((item) => item.value.at), read: true });
  };

  const render = (page: Page<State>): ui.View => {
    const { opens, read } = page.state;
    const zone = ctx.clock.zone();
    const days = perDay(opens, ctx.clock.now(), zone, SHOWN);
    const busiest = Math.max(1, ...days.map((d) => d.opens));
    const week = days.slice(0, 7).reduce((n, d) => n + d.opens, 0);
    return ui.page(
      { title: "水钟", sub: "只存在本机" },
      ui.stats(ui.stat(days[0]?.opens ?? 0, "今天"), ui.stat(week, "近 7 天"), ui.stat(opens.length, "总计")),
      ui.section(
        "近 14 天",
        !read
          ? ui.empty(page.busy ? "正在读取…" : "还没有记录。")
          : ui.list(
              ...days.map((d) => ui.row({ title: day(d.start, zone), sub: ui.meter(d.opens / busiest), end: ui.chip(`${d.opens} 次`) })),
            ),
      ),
      ui.note("启动耗时和加载量要等内核提供测量接口。"),
    );
  };

  definePage<State>(ctx, { state: { opens: [], read: false }, load, render });
}
