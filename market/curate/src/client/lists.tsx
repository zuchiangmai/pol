/* 待审核、已驳回、已发布、日历、已删除：同一种一行（Row）、同一个抽屉（drawer.tsx），能走的几步、一行的菜单、多选都照 stepsOf 这一份。
   一行是对齐的几列：勾、日子、名字和一行灰字（主办 · 几点 · 在哪）、已取消、已结束这类小标记、最右边的审核状态（本身是下拉，点开就是能走的几步）；
   别的小标记都在抽屉里（负责人 2026-11-09）。勾了几场，底下浮一条（Bulk，部件库的 BulkBar），状态不一样的每一步写着办几场。
   待审核、日历顶上一个搜索框：标题、地点、主办的名字里有这几个字的（lib/ev.ts 的 findEvents），几页一起找，页上的数跟着变；
   搜的时候「已发布」不止最近 14 天，通过了的都找。日历的往期按月分组（月份带年），月里照旧按天。
   pol: an approved event is 已发布 here as its hosts see it in 活动 (one word for one state); 通过 is the step that makes it so */

import { fmt } from "@pol/ui/helpers";
import { BulkBar } from "@pol/ui-kit/bulk-bar";
import { Button } from "@pol/ui-kit/button";
import { Menu } from "@pol/ui-kit/menu";
import { Switch } from "@pol/ui-kit/switch";
import { type ReactNode, useEffect, useId, useRef, useState } from "react";
import type { CurateEvent } from "../model.ts";
import { Drawer } from "./drawer.tsx";
import { Ico } from "./icons.tsx";
import type { Kit } from "./kit.ts";
import { dayLabel, findEvents, monthLabel, over, type Wall, wall } from "./lib/ev.ts";
import { DateTile, Find, Head, hostName, ORDER, type Step, startOf, stateOf, stepsOf, Tags, titleOf, trashStep } from "./parts.tsx";

/** 「已发布」列还没结束的，和结束不到这么久的 */
const RECENT = 14 * 864e5;

/* 等审的先排还没开始的（近的在前），已经过去的放在后面（近的在前） */
const soonest =
  (now: number) =>
  (a: CurateEvent, b: CurateEvent): number =>
    Number(over(a, now)) - Number(over(b, now)) || (over(a, now) ? b.start - a.start : a.start - b.start);

interface Pick {
  readonly keep: CurateEvent[];
  readonly all: boolean;
  has(id: string): boolean;
  toggle(id: string): void;
  toggleAll(): void;
  drop(done: readonly CurateEvent[]): void;
  clear(): void;
}

/* 多选：只算现在列着的（搜出来的就是那几场）；换一页、改了搜的字就清空（reset 是这两样拼起来的）。策展的列表不分页，列着的就是全部 */
function usePick(list: readonly CurateEvent[], reset: string): Pick {
  const [picked, setPicked] = useState<ReadonlySet<string>>(() => new Set());
  /* 换一页、改了搜的字（reset）就清空 */
  useEffect(() => {
    void reset;
    setPicked(new Set());
  }, [reset]);
  const keep = list.filter((e) => picked.has(e.id));
  const all = list.length > 0 && keep.length === list.length;
  return {
    keep,
    all,
    has: (id) => picked.has(id),
    toggle: (id) =>
      setPicked((s) => {
        const n = new Set(s);
        if (n.has(id)) n.delete(id);
        else n.add(id);
        return n;
      }),
    toggleAll: () => setPicked(all ? new Set() : new Set(list.map((e) => e.id))),
    drop: (done) =>
      setPicked((s) => {
        const n = new Set(s);
        for (const e of done) n.delete(e.id);
        return n;
      }),
    clear: () => setPicked(new Set()),
  };
}

/* 一行：勾、日子、名字和一行灰字（主办 · 几点 · 在哪）、已取消 / 已结束这类小标记（Tags）、最右边审核状态。
   审核状态本身就是下拉（像 Linear、Notion 的状态格）：点开列这一场能走的几步，没有单独的「改状态」（负责人 2026-11-09）。
   每一行同一套列（curate.css 的 .cu-inbox）；点勾、点菜单以外的地方打开抽屉。
   菜单收起时把焦点还给状态：等焦点回来了再走这一步（万一没回来，过一会儿也走），驳回的纸才拿得到焦点
   pol: `plain` is the state every row of the page has (日历、已发布: pass); a row in it shows no state, and its one step,
   撤回, stays in the drawer and the bar below */
function Row({
  k,
  e,
  href,
  on,
  tags,
  pick,
  plain = "",
}: {
  readonly k: Kit;
  readonly e: CurateEvent;
  readonly href: string;
  readonly on: boolean;
  readonly tags: ReactNode;
  readonly pick: Pick;
  readonly plain?: string;
}): ReactNode {
  const { t } = k;
  const steps = stepsOf(k, e);
  const menuSteps = e.trash || k.closed ? steps : [...steps, trashStep(k)];
  const st = stateOf(t, e);
  const quiet = st[0] === plain;
  const later = useRef<(() => unknown) | null>(null);
  const go = (): void => {
    const f = later.current;
    later.current = null;
    f?.();
  };
  const items = menuSteps.map((s) => ({
    label: s.label,
    ...(s.danger ? { danger: true } : {}),
    onSelect: () => {
      later.current = k.run(() => s.run([e]));
      setTimeout(go, 300);
    },
  }));
  return (
    <li className={on ? "on" : ""}>
      {k.closed ? null : <input type="checkbox" aria-label={titleOf(t, e)} checked={pick.has(e.id)} onChange={() => pick.toggle(e.id)} />}
      <a className="cu-plain cu-row" href={href}>
        <DateTile e={e} />
        <span className="cu-what">
          <b dir="auto">{titleOf(t, e)}</b>
          <span className="m" dir="auto">
            {hostName(k, e)} · {startOf(e)}
            {e.place ? ` · ${e.place}` : ""}
          </span>
        </span>
        <span className="cu-stcol">{tags}</span>
      </a>
      {quiet ? (
        items.length ? (
          <Menu
            trigger={
              <button type="button" className="cu-ib cu-row-more" onFocus={go} aria-label={t("更多操作")}>
                <Ico name="more" size={16} />
              </button>
            }
            items={items}
          />
        ) : null
      ) : items.length ? (
        <Menu
          trigger={
            <button
              type="button"
              className={`cu-tag cu-st cu-pill ${st[0]}`}
              onFocus={go}
              aria-label={t("状态：{state}，点开修改", { state: st[1] })}
            >
              {st[1]}
              <Ico name="down" size={14} />
            </button>
          }
          items={items}
        />
      ) : (
        <i className={`cu-tag cu-st ${st[0]}`}>{st[1]}</i>
      )}
    </li>
  );
}

/* 列表顶上一行：全选（只选列着的）
   pol: where the tabs above already say how many (待审核、日历), it says only 全选: each number is said once */
function ListHead({ k, pick, children }: { readonly k: Kit; readonly pick: Pick; readonly children?: ReactNode }): ReactNode {
  const { t } = k;
  /* In a closed city nothing is done to the events, so there is nothing to pick them for */
  if (k.closed) return children ? <div className="cu-lhead">{children}</div> : null;
  return (
    <label className="cu-lhead">
      <input
        type="checkbox"
        aria-label={t("全选")}
        checked={pick.all}
        ref={(el) => {
          if (el) el.indeterminate = !pick.all && pick.keep.length > 0;
        }}
        onChange={pick.toggleAll}
      />
      <span>{children || t("全选")}</span>
    </label>
  );
}

/* 勾了几场：底下浮一条（部件库的 BulkBar），「已选 N 场」和这几场能走的几步；选的状态不一样时，每一步写着能办几场，只办那几场。
   放在列表那一栏的最后、贴着这一栏的底（curate.css），不压在抽屉、手机底下一排键上，滚到底也不挡最后一行 */
function Bulk({ k, pick }: { readonly k: Kit; readonly pick: Pick }): ReactNode {
  const { t } = k;
  const n = pick.keep.length;
  if (!n || k.closed) return null;
  const by = new Map<string, Step & { list: CurateEvent[] }>();
  for (const e of pick.keep)
    for (const s of stepsOf(k, e)) {
      let held = by.get(s.key);
      if (!held) {
        held = { ...s, list: [] };
        by.set(s.key, held);
      }
      held.list.push(e);
    }
  const trashable = pick.keep.filter((e) => !e.trash);
  if (trashable.length) by.set("trash", { ...trashStep(k), list: trashable });
  const steps = [...by.values()].sort((a, b) => ORDER.indexOf(a.key) - ORDER.indexOf(b.key));
  return (
    <BulkBar label={t("已选 {n} 场", { n })} onClear={pick.clear} clearLabel={t("取消选择")}>
      {steps.map((s) => (
        <Button
          key={s.key}
          variant={s.danger ? "danger" : s.main ? "primary" : "secondary"}
          onClick={k.run(async () => {
            if ((await s.run(s.list)) !== false) pick.drop(s.list);
          })}
        >
          {s.list.length === n
            ? s.label
            : t("{action}（{n}）", { $ctx: "底下那一条的按钮：这一步，和勾了的里面能办的有几场", action: s.label, n: s.list.length })}
        </Button>
      ))}
    </BulkBar>
  );
}

/* ---------- 待审：等审的像收件箱；旁边两页：驳回、撤回了的，通过了的（还没结束、刚结束的）。驳回、撤回共用一句理由 ---------- */
export function Inbox({ k, item, section }: { readonly k: Kit; readonly item: string; readonly section: string }): ReactNode {
  const { t, evs, base, now } = k;
  const q = k.useStore((s) => s.inboxQuery);
  const setQ = k.ui.setInboxQuery;
  const found = findEvents(evs, q, k.nameOf);
  const finding = q.trim() !== "";
  const wait = found.filter((e) => e.review === "wait").sort(soonest(now));
  const back = found.filter((e) => e.review === "no").sort((a, b) => b.reviewAt - a.reviewAt);
  const ok = found.filter((e) => e.review === "ok" && (finding || !over(e, now) || (e.end || e.start) > now - RECENT)).sort(soonest(now));
  const returned = section === "returned";
  const passed = section === "passed";
  const list = returned ? back : passed ? ok : wait;
  const pick = usePick(list, `${section}\n${q}`);
  const sel = evs.find((e) => e.id === item) || null;
  const label: Readonly<Record<string, string>> = {
    inbox: t("待审核", { $ctx: "标题：交给城里审、还没通过的活动" }),
    returned: t("已驳回", { $ctx: "标题：审过、没让进城的日历的活动，和从日历上撤回的" }),
    passed: t("已发布", { $ctx: "标题：通过了、进了城的日历的活动" }),
  };
  /* 待审核一直在；另外两页没有的不摆（正看着的除外） */
  const tabs = (
    [
      ["inbox", wait.length],
      ["returned", back.length],
      ["passed", ok.length],
    ] as const
  ).filter(([key, n]) => key === "inbox" || n || section === key);
  const empty = finding ? t("未找到相关的活动") : returned ? t("暂无已驳回的活动") : passed ? t("暂无已发布的活动") : t("暂无待审核的活动");
  return (
    <>
      <Head title={t("待审核", { $ctx: "策展的一区：交给城里审、还没通过的活动" })}>
        <Find t={t} q={q} setQ={setQ} />
      </Head>
      <nav className="cu-seg" aria-label={t("待审核", { $ctx: "策展的一区：交给城里审、还没通过的活动" })}>
        {tabs.map(([key, n]) => (
          <a key={key} href={`${base}/${key}`} className={section === key ? "on" : ""} aria-current={section === key ? "page" : undefined}>
            {label[key]}
            {n ? <i className={key === "inbox" ? "cu-badge" : undefined}>{fmt.number(n)}</i> : null}
          </a>
        ))}
      </nav>
      <div className="cu-split" data-item={sel ? "1" : ""}>
        <div className="cu-listcol">
          {list.length ? (
            <>
              <div className="cu-card cu-flush">
                <ListHead k={k} pick={pick} />
                <ul className="cu-rows cu-inbox">
                  {list.map((e) => (
                    <Row
                      key={e.id}
                      k={k}
                      e={e}
                      pick={pick}
                      href={`${base}/${section}/${e.id}`}
                      on={sel?.id === e.id}
                      tags={<Tags k={k} e={e} />}
                      plain={passed ? "pass" : ""}
                    />
                  ))}
                </ul>
              </div>
              <Bulk k={k} pick={pick} />
            </>
          ) : (
            <p className="cu-empty">{empty}</p>
          )}
        </div>
        {sel ? <Drawer k={k} e={sel} list={list} section={section} slots /> : null}
      </div>
    </>
  );
}

/* ---------- 日历：进了城的日历的，按天排；即将、往期两页。点开能撤回、加减主办 ---------- */
export function Calendar({ k, item }: { readonly k: Kit; readonly item: string }): ReactNode {
  const { t, evs, base, now, c } = k;
  const allowId = useId();
  const sel = evs.find((e) => e.id === item) || null;
  /* 地址里点开的是往期的一场：打开就在往期那一页 */
  const calendarTab = k.useStore((s) => s.calendarTab);
  const past = calendarTab === "auto" ? !!sel && over(sel, now) : calendarTab === "past";
  const setPast = (next: boolean): void => k.ui.setCalendarTab(next ? "past" : "upcoming");
  const q = k.useStore((s) => s.calendarQuery);
  const setQ = k.ui.setCalendarQuery;
  const on = findEvents(evs, q, k.nameOf).filter((e) => e.review === "ok");
  const up = on.filter((e) => !over(e, now)).sort((a, b) => a.start - b.start);
  const old = on.filter((e) => over(e, now)).sort((a, b) => b.start - a.start);
  const list = past ? old : up;
  const pick = usePick(list, `${past}\n${q}`);
  /* 按天分组；往期再按月分组（一个月一个带年的标题） */
  const days: { key: string; w: Wall; list: CurateEvent[]; month: boolean }[] = [];
  for (const e of list) {
    const w0 = wall(e.start, e.tz);
    let d = days[days.length - 1];
    if (!d || d.key !== w0.key) {
      d = { key: w0.key, w: w0, list: [], month: past && (!d || d.key.slice(0, 7) !== w0.key.slice(0, 7)) };
      days.push(d);
    }
    d.list.push(e);
  }
  return (
    <>
      <Head title={t("日历", { $ctx: "策展的一区：进了城的日历的活动" })} sub={t("{city} 的日历", { city: c.name })}>
        <Find t={t} q={q} setQ={setQ} />
      </Head>
      <div className="cu-card cu-policy">
        <div className="cu-policy-t">
          <label htmlFor={allowId}>{t("允许访客发布日历活动")}</label>
          <span className="m">{t("发布的活动直接进入日历")}</span>
        </div>
        <Switch
          id={allowId}
          disabled={k.closed}
          checked={c.allowVisitors}
          onCheckedChange={(on) => void k.run(() => k.a.setAllowVisitors(on))()}
        />
      </div>
      <div className="cu-seg" role="tablist" aria-label={t("日历", { $ctx: "策展的一区：进了城的日历的活动" })}>
        <button type="button" role="tab" aria-selected={!past} className={past ? "" : "on"} onClick={() => setPast(false)}>
          {t("即将举行")}
          <i>{up.length}</i>
        </button>
        <button type="button" role="tab" aria-selected={past} className={past ? "on" : ""} onClick={() => setPast(true)}>
          {t("往期")}
          <i>{old.length}</i>
        </button>
      </div>
      <div className="cu-split" data-item={sel ? "1" : ""}>
        <div className="cu-listcol">
          {days.length ? (
            <>
              <ListHead k={k} pick={pick} />
              {days.map((d) => (
                <section key={d.key} className="cu-day">
                  {d.month ? <h2 className="cu-month">{monthLabel(d.w)}</h2> : null}
                  <h3>{dayLabel(d.w)}</h3>
                  <div className="cu-card cu-flush">
                    <ul className="cu-rows cu-inbox">
                      {d.list.map((e) => (
                        <Row
                          key={e.id}
                          k={k}
                          e={e}
                          pick={pick}
                          href={`${base}/calendar/${e.id}`}
                          on={sel?.id === e.id}
                          tags={<Tags k={k} e={e} ended={!past} />}
                          plain="pass"
                        />
                      ))}
                    </ul>
                  </div>
                </section>
              ))}
              <Bulk k={k} pick={pick} />
            </>
          ) : (
            <p className="cu-empty">{q.trim() ? t("未找到相关的活动") : past ? t("暂无往期活动") : t("暂无即将举行的活动")}</p>
          )}
        </div>
        {sel ? <Drawer k={k} e={sel} list={list} section="calendar" slots /> : null}
      </div>
    </>
  );
}

/* ---------- 已删除：删除了的活动各个应用都不再显示，只列在这里，删得近的在前；恢复就回到删之前的样子（待审、日历、已驳回） ---------- */
export function Trash({ k, item, bin }: { readonly k: Kit; readonly item: string; readonly bin: readonly CurateEvent[] }): ReactNode {
  const { t, base } = k;
  const sel = bin.find((e) => e.id === item) || null;
  const pick = usePick(bin, "trash");
  const title = t("已删除", { $ctx: "策展的一区：删除了的活动，各个应用都不再显示，可以恢复" });
  return (
    <>
      <Head title={title} />
      <div className="cu-split" data-item={sel ? "1" : ""}>
        <div className="cu-listcol">
          {bin.length ? (
            <>
              <div className="cu-card cu-flush">
                <ListHead k={k} pick={pick}>
                  {t("{n} 场已删除", { n: bin.length })}
                </ListHead>
                <ul className="cu-rows cu-inbox">
                  {bin.map((e) => (
                    <Row
                      key={e.id}
                      k={k}
                      e={e}
                      pick={pick}
                      href={`${base}/trash/${e.id}`}
                      on={sel?.id === e.id}
                      tags={<Tags k={k} e={e} />}
                    />
                  ))}
                </ul>
              </div>
              <Bulk k={k} pick={pick} />
            </>
          ) : (
            <p className="cu-empty">{t("暂无已删除的活动")}</p>
          )}
        </div>
        {sel ? <Drawer k={k} e={sel} list={bin} section="trash" slots={false} /> : null}
      </div>
    </>
  );
}
