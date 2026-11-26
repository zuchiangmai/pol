/* 策展放进别的应用页面里的两样（V0.2 的 os.fill，样子照旧）：活动页上，给能审这座城的人一行「去审」「在策展中查看」（events.curate）；
   大使馆今天「要处理」里，这座城有几场等审（embassy.today）。各自拿到那一页给的 sub（一场活动，或一座城）、策展读到的和每分钟的钟 */

import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import { FRAME } from "./icons.tsx";
import { cityEvents, type FillProps, type LinksProps, reviewed } from "./kit.ts";
import { over } from "./lib/ev.ts";
import "./curate.css";

/* 活动页侧栏「属于」下面：能审这座城的人多一行「审核」或「在策展中查看」 */
export function EventLinks({ useCurate, useCity, sub, t }: LinksProps): ReactNode {
  const e = useCurate((s) => s.world.get(sub));
  const c = useCurate(reviewed);
  /* A closed city (zumind 0184) reviews nothing: an event waiting is only 在策展中查看 */
  const closed = useCity((x) => x.closed !== undefined);
  if (!e || e.trash || !c || c.id !== e.polis || e.scope === "link") return null;
  const href = `/curate/${c.id}/${e.review === "wait" ? "inbox" : e.review === "no" ? "returned" : "calendar"}/${e.id}`;
  return (
    <p className="cu-evlinks">
      <a className="link" href={href}>
        {e.review === "wait" && !closed
          ? t("审核", { $ctx: "链接：去策展里审这一场" })
          : t("在策展中查看", { $ctx: "链接：去策展里看这一场" })}
      </a>
    </p>
  );
}

/* 大使馆今天「要处理」：这座城有几场等审 */
export function TodayRow({ useCurate, useClock, sub, t }: FillProps): ReactNode {
  const c = useCurate(reviewed);
  const world = useCurate((s) => s.world);
  const now = useClock((n) => n);
  if (!c || c.id !== sub) return null;
  const list = cityEvents(world).filter((e) => e.review === "wait");
  if (!list.length) return null;
  const ahead = list.filter((e) => !over(e, now));
  const next = ahead.length ? Math.min(...ahead.map((e) => e.start)) : 0;
  return (
    <div className="cu-today slot-row">
      <span className="cu-today-i" aria-hidden="true">
        {FRAME}
      </span>
      <span className="grow">
        <b>{t("{n} 场活动待审核", { n: list.length })}</b>
        {next ? <span className="m">{t("最近一场 {date}", { date: fmt.date(next) })}</span> : null}
      </span>
      <a className="cu-b sm primary" href={`/curate/${c.id}/inbox`}>
        {t("前往策展", { $ctx: "按钮：去策展应用里审等着的活动" })}
      </a>
    </div>
  );
}
