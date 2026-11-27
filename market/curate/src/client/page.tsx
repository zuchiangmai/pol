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

import { fmt } from "@pol/ui/helpers";
import { Chevron } from "@pol/ui-kit/chevron";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { EmptyState, PageSkeleton } from "@pol/ui-kit/page-state";
import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { Ico, type IconName, Mark } from "./icons.tsx";
import { binned, type CurateProps, cityEvents, type Kit, reviewed, type T } from "./kit.ts";
import { Calendar, Inbox, Trash } from "./lists.tsx";
import { Log, Places } from "./more.tsx";
import { Head } from "./parts.tsx";
import { type SheetSpec, Sheets } from "./sheets.tsx";
import "@pol/ui-kit/kiln.css";
import "./curate.css";

interface SectionItem {
  readonly key: string;
  readonly icon: IconName;
  readonly label: string;
  readonly tab?: boolean;
}

const SECTIONS = (t: T): readonly SectionItem[] => [
  { key: "inbox", icon: "inbox", label: t("待审核", { $ctx: "策展的一区：交给城里审、还没通过的活动" }), tab: true },
  { key: "calendar", icon: "calendar", label: t("日历", { $ctx: "策展的一区：进了城的日历的活动" }), tab: true },
  { key: "places", icon: "pin", label: t("地点", { $ctx: "策展的一区：这座城的常用地点" }), tab: true },
  { key: "log", icon: "log", label: t("记录", { $ctx: "策展的一区：凭策展的权限签过的记录" }) },
  { key: "trash", icon: "trash", label: t("已删除", { $ctx: "策展的一区：删除了的活动，各个应用都不再显示，可以恢复" }) },
];
const MORE = "more";

export function CuratePage(props: CurateProps): ReactNode {
  const { useCurate, useNames, useClock, useCity, useApps, useFile, go, toast, renderSlot, renderFactorySlot, sub, t } = props;
  const loaded = useCurate((s) => s.loaded);
  const c = useCurate(reviewed);
  const office = useCurate((s) => s.office);
  const me = useCurate((s) => s.me);
  const world = useCurate((s) => s.world);
  const log = useCurate((s) => s.log);
  const nameOf = useNames((n) => n);
  const now = useClock((n) => n);
  const ready = useCity((x) => x.loaded);
  const closed = useCity((x) => x.closed !== undefined);
  /* The city the city service says the person curates: while the two disagree, do not say they hold no office */
  const theirs = useCity((x) => (x.roles.includes("coordinator") || x.roles.includes("curator") ? x.did : ""));
  const title = useApps((apps) => apps.find((a) => a.name === "curate")?.title ?? t("策展"));
  const plain = <PageBar title={title} picture={<Picture art="pinakotheke" />} back={{ label: t("返回桌面"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { art: "pinakotheke" } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});
  const [sheet, setSheet] = useState<SheetSpec | null>(null);
  /* 放进位置时给的 props 要一直是同一个对象：不然每次重画，放进来的那几块都跟着重画 */
  const owners = useRef(new Map<string, object>());
  const scroller = useRef<HTMLElement>(null);
  const parts = (sub || "").split("/");
  const first = parts[0] ?? "";
  const isCity = first.startsWith("did:") || /^[0-9a-f]{16,64}$/.test(first);
  const cid = isCity ? first : "";
  const section0 = (isCity ? parts[1] : parts[0]) ?? "";
  const item = (isCity ? parts[2] : parts[1]) ?? "";
  const differ = !c && (cid ? theirs === cid : theirs !== "");
  const opening = !ready || !loaded || differ;
  const evs = useMemo(() => cityEvents(world), [world]);
  const bin = useMemo(() => binned(world), [world]);
  /* 地址里的城不是当前这座：回到本城策展首页 */
  useEffect(() => {
    if (cid && c && cid !== c.id) go("/curate");
    else if (cid && !c && !opening) go("/curate");
  }, [cid, c, opening, go]);
  /* 换了城、换了一区，从顶上看起 */
  useEffect(() => {
    void c?.id;
    void section0;
    if (scroller.current) scroller.current.scrollTop = 0;
  }, [c?.id, section0]);

  /* pol: no office is said until the app has read the city once (loaded), as the embassy waits */
  if (!c)
    return (
      <div className="frame cu-frame">
        {bar}
        {line}
        {opening ? (
          <PageSkeleton variant="workbench" label={title} />
        ) : (
          <div className="cu-nocity">
            <EmptyState
              title={t("仅协调者和策展人可访问")}
              action={
                <button type="button" className="cu-b primary" onClick={() => go("/")}>
                  {t("返回桌面")}
                </button>
              }
            />
          </div>
        )}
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
  const k: Kit = {
    t,
    me,
    c,
    closed,
    base,
    evs,
    now,
    nameOf,
    useFile,
    useStore: props.useStore,
    ui: props.actions,
    go,
    toast,
    renderSlot,
    a: props,
    open: setSheet,
    run,
    owner,
  };
  const role = office === "coordinator" ? t("协调者") : t("策展人");
  const navOwner = owner(`nav:${c.id}:${nav}`, () => ({ sub: nav, place: "nav" as const, city: c.id, base }));
  const paneOwner = owner(`pane:${c.id}:${nav}:${item}`, () => ({ sub: nav, place: "pane" as const, city: c.id, base, item }));
  /* 「已删除」有删除了的才出现（正看着它的时候也留着） */
  const sections = SECTIONS(t).filter((s) => s.key !== "trash" || bin.length || nav === "trash");
  const tabs = sections.filter((s) => s.tab);
  const rest = sections.filter((s) => !s.tab);
  const countOf = (key: string): number => (key === "trash" && nav !== "trash" ? bin.length : 0);
  const fromMore = nav !== MORE && !tabs.some((s) => s.key === nav);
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
    ) : nav === MORE ? (
      <MoreSections t={t} sections={rest} countOf={countOf} base={base} navOwner={navOwner} renderSlot={renderSlot} />
    ) : (
      renderSlot("curate.section", paneOwner)
    );
  const cur = (key: string): "page" | undefined => (nav === key ? "page" : undefined);
  const navRow = (s: SectionItem): ReactNode => (
    <a key={s.key} href={`${base}/${s.key}`} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}>
      <Ico name={s.icon} />
      <span className="grow">{s.label}</span>
      {badge(s.key) ? (
        <i className="cu-badge">{badge(s.key)}</i>
      ) : countOf(s.key) ? (
        <span className="cu-cnt">{fmt.number(countOf(s.key))}</span>
      ) : null}
    </a>
  );
  return (
    <div className="frame cu-frame">
      {bar}
      {line}
      <div className="cu">
        <aside className="cu-rail">
          <div className="cu-standing">
            <Mark id={c.id} size={34} />
            <span className="grow">
              <b>{c.name}</b>
              <span>{role}</span>
            </span>
          </div>
          <nav className="cu-nav" aria-label={title}>
            <div className="cu-group">{tabs.map(navRow)}</div>
            <div className="cu-group">
              {rest.map(navRow)}
              {renderSlot("curate.section", navOwner)}
            </div>
          </nav>
        </aside>
        <main className="cu-scroll" ref={scroller}>
          <div className="cu-body">
            {fromMore ? (
              <a className="cu-back cu-moreback" href={`${base}/${MORE}`}>
                <Chevron />
                {t("更多", { $ctx: "策展手机底栏：列出更多分区" })}
              </a>
            ) : null}
            {wait.length && nav !== "inbox" ? (
              <a className="cu-banner" href={`${base}/inbox`}>
                <Ico name="inbox" size={19} />
                <span className="grow">{t("{n} 场活动等你审核", { n: wait.length })}</span>
                <Ico name="go" size={18} />
              </a>
            ) : null}
            {body}
          </div>
        </main>
        <nav className="cu-tabs" aria-label={title}>
          {tabs.map((s) => (
            <a key={s.key} href={`${base}/${s.key}`} className={nav === s.key ? "on" : ""} aria-current={cur(s.key)}>
              <span className="cu-ti">
                <Ico name={s.icon} size={24} />
                {badge(s.key) ? <i className="cu-badge">{badge(s.key)}</i> : null}
              </span>
              <span className="cu-tl">{s.label}</span>
            </a>
          ))}
          <a href={`${base}/${MORE}`} className={nav === MORE || fromMore ? "on" : ""} aria-current={cur(MORE)}>
            <span className="cu-ti">
              <Ico name="grid" size={24} />
            </span>
            <span className="cu-tl">{t("更多", { $ctx: "策展手机底栏：列出更多分区" })}</span>
          </a>
        </nav>
      </div>
      <Sheets k={k} spec={sheet} close={() => setSheet(null)} />
    </div>
  );
}

/* 手机底栏「更多」：记录、已删除（若有）与插件放进来的分区（如 Social Layer） */
function MoreSections({
  t,
  sections,
  countOf,
  base,
  navOwner,
  renderSlot,
}: {
  readonly t: T;
  readonly sections: readonly SectionItem[];
  readonly countOf: (key: string) => number;
  readonly base: string;
  readonly navOwner: { readonly sub: string; readonly place: "nav"; readonly city: string; readonly base: string };
  readonly renderSlot: CurateProps["renderSlot"];
}): ReactNode {
  return (
    <>
      <Head title={t("更多", { $ctx: "策展手机底栏：列出更多分区" })} />
      <div className="cu-card cu-flush cu-more">
        <div className="cu-more-list">
          {sections.map((s) => (
            <a key={s.key} href={`${base}/${s.key}`}>
              <Ico name={s.icon} />
              <span className="grow">{s.label}</span>
              {countOf(s.key) ? <span className="cu-cnt">{fmt.number(countOf(s.key))}</span> : null}
              <Ico name="go" size={16} />
            </a>
          ))}
          {renderSlot("curate.section", navOwner)}
        </div>
      </div>
    </>
  );
}
