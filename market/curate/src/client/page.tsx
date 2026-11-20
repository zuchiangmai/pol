/* 策展的页。index.ts 交来模型的源和动作，这里只管画。
   按「来做什么」分区：待审（等审的像收件箱，旁边两页是驳回、撤回了的和通过了的）、日历（进了城的日历的，按天排）、地点（常用地点和主办们常写的）、记录，
   有删除了的活动时多一区「已删除」（恢复就回到删之前的样子）。
   插件还能往左边一栏多放一区（curate.section：同一个位置画三处，place 是 nav、tab、pane）。
   宽的时候左边一列：回桌面、换城、几个区；右边这一区自己滚。手机上顶上一行（回桌面、换城），底下一排区的键。
   地址：/curate/<城>/<区>/<一场>——区是 inbox、returned、passed、calendar、places、log、trash，或者插件的区；一场是点开的那一场。
   数字只有等着你的（待审核）是红的，别的是灰的；不在待审那几页时，顶上一条「N 场活动等你审核」。
   各区在 lists.tsx（待审核、日历、已删除）和 more.tsx（地点、记录），点开的那一场在 drawer.tsx，纸在 sheets.tsx。
   pol: every component here is given props and nothing else: the registration's face (the model's source as useCurate,
   the names as useNames, the minute as useClock, the actions and what the page asks of the browser), the standard kit
   (useCity, useApps, useFile, go, toast), renderSlot for the places left to other apps, and `t` for 策展's words */

import { Chevron } from "@pol/ui-kit/chevron";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Ico, type IconName, Mark } from "./icons.tsx";
import { binned, type CurateProps, cityEvents, type Kit, reviewed, type T } from "./kit.ts";
import { Calendar, Inbox, Trash } from "./lists.tsx";
import { Log, Places } from "./more.tsx";
import { type SheetSpec, Sheets } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./curate.css";

const SECTIONS = (t: T): { readonly key: string; readonly icon: IconName; readonly label: string }[] => [
  { key: "inbox", icon: "inbox", label: t("待审核", { $ctx: "策展的一区：交给城里审、还没通过的活动" }) },
  { key: "calendar", icon: "calendar", label: t("日历", { $ctx: "策展的一区：进了城的日历的活动" }) },
  { key: "places", icon: "pin", label: t("地点", { $ctx: "策展的一区：这座城的常用地点" }) },
  { key: "log", icon: "log", label: t("记录", { $ctx: "策展的一区：凭策展的权限签过的记录" }) },
  { key: "trash", icon: "trash", label: t("已删除", { $ctx: "策展的一区：删除了的活动，各个应用都不再显示，可以恢复" }) },
];

export function CuratePage(props: CurateProps): ReactNode {
  const { useCurate, useNames, useClock, useCity, useApps, useFile, go, toast, renderSlot, sub, t } = props;
  const loaded = useCurate((s) => s.loaded);
  const c = useCurate(reviewed);
  const office = useCurate((s) => s.office);
  const me = useCurate((s) => s.me);
  const world = useCurate((s) => s.world);
  const log = useCurate((s) => s.log);
  const online = useCurate((s) => s.online);
  const nameOf = useNames((n) => n);
  const now = useClock((n) => n);
  const ready = useCity((x) => x.loaded);
  const title = useApps((apps) => apps.find((a) => a.name === "curate")?.title ?? "curate");
  const [sheet, setSheet] = useState<SheetSpec | null>(null);
  /* 放进位置时给的 props 要一直是同一个对象：不然每次重画，放进来的那几块都跟着重画 */
  const owners = useRef(new Map<string, object>());
  const scroller = useRef<HTMLElement>(null);
  const [, section0 = "", item = ""] = (sub || "").split("/");
  const evs = useMemo(() => cityEvents(world), [world]);
  const bin = useMemo(() => binned(world), [world]);
  /* 换了城、换了一区，从顶上看起 */
  useEffect(() => {
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [c?.id, section0]);

  /* pol: no office is said until the app has read the city once (loaded), as the embassy waits */
  if (!c)
    return (
      <div className="frame">
        <div className="cu-nocity">
          <button type="button" className="home" data-home aria-label={t("返回桌面")}>
            <Chevron />
          </button>
          <p className="cu-empty">{ready && loaded ? t("仅协调者和策展人可访问") : t("正在打开…")}</p>
        </div>
      </div>
    );

  const wait = evs.filter((e) => e.review === "wait");
  const section = section0 || (wait.length ? "inbox" : "calendar");
  const base = `/curate/${c.id}`;
  const nav = section === "returned" || section === "passed" ? "inbox" : section;
  const badge = (key: string): number => (key === "inbox" ? wait.length : 0);
  const owner = <O extends object>(key: string, make: () => O): O => {
    let held = owners.current.get(key);
    if (!held) {
      held = make();
      owners.current.set(key, held);
    }
    return held as O;
  };
  const run = (fn: () => unknown) => async (): Promise<void> => {
    try {
      await fn();
    } catch (x) {
      toast((x as Error).message, true);
    }
  };
  const k: Kit = { t, me, c, base, evs, now, nameOf, useFile, go, toast, renderSlot, a: props, open: setSheet, run, owner };
  const role = office === "coordinator" ? t("协调者") : t("策展人");
  const navOwner = owner(`nav:${c.id}:${nav}`, () => ({ sub: nav, place: "nav" as const, city: c.id, base }));
  const tabOwner = owner(`tab:${c.id}:${nav}`, () => ({ sub: nav, place: "tab" as const, city: c.id, base }));
  const paneOwner = owner(`pane:${c.id}:${nav}:${item}`, () => ({ sub: nav, place: "pane" as const, city: c.id, base, item }));
  const body =
    nav === "inbox" ? (
      <Inbox k={k} item={item} section={section} />
    ) : nav === "calendar" ? (
      <Calendar k={k} item={item} />
    ) : nav === "places" ? (
      <Places k={k} />
    ) : nav === "log" ? (
      <Log k={k} log={log} />
    ) : nav === "trash" ? (
      <Trash k={k} item={item} bin={bin} />
    ) : (
      renderSlot("curate.section", paneOwner)
    );
  const cur = (key: string): "page" | undefined => (nav === key ? "page" : undefined);
  /* 「已删除」有删除了的才出现（正看着它的时候也留着） */
  const sections = SECTIONS(t).filter((s) => s.key !== "trash" || bin.length || nav === "trash");
  return (
    <div className="frame">
      <div className="cu">
        <aside className="cu-rail">
          <div className="cu-brand">
            <button type="button" className="home" data-home aria-label={t("返回桌面")}>
              <Chevron />
            </button>
            <b>{title}</b>
          </div>
          <button type="button" className="cu-switch" onClick={() => setSheet({ kind: "cities", role })} aria-label={t("切换城")}>
            <Mark id={c.id} size={36} />
            <span className="grow">
              <b>{c.name}</b>
              <span>{role}</span>
            </span>
            <Ico name="down" size={18} />
          </button>
          <nav className="cu-nav" aria-label={title}>
            {sections.map((s) => (
              <a key={s.key} href={`${base}/${s.key}`} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}>
                <Ico name={s.icon} />
                <span className="grow">{s.label}</span>
                {badge(s.key) ? <i className="cu-badge">{badge(s.key)}</i> : null}
              </a>
            ))}
            {renderSlot("curate.section", navOwner)}
          </nav>
          <span className="grow" />
          {/* pol: said only when something is wrong, as the embassy does */}
          {online ? null : (
            <p className="cu-net off">
              <i />
              {t("离线")}
            </p>
          )}
        </aside>
        <header className="cu-phead">
          <button type="button" className="home" data-home aria-label={t("返回桌面")}>
            <Chevron />
          </button>
          <button type="button" className="cu-switch" onClick={() => setSheet({ kind: "cities", role })} aria-label={t("切换城")}>
            <Mark id={c.id} size={30} />
            <b>{c.name}</b>
            <Ico name="down" size={16} />
          </button>
          {online ? null : <span className="cu-tag">{t("离线")}</span>}
        </header>
        <main className="cu-scroll" ref={scroller}>
          {wait.length && nav !== "inbox" ? (
            <a className="cu-banner" href={`${base}/inbox`}>
              <Ico name="inbox" size={19} />
              <span className="grow">{t("{n} 场活动等你审核", { n: wait.length })}</span>
              <Ico name="go" size={18} />
            </a>
          ) : null}
          {body}
        </main>
        <nav className="cu-tabs" aria-label={title}>
          {sections.map((s) => (
            <a key={s.key} href={`${base}/${s.key}`} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}>
              <span className="cu-ti">
                <Ico name={s.icon} size={24} />
                {badge(s.key) ? <i className="cu-badge">{badge(s.key)}</i> : null}
              </span>
              <span className="cu-tl">{s.label}</span>
            </a>
          ))}
          {renderSlot("curate.section", tabOwner)}
        </nav>
      </div>
      <Sheets k={k} spec={sheet} close={() => setSheet(null)} />
    </div>
  );
}
