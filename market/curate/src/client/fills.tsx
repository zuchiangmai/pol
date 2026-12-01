import { recordSlug } from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import type { ReactNode } from "react";
import { FRAME } from "./icons.tsx";
import { cityEvents, type FillProps, type LinksProps, reviewed } from "./kit.ts";
import { over } from "./lib/ev.ts";
import "./curate.css";

export function EventLinks({ useCurate, useCity, sub, t }: LinksProps): ReactNode {
  const world = useCurate((s) => s.world);
  const e = world.get(sub);
  const c = useCurate(reviewed);
  const closed = useCity((x) => x.closed !== undefined);
  if (!e || e.trash || !c || c.id !== e.polis || e.scope === "link") return null;
  const slug = recordSlug(e.id, e.title, world.keys());
  const href = `/curate/${e.review === "wait" ? "inbox" : e.review === "no" ? "returned" : "calendar"}/${slug}`;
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
      <a className="cu-b sm primary" href="/curate/inbox">
        {t("前往策展", { $ctx: "按钮：去策展应用里审等着的活动" })}
      </a>
    </div>
  );
}
