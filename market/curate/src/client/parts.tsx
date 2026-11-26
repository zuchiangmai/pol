/* 策展每一区都用的零件：日子的小方块、标题行、一场的名字和主办、一场现在能走的几步（stepsOf）、审核状态和小标记（Tags）。
   一场能走的几步，抽屉底下、一行的状态下拉、底下那一条都照这一份（负责人 2026-11-09） */

import type { ReactNode } from "react";
import type { CurateEvent } from "../model.ts";
import { Ico } from "./icons.tsx";
import type { Kit, T } from "./kit.ts";
import { clock, dayLabel, over, phase, wall, wallFmt } from "./lib/ev.ts";

export const titleOf = (t: T, e: CurateEvent): string => e.title || t("未命名");
export const hostName = (k: Kit, e: CurateEvent): string => (e.src ? e.src.host || e.src.group : k.nameOf(e.host));
export const startOf = (e: CurateEvent): string => {
  const w = wall(e.start, e.tz);
  return `${dayLabel(w)} ${clock(w)}`;
};

export function DateTile({ e }: { readonly e: CurateEvent }): ReactNode {
  const w = wall(e.start, e.tz);
  return (
    <span className="cu-date" aria-hidden="true">
      <small>{wallFmt(w, { month: "short" })}</small>
      <strong>{w.d}</strong>
    </span>
  );
}

export function Head({
  title,
  sub,
  children,
}: {
  readonly title: string;
  readonly sub?: string | null;
  readonly children?: ReactNode;
}): ReactNode {
  return (
    <header className="cu-head">
      <h1>{title}</h1>
      {sub ? <span className="cu-sub">{sub}</span> : null}
      <span className="grow" />
      {children}
    </header>
  );
}

export function Find({
  t,
  q,
  setQ,
  label,
}: {
  readonly t: T;
  readonly q: string;
  readonly setQ: (q: string) => void;
  readonly label?: string;
}): ReactNode {
  const ph = label ?? t("搜索活动");
  return (
    <label className="cu-find">
      <Ico name="search" size={17} />
      <input className="field" type="search" value={q} placeholder={ph} aria-label={ph} onChange={(ev) => setQ(ev.target.value)} />
    </label>
  );
}

/** One step an event can take now: what it is called, whether it is the main one, and what it does to a list of them. */
export interface Step {
  readonly key: string;
  readonly main?: boolean;
  readonly danger?: boolean;
  readonly icon?: boolean;
  readonly label: string;
  /** False when it was not done (a sheet closed unsigned). */
  readonly run: (list: readonly CurateEvent[]) => Promise<unknown>;
}

/* 一场现在能走的几步，抽屉底下、一行的状态下拉、底下那一条都照这一份（负责人 2026-11-09）：
   待审核 通过、驳回；已发布 撤回；驳回了的 改为通过；撤回了的 恢复发布；删了的 恢复。驳回、撤回是同一张纸（sheets.tsx 的 SendBack），没签就关上给回 false。
   run 拿同一步的几场：通过、驳回、撤回一场签一条（模型的 pass、decline）；恢复一场一场来 */
export const ORDER = ["pass", "back", "repass", "relist", "off", "restore", "trash"];
export function trashStep(k: Kit): Step {
  const { t } = k;
  return {
    key: "trash",
    danger: true,
    label: t("删除", { $ctx: "按钮：删除这一场活动，各个应用都不再显示，可以在「已删除」里恢复" }),
    run: (list) => new Promise<boolean>((done) => k.open({ kind: "trash", list, done })),
  };
}
export function stepsOf(k: Kit, e: CurateEvent): Step[] {
  const { t } = k;
  /* A closed city (zumind 0184): no step at all, as each one signs a record to it */
  if (k.closed) return [];
  if (e.trash)
    return [
      {
        key: "restore",
        main: true,
        label: t("恢复", { $ctx: "按钮：把删除了的活动放回原来的地方" }),
        run: async (l) => {
          for (const x of l) await k.a.bin(x, false);
        },
      },
    ];
  /* pol: an event the city keeps from V0.2 (e.archived) stays as V0.2 left it for review until its host upgrades,
     but curators/coordinators can delete (ev/trash) and restore it */
  if (e.archived) return [];
  const pass = (l: readonly CurateEvent[]): Promise<boolean> => k.a.pass(l);
  const back = (l: readonly CurateEvent[]): Promise<boolean> => new Promise((done) => k.open({ kind: "back", list: l, done }));
  if (e.review === "wait")
    return [
      { key: "pass", main: true, icon: true, label: t("通过", { $ctx: "按钮：让这一场进城的日历" }), run: pass },
      { key: "back", label: t("驳回", { $ctx: "按钮：不让这一场进城的日历" }), run: back },
    ];
  if (e.review === "ok") return [{ key: "off", label: t("撤回", { $ctx: "按钮：把通过了的活动从城的日历上撤下来" }), run: back }];
  if (e.review === "no")
    return [
      e.everListed
        ? { key: "relist", main: true, icon: true, label: t("恢复发布", { $ctx: "按钮：把撤回了的活动放回城的日历" }), run: pass }
        : { key: "repass", main: true, icon: true, label: t("改为通过", { $ctx: "按钮：驳回了的活动改为通过，进城的日历" }), run: pass },
    ];
  return [];
}

/* 状态的小标记，颜色全应用一套（负责人 2026-11-09）：黄 待审核、绿 已发布、红 已驳回、橙 已撤回；灰 已取消、已结束。
   列表里只摆和这一页不一样的：日历、待审核、已发布三页的审核状态都一样，不摆；已驳回那页分得出驳回和撤回；往期都结束了，不摆「已结束」 */
/* 一场的审核状态（删了的是已删除）：类名和字。一行最右边那个状态就是它，点开就是能走的几步 */
export function stateOf(t: T, e: CurateEvent): readonly [string, string] {
  if (e.trash) return ["dim", t("已删除", { $ctx: "活动的状态：策展删除了，各个应用都不再显示" })];
  return e.review === "wait"
    ? ["wait", t("待审核", { $ctx: "活动的审核状态：交给城里审、还没审" })]
    : e.review === "ok"
      ? ["pass", t("已发布", { $ctx: "活动的审核状态：进了城的日历" })]
      : e.review === "no"
        ? e.everListed
          ? ["off", t("已撤回", { $ctx: "活动的审核状态：进过城的日历、又撤下来了" })]
          : ["no", t("已驳回", { $ctx: "活动的审核状态：没让进城的日历" })]
        : ["dim", ""];
}
export function Tags({
  k,
  e,
  review = false,
  ended = true,
}: {
  readonly k: Kit;
  readonly e: CurateEvent;
  readonly review?: boolean;
  readonly ended?: boolean;
}): ReactNode {
  const { t } = k;
  const p = phase(e, k.now);
  const st = e.review ? stateOf(t, { ...e, trash: null }) : null;
  return (
    <>
      {review && st ? <i className={`cu-tag cu-st ${st[0]}`}>{st[1]}</i> : null}
      {p === "cancelled" ? (
        <i className="cu-tag">{t("已取消", { $ctx: "活动的状态" })}</i>
      ) : over(e, k.now) ? (
        ended ? (
          <i className="cu-tag">{t("已结束", { $ctx: "活动的状态：结束了" })}</i>
        ) : null
      ) : null}
    </>
  );
}
