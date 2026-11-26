// 空间's page: schedule grid (`时间表`), space directory (`空间`), personal
// bookings & requests (`我的`), and office review list (`待审核`).
// Pure-props React components registered in `main` under `spaces`.

import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { EmptyState, PageSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { Unsent } from "@pol/ui-kit/unsent";
import { type FormEvent, type ReactNode, useId, useState } from "react";
import {
  type CityHold,
  type CitySpace,
  HOLD_TITLE_MAX,
  REVIEW_WHY_MAX,
  SPACE_ABOUT_MAX,
  SPACE_HOURS_MAX,
  SPACE_NAME_MAX,
  SPACE_PLACE_MAX,
  type SpaceKind,
  type SpaceRule,
  type SpacesBoard,
  type SpacesModel,
} from "../model.ts";
import { boundsOfYmd, DAY_MS, epochOf, HOUR_END, HOUR_START, halfHourOptions, hmOf, ymdOf } from "./time.ts";
import "@pol/ui-kit/kiln.css";
import "./spaces.css";

export interface SpacesFace {
  readonly hooks: {
    readonly board: Source<SpacesBoard>;
  };
  readonly saveSpace: SpacesModel["saveSpace"];
  readonly removeSpace: SpacesModel["removeSpace"];
  readonly book: SpacesModel["book"];
  readonly cancelHold: SpacesModel["cancelHold"];
  readonly reviewHold: SpacesModel["reviewHold"];
}

export type SpacesProps = MainProps<SpacesFace, "spaces">;
type T = SpacesProps["t"];

type TabKey = "schedule" | "list" | "mine" | "review";
type KindFilter = "all" | "public" | "room";

type ModalState =
  | { readonly kind: "book"; readonly spaceId: string; readonly dayYmd: string; readonly startHm: string; readonly endHm: string }
  | { readonly kind: "hold"; readonly holdId: string }
  | { readonly kind: "space"; readonly edit?: CitySpace }
  | null;

const HOURS: readonly number[] = Array.from({ length: HOUR_END - HOUR_START }, (_, i) => HOUR_START + i);
const START_TIMES = halfHourOptions(8, 21);
const END_TIMES = halfHourOptions(9, 22);

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

function tabFromSub(sub: string | undefined, canManage: boolean): TabKey {
  const seg = (sub ?? "").split("/")[0] ?? "";
  if (seg === "list") return "list";
  if (seg === "mine") return "mine";
  if (seg === "review" && canManage) return "review";
  return "schedule";
}

function ruleLabel(rule: SpaceRule, t: T): string {
  if (rule === "direct") return t("直接预订");
  if (rule === "open") return t("开放");
  return t("需审核");
}

function sourceLabel(from: string, t: T): string {
  if (from === "events") return t("活动");
  if (from === "podcast") return t("播客");
  if (from === "tape") return t("录制");
  return "";
}

/**
 * The end of the day the city closed, in the viewer's zone; Infinity while it is open. A closed city stays as it was
 * on that day (zumind 0184): a booking that starts from then on was not held.
 */
function cutOf(closed: number | undefined, zone: number): number {
  return closed === undefined ? Number.POSITIVE_INFINITY : boundsOfYmd(ymdOf(closed, zone), zone)[1];
}

/** A booking the city's closing stopped: still standing, and due after the closing day. */
const notHeld = (h: CityHold, cut: number): boolean => h.standing !== "no" && h.start >= cut;

function liveSpaceStatus(
  sp: CitySpace,
  holds: readonly CityHold[],
  now: number,
  todayFrom: number,
  todayTo: number,
  zone: number,
  cut: number,
  t: T,
): { readonly busy: boolean; readonly label: string } {
  const todayOk = holds.filter((h) => h.space === sp.id && h.standing === "ok" && h.start < cut && h.end > todayFrom && h.start < todayTo);
  const current = todayOk.find((h) => now >= h.start && now < h.end);
  if (current) {
    return { busy: true, label: t("使用中 · {time} 空出", { time: hmOf(current.end, zone) }) };
  }
  if (sp.rule === "open") {
    return { busy: false, label: t("开放") };
  }
  const next = todayOk.find((h) => h.start > now);
  if (next) {
    return { busy: false, label: t("空闲 · 至 {time}", { time: hmOf(next.start, zone) }) };
  }
  return { busy: false, label: t("空闲") };
}

export function SpacesPage({
  useBoard,
  useCity,
  useApps,
  useName,
  renderFactorySlot,
  sub,
  go,
  toast,
  t,
  saveSpace,
  removeSpace,
  book,
  cancelHold,
  reviewHold,
}: SpacesProps): ReactNode {
  const board = useBoard((b) => b);
  const cityReady = useCity((c) => c.loaded);
  // A closed city (zumind 0184) can be viewed and not changed: no adding or editing spaces, no booking, cancelling or reviewing.
  const closedAt = useCity((c) => c.closed);
  const closed = closedAt !== undefined;
  const title = useApps((apps) => apps.find((a) => a.name === "spaces")?.title ?? t("空间"));

  const plain = <PageBar title={title} picture={<Picture art="tholos" />} back={{ label: t("返回桌面"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { art: "tholos" } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});

  const [dayOffset, setDayOffset] = useState(0);
  const [filter, setFilter] = useState<KindFilter>("all");
  const [modal, setModal] = useState<ModalState>(null);

  if (!cityReady || !board.loaded) {
    return (
      <div className="frame sp-frame">
        {bar}
        {line}
        <div className="sp-body">
          <PageSkeleton variant="page" label={title} />
        </div>
      </div>
    );
  }

  if (!board.city) {
    return (
      <div className="frame sp-frame">
        {bar}
        {line}
        <div className="sp-body">
          <EmptyState title={t("暂无所在的城")} />
        </div>
      </div>
    );
  }

  const tab = tabFromSub(sub, board.canManage);
  const cut = cutOf(closedAt, board.zone);
  const baseFrom = board.todayFrom || board.now;
  const viewFrom = baseFrom + dayOffset * DAY_MS;
  const viewTo = viewFrom + DAY_MS;
  const viewYmd = ymdOf(viewFrom, board.zone);

  const myCount = board.me ? board.holds.filter((h) => h.by === board.me).length : 0;
  const waitCount = board.holds.filter((h) => h.standing === "wait").length;

  const openBook = (spaceId?: string, hour = 14): void => {
    const first = spaceId ?? board.spaces[0]?.id ?? "";
    if (!first) return;
    const clamped = Math.max(HOUR_START, Math.min(21, hour));
    const startHm = `${String(clamped).padStart(2, "0")}:00`;
    const endHm = `${String(Math.min(22, clamped + 1)).padStart(2, "0")}:00`;
    setModal({ kind: "book", spaceId: first, dayYmd: viewYmd, startHm, endHm });
  };

  const switchTab = (next: TabKey): void => {
    go(next === "schedule" ? "/spaces" : `/spaces/${next}`);
  };

  return (
    <div className="frame sp-frame">
      {bar}
      {line}
      <main className="sp-body">
        <div className="sp-top">
          <nav className="seg sp-tabs" aria-label={t("视图")}>
            <button type="button" className={tab === "schedule" ? "sp-tab on" : "sp-tab"} onClick={() => switchTab("schedule")}>
              {t("时间表")}
            </button>
            <button type="button" className={tab === "list" ? "sp-tab on" : "sp-tab"} onClick={() => switchTab("list")}>
              {t("空间")}
            </button>
            <button type="button" className={tab === "mine" ? "sp-tab on" : "sp-tab"} onClick={() => switchTab("mine")}>
              {myCount > 0 ? `${t("我的")} (${fmt.number(myCount)})` : t("我的")}
            </button>
            {board.canManage ? (
              <button type="button" className={tab === "review" ? "sp-tab on" : "sp-tab"} onClick={() => switchTab("review")}>
                <span>{t("待审核")}</span>
                {waitCount > 0 ? <b className="sp-badge">{fmt.number(waitCount)}</b> : null}
              </button>
            ) : null}
          </nav>

          <div className="acts">
            {!closed && board.canManage && (tab === "list" || board.spaces.length === 0) ? (
              <button type="button" className="btn" onClick={() => setModal({ kind: "space" })}>
                {t("添加空间")}
              </button>
            ) : null}
            {!closed && board.spaces.length > 0 ? (
              <button type="button" className="btn accent" onClick={() => openBook()}>
                {t("预订时段")}
              </button>
            ) : null}
          </div>
        </div>

        {board.spaces.length === 0 && tab !== "mine" ? (
          <EmptyState
            title={t("暂无空间")}
            description={board.canManage && !closed ? t("添加公共空间、播客室或房间后即可开始排期") : undefined}
            action={
              board.canManage && !closed ? (
                <button type="button" className="btn accent" onClick={() => setModal({ kind: "space" })}>
                  {t("添加空间")}
                </button>
              ) : undefined
            }
          />
        ) : tab === "schedule" ? (
          <ScheduleSection
            board={board}
            dayOffset={dayOffset}
            setDayOffset={setDayOffset}
            viewFrom={viewFrom}
            viewTo={viewTo}
            filter={filter}
            setFilter={setFilter}
            closed={closed}
            cut={cut}
            onPickSlot={(spaceId, hour) => openBook(spaceId, hour)}
            onOpenHold={(holdId) => setModal({ kind: "hold", holdId })}
            t={t}
          />
        ) : tab === "list" ? (
          <SpacesListSection
            board={board}
            closed={closed}
            cut={cut}
            onBook={(spaceId) => openBook(spaceId, 14)}
            onEdit={(sp) => setModal({ kind: "space", edit: sp })}
            t={t}
          />
        ) : tab === "mine" ? (
          <MineSection board={board} closed={closed} cut={cut} cancelHold={cancelHold} toast={toast} t={t} />
        ) : (
          <ReviewSection board={board} closed={closed} cut={cut} useName={useName} reviewHold={reviewHold} toast={toast} t={t} />
        )}
      </main>

      {modal?.kind === "book" && !closed ? (
        <BookSheet board={board} initial={modal} onClose={() => setModal(null)} book={book} toast={toast} t={t} />
      ) : null}

      {modal?.kind === "hold" ? (
        <HoldDetailSheet
          board={board}
          holdId={modal.holdId}
          closed={closed}
          cut={cut}
          useName={useName}
          onClose={() => setModal(null)}
          cancelHold={cancelHold}
          reviewHold={reviewHold}
          go={go}
          toast={toast}
          t={t}
        />
      ) : null}

      {modal?.kind === "space" && !closed ? (
        <SpaceEditSheet
          {...(modal.edit ? { edit: modal.edit } : {})}
          onClose={() => setModal(null)}
          saveSpace={saveSpace}
          removeSpace={removeSpace}
          toast={toast}
          t={t}
        />
      ) : null}
    </div>
  );
}

function ScheduleSection({
  board,
  dayOffset,
  setDayOffset,
  viewFrom,
  viewTo,
  filter,
  setFilter,
  closed,
  cut,
  onPickSlot,
  onOpenHold,
  t,
}: {
  readonly board: SpacesBoard;
  readonly dayOffset: number;
  readonly setDayOffset: (fn: (prev: number) => number) => void;
  readonly viewFrom: number;
  readonly viewTo: number;
  readonly filter: KindFilter;
  readonly setFilter: (f: KindFilter) => void;
  readonly closed: boolean;
  readonly cut: number;
  readonly onPickSlot: (spaceId: string, hour: number) => void;
  readonly onOpenHold: (holdId: string) => void;
  readonly t: T;
}): ReactNode {
  const spanMs = (HOUR_END - HOUR_START) * 3_600_000;
  const gridStartMs = viewFrom + HOUR_START * 3_600_000;
  const gridEndMs = viewFrom + HOUR_END * 3_600_000;
  const showNowLine = dayOffset === 0 && board.now >= gridStartMs && board.now <= gridEndMs;
  const nowPct = showNowLine ? ((board.now - gridStartMs) / spanMs) * 100 : 0;

  const spaces = board.spaces.filter((s) => filter === "all" || s.kind === filter);
  const dateText = fmt.dateTime(viewFrom + 12 * 3_600_000, { month: "short", day: "numeric", weekday: "short" });

  return (
    <section className="sp-sec">
      <div className="sp-subbar">
        <div className="sp-daynav">
          <button
            type="button"
            className="btn sp-iconbtn"
            aria-label={t("前一天")}
            title={t("前一天")}
            onClick={() => setDayOffset((d) => d - 1)}
          >
            ‹
          </button>
          <span className="sp-daylabel">
            {dayOffset === 0 ? `${t("今天")} · ${dateText}` : dayOffset === 1 ? `${t("明天")} · ${dateText}` : dateText}
          </span>
          <button
            type="button"
            className="btn sp-iconbtn"
            aria-label={t("后一天")}
            title={t("后一天")}
            onClick={() => setDayOffset((d) => d + 1)}
          >
            ›
          </button>
          {dayOffset !== 0 ? (
            <button type="button" className="btn ghost" onClick={() => setDayOffset(() => 0)}>
              {t("今天")}
            </button>
          ) : null}
        </div>

        <div className="sp-chips">
          {(["all", "public", "room"] as const).map((k) => (
            <button key={k} type="button" className={filter === k ? "chip on" : "chip"} onClick={() => setFilter(k)}>
              {k === "all" ? t("全部") : k === "public" ? t("公共空间") : t("房间")}
            </button>
          ))}
        </div>

        <div className="sp-legend">
          <span>
            <i className="sp-swatch ok" />
            {t("已排期")}
          </span>
          <span>
            <i className="sp-swatch wait" />
            {t("待审核")}
          </span>
        </div>
      </div>

      {spaces.length === 0 ? (
        <p className="empty">{t("暂无符合条件的空间")}</p>
      ) : (
        <div className="sp-table-wrap">
          <div className="sp-table">
            <div className="sp-thead">
              <div className="sp-col-space">{t("空间")}</div>
              <div className="sp-hours">
                {HOURS.map((h) => (
                  <span key={h}>{`${String(h).padStart(2, "0")}:00`}</span>
                ))}
              </div>
            </div>

            {spaces.map((sp) => {
              const st = liveSpaceStatus(sp, board.holds, board.now, board.todayFrom, board.todayTo, board.zone, cut, t);
              const rowHolds = board.holds.filter((h) => h.space === sp.id && h.standing !== "no" && h.end > viewFrom && h.start < viewTo);
              return (
                <div key={sp.id} className="sp-trow">
                  <div className="sp-col-space">
                    <div className="sp-spname">
                      <span dir="auto">{sp.name}</span>
                      <i className={st.busy ? "sp-dot busy" : "sp-dot free"} />
                    </div>
                    <div className="sp-spmeta">
                      {[sp.cap > 0 ? t("{n}人", { n: sp.cap }) : "", ruleLabel(sp.rule, t)].filter(Boolean).join(" · ")}
                    </div>
                  </div>

                  <div className="sp-track">
                    {closed ? null : (
                      <div className="sp-cells">
                        {HOURS.map((h) => (
                          <button
                            key={h}
                            type="button"
                            className="sp-cell"
                            aria-label={`${sp.name} ${String(h).padStart(2, "0")}:00`}
                            title={`${sp.name} ${String(h).padStart(2, "0")}:00`}
                            onClick={() => onPickSlot(sp.id, h)}
                          >
                            <span>+</span>
                          </button>
                        ))}
                      </div>
                    )}

                    {sp.rule === "open" && rowHolds.length === 0 ? <span className="sp-open-note">{t("日常开放")}</span> : null}

                    {rowHolds.map((h) => {
                      const s = Math.max(gridStartMs, h.start);
                      const e = Math.min(gridEndMs, h.end);
                      if (e <= s) return null;
                      const left = ((s - gridStartMs) / spanMs) * 100;
                      const width = Math.max(3.2, ((e - s) / spanMs) * 100);
                      const fromTag = sourceLabel(h.from, t);
                      return (
                        <button
                          key={h.id}
                          type="button"
                          className={h.standing === "wait" ? "sp-hold wait" : "sp-hold ok"}
                          style={{ left: `${left}%`, width: `${width}%` }}
                          onClick={() => onOpenHold(h.id)}
                        >
                          <span className="sp-hold-top">
                            <b dir="auto">{h.title}</b>
                            {fromTag ? <em>{fromTag}</em> : null}
                          </span>
                          <span className="sp-hold-time">
                            {`${hmOf(h.start, board.zone)}–${hmOf(h.end, board.zone)}${
                              notHeld(h, cut) ? ` · ${t("城已关闭，未举行")}` : h.standing === "wait" ? ` · ${t("待审核")}` : ""
                            }`}
                          </span>
                        </button>
                      );
                    })}

                    {showNowLine ? <i className="sp-now" style={{ left: `${nowPct}%` }} aria-hidden="true" /> : null}
                  </div>
                </div>
              );
            })}
          </div>
        </div>
      )}
    </section>
  );
}

function SpacesListSection({
  board,
  closed,
  cut,
  onBook,
  onEdit,
  t,
}: {
  readonly board: SpacesBoard;
  readonly closed: boolean;
  readonly cut: number;
  readonly onBook: (spaceId: string) => void;
  readonly onEdit: (sp: CitySpace) => void;
  readonly t: T;
}): ReactNode {
  return (
    <section className="sp-list" aria-label={t("空间")}>
      {board.spaces.map((sp) => {
        const st = liveSpaceStatus(sp, board.holds, board.now, board.todayFrom, board.todayTo, board.zone, cut, t);
        const details = [sp.place, sp.cap > 0 ? t("{n}人", { n: sp.cap }) : "", sp.hours, sp.about].filter(Boolean).join(" · ");
        return (
          <article key={sp.id} className="sp-item">
            <div className="sp-item-main">
              <div className="sp-item-head">
                <h3 dir="auto">{sp.name}</h3>
                <span className={st.busy ? "sp-pill muted" : "sp-pill ok"}>{st.label}</span>
                <span className="sp-rule">{ruleLabel(sp.rule, t)}</span>
                <Unsent pending={sp.pending} />
              </div>
              {details ? <p dir="auto">{details}</p> : null}
            </div>
            {closed ? null : (
              <div className="acts">
                {board.canManage ? (
                  <button type="button" className="btn" onClick={() => onEdit(sp)}>
                    {t("编辑")}
                  </button>
                ) : null}
                <button type="button" className="btn" onClick={() => onBook(sp.id)}>
                  {sp.rule === "direct" || board.canManage ? t("预订") : t("申请")}
                </button>
              </div>
            )}
          </article>
        );
      })}
    </section>
  );
}

function MineSection({
  board,
  closed,
  cut,
  cancelHold,
  toast,
  t,
}: {
  readonly board: SpacesBoard;
  readonly closed: boolean;
  readonly cut: number;
  readonly cancelHold: SpacesModel["cancelHold"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const [busyId, setBusyId] = useState("");
  const spaceMap = new Map(board.spaces.map((s) => [s.id, s]));
  const mine = board.me ? board.holds.filter((h) => h.by === board.me) : [];

  if (mine.length === 0) {
    return <p className="empty">{t("暂无记录")}</p>;
  }

  const onCancel = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      await cancelHold(id);
    } catch (err) {
      toast(errMsg(err), true);
    }
    setBusyId("");
  };

  return (
    <section className="sp-list" aria-label={t("我的")}>
      {mine.map((h) => {
        const sp = spaceMap.get(h.space);
        const off = notHeld(h, cut);
        const statusText = off
          ? t("城已关闭，未举行")
          : h.standing === "ok"
            ? t("已排期")
            : h.standing === "wait"
              ? t("待审核")
              : h.why
                ? `${t("已驳回")} · ${h.why}`
                : t("已驳回");
        const pillClass = off
          ? "sp-pill muted"
          : h.standing === "ok"
            ? "sp-pill ok"
            : h.standing === "wait"
              ? "sp-pill wait"
              : "sp-pill muted";
        return (
          <article key={h.id} className="sp-item">
            <div className="sp-item-main">
              <div className="sp-item-head">
                <h3 dir="auto">{h.title}</h3>
                <span className={pillClass}>{statusText}</span>
                <Unsent pending={h.pending} />
              </div>
              <p>
                {[
                  sp?.name ?? "",
                  `${fmt.dateTime(h.start, { month: "short", day: "numeric" })} ${hmOf(h.start, board.zone)}–${hmOf(h.end, board.zone)}`,
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            {h.standing !== "no" && !h.eventHold ? (
              closed ? null : (
                <div className="acts">
                  <button type="button" className="btn" disabled={busyId === h.id} onClick={() => onCancel(h.id)}>
                    {t("取消")}
                  </button>
                </div>
              )
            ) : h.eventHold && h.ref ? (
              <div className="acts">
                <a className="btn" href={`/events/${h.ref}`}>
                  {t("查看活动")}
                </a>
              </div>
            ) : null}
          </article>
        );
      })}
    </section>
  );
}

function HolderRow({
  h,
  spaceName,
  zone,
  closed,
  cut,
  useName,
  busyId,
  onDecision,
  t,
}: {
  readonly h: CityHold;
  readonly spaceName: string;
  readonly zone: number;
  readonly closed: boolean;
  readonly cut: number;
  readonly useName: SpacesProps["useName"];
  readonly busyId: string;
  readonly onDecision: (id: string, ok: boolean) => void;
  readonly t: T;
}): ReactNode {
  const who = useName(h.by);
  const fromTag = sourceLabel(h.from, t);
  return (
    <article className="sp-item">
      <div className="sp-item-main">
        <div className="sp-item-head">
          <h3 dir="auto">{h.title}</h3>
          {fromTag ? <span className="sp-pill muted">{fromTag}</span> : null}
          {notHeld(h, cut) ? <span className="sp-pill muted">{t("城已关闭，未举行")}</span> : null}
          <Unsent pending={h.pending} />
        </div>
        <p>
          {[
            spaceName,
            `${fmt.dateTime(h.start, { month: "short", day: "numeric" })} ${hmOf(h.start, zone)}–${hmOf(h.end, zone)}`,
            `${t("申请人")}：${who}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
      </div>
      {closed ? null : (
        <div className="acts">
          <button type="button" className="btn accent" disabled={busyId === h.id} onClick={() => onDecision(h.id, true)}>
            {t("通过")}
          </button>
          <button type="button" className="btn" disabled={busyId === h.id} onClick={() => onDecision(h.id, false)}>
            {t("驳回")}
          </button>
        </div>
      )}
    </article>
  );
}

function ReviewSection({
  board,
  closed,
  cut,
  useName,
  reviewHold,
  toast,
  t,
}: {
  readonly board: SpacesBoard;
  readonly closed: boolean;
  readonly cut: number;
  readonly useName: SpacesProps["useName"];
  readonly reviewHold: SpacesModel["reviewHold"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const [busyId, setBusyId] = useState("");
  const spaceMap = new Map(board.spaces.map((s) => [s.id, s.name]));
  const waiting = board.holds.filter((h) => h.standing === "wait");

  if (waiting.length === 0) {
    return <p className="empty">{t("暂无待审核申请")}</p>;
  }

  const onDecision = async (id: string, ok: boolean): Promise<void> => {
    setBusyId(id);
    try {
      await reviewHold(id, ok);
    } catch (err) {
      toast(errMsg(err), true);
    }
    setBusyId("");
  };

  return (
    <section className="sp-list" aria-label={t("待审核")}>
      {waiting.map((h) => (
        <HolderRow
          key={h.id}
          h={h}
          spaceName={spaceMap.get(h.space) ?? ""}
          zone={board.zone}
          closed={closed}
          cut={cut}
          useName={useName}
          busyId={busyId}
          onDecision={onDecision}
          t={t}
        />
      ))}
    </section>
  );
}

function BookSheet({
  board,
  initial,
  onClose,
  book,
  toast,
  t,
}: {
  readonly board: SpacesBoard;
  readonly initial: Extract<ModalState, { readonly kind: "book" }>;
  readonly onClose: () => void;
  readonly book: SpacesModel["book"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const idPrefix = useId();
  const [spaceId, setSpaceId] = useState(initial.spaceId);
  const [dayYmd, setDayYmd] = useState(initial.dayYmd);
  const [startHm, setStartHm] = useState(initial.startHm);
  const [endHm, setEndHm] = useState(initial.endHm);
  const [purpose, setPurpose] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const picked = board.spaces.find((s) => s.id === spaceId) ?? board.spaces[0];
  const isDirect = picked ? picked.rule === "direct" || board.canManage : false;

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (!picked || busy) return;
    const start = epochOf(dayYmd, startHm, board.zone);
    const end = epochOf(dayYmd, endHm, board.zone);
    if (!purpose.trim()) {
      setError(t("请填写用途"));
      return;
    }
    if (!Number.isFinite(start) || !Number.isFinite(end) || !(end > start)) {
      setError(t("结束时间须晚于开始时间"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await book({ space: picked.id, start, end, title: purpose });
      onClose();
      toast(isDirect ? t("已预订") : t("已提交申请"));
    } catch (err) {
      setError(errMsg(err));
    }
    setBusy(false);
  };

  // Next 14 days options in viewer's zone so the sheet works cleanly without external popovers.
  const baseDay = boundsOfYmd(ymdOf(board.todayFrom || board.now, board.zone), board.zone)[0];
  const dayOptions = Array.from({ length: 14 }, (_, idx) => {
    const ms = baseDay + idx * DAY_MS;
    const ymd = ymdOf(ms, board.zone);
    const label = fmt.dateTime(ms + 12 * 3_600_000, { month: "short", day: "numeric", weekday: "short" });
    return { ymd, label: idx === 0 ? `${t("今天")} · ${label}` : idx === 1 ? `${t("明天")} · ${label}` : label };
  });

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={isDirect ? t("预订时段") : t("申请时段")}
      closeLabel={t("关闭")}
      {...(error ? { error } : {})}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t("取消")}
          </button>
          <button type="submit" form={`${idPrefix}-form`} className="btn accent" disabled={busy}>
            {isDirect ? t("预订") : t("提交申请")}
          </button>
        </>
      }
    >
      <form id={`${idPrefix}-form`} className="sp-form" onSubmit={submit}>
        <label className="sp-field" htmlFor={`${idPrefix}-space`}>
          <span>{t("空间")}</span>
          <select id={`${idPrefix}-space`} value={spaceId} onChange={(e) => setSpaceId(e.target.value)}>
            {board.spaces.map((s) => (
              <option key={s.id} value={s.id}>
                {`${s.name}（${ruleLabel(s.rule, t)}）`}
              </option>
            ))}
          </select>
        </label>

        <label className="sp-field" htmlFor={`${idPrefix}-day`}>
          <span>{t("日期")}</span>
          <select id={`${idPrefix}-day`} value={dayYmd} onChange={(e) => setDayYmd(e.target.value)}>
            {dayOptions.map((d) => (
              <option key={d.ymd} value={d.ymd}>
                {d.label}
              </option>
            ))}
          </select>
        </label>

        <div className="sp-row2">
          <label className="sp-field" htmlFor={`${idPrefix}-start`}>
            <span>{t("开始")}</span>
            <select id={`${idPrefix}-start`} value={startHm} onChange={(e) => setStartHm(e.target.value)}>
              {START_TIMES.map((hm) => (
                <option key={hm} value={hm}>
                  {hm}
                </option>
              ))}
            </select>
          </label>

          <label className="sp-field" htmlFor={`${idPrefix}-end`}>
            <span>{t("结束")}</span>
            <select id={`${idPrefix}-end`} value={endHm} onChange={(e) => setEndHm(e.target.value)}>
              {END_TIMES.map((hm) => (
                <option key={hm} value={hm}>
                  {hm}
                </option>
              ))}
            </select>
          </label>
        </div>

        <label className="sp-field" htmlFor={`${idPrefix}-purpose`}>
          <span>{t("用途")}</span>
          <input
            id={`${idPrefix}-purpose`}
            type="text"
            value={purpose}
            maxLength={HOLD_TITLE_MAX}
            dir="auto"
            placeholder={t("填写简短用途")}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </label>
      </form>
    </Sheet>
  );
}

function HoldDetailSheet({
  board,
  holdId,
  closed,
  cut,
  useName,
  onClose,
  cancelHold,
  reviewHold,
  go,
  toast,
  t,
}: {
  readonly board: SpacesBoard;
  readonly holdId: string;
  readonly closed: boolean;
  readonly cut: number;
  readonly useName: SpacesProps["useName"];
  readonly onClose: () => void;
  readonly cancelHold: SpacesModel["cancelHold"];
  readonly reviewHold: SpacesModel["reviewHold"];
  readonly go: SpacesProps["go"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const hold = board.holds.find((h) => h.id === holdId);
  const who = useName(hold?.by ?? "");
  const [why, setWhy] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  if (!hold) return null;
  const sp = board.spaces.find((s) => s.id === hold.space);
  const isMine = board.me !== "" && hold.by === board.me;
  const mayCancel = (isMine && !hold.eventHold) || board.canManage;
  const mayReview = hold.standing === "wait" && board.canManage;
  const canCancel = mayCancel && !closed;
  const canReview = mayReview && !closed;
  const fromTag = sourceLabel(hold.from, t);

  const act = async (fn: () => Promise<void>, doneMsg: string): Promise<void> => {
    setBusy(true);
    setError("");
    try {
      await fn();
      onClose();
      toast(doneMsg);
    } catch (err) {
      setError(errMsg(err));
    }
    setBusy(false);
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={hold.title}
      closeLabel={t("关闭")}
      {...(error ? { error } : {})}
      actions={
        <>
          {hold.eventHold && hold.ref ? (
            <button
              type="button"
              className="btn"
              onClick={() => {
                onClose();
                go(`/events/${hold.ref}`);
              }}
            >
              {t("查看活动")}
            </button>
          ) : null}
          {canCancel ? (
            <button type="button" className="btn" disabled={busy} onClick={() => act(() => cancelHold(hold.id), t("已取消"))}>
              {t("取消该时段")}
            </button>
          ) : null}
          {canReview ? (
            <>
              <button type="button" className="btn" disabled={busy} onClick={() => act(() => reviewHold(hold.id, false, why), t("已驳回"))}>
                {t("驳回")}
              </button>
              <button
                type="button"
                className="btn accent"
                disabled={busy}
                onClick={() => act(() => reviewHold(hold.id, true), t("已通过"))}
              >
                {t("通过")}
              </button>
            </>
          ) : null}
        </>
      }
    >
      <div className="sp-kv">
        <div>
          <span>{t("空间")}</span>
          <b>{sp?.name ?? ""}</b>
        </div>
        <div>
          <span>{t("时间")}</span>
          <b>
            {`${fmt.dateTime(hold.start, { month: "short", day: "numeric", weekday: "short" })} ${hmOf(
              hold.start,
              board.zone,
            )}–${hmOf(hold.end, board.zone)}`}
          </b>
        </div>
        <div>
          <span>{t("申请人")}</span>
          <b>{who}</b>
        </div>
        <div>
          <span>{t("状态")}</span>
          <b>
            {notHeld(hold, cut) ? t("城已关闭，未举行") : hold.standing === "ok" ? t("已排期") : t("待审核")}
            {fromTag ? ` · ${fromTag}` : ""}
          </b>
        </div>
      </div>

      {closed && (mayCancel || mayReview) ? <p className="muted sp-mt">{t("这座城已关闭，不能再更改预订。")}</p> : null}

      {canReview ? (
        <label className="sp-field sp-mt">
          <span>{t("驳回说明（选填）")}</span>
          <input
            type="text"
            value={why}
            maxLength={REVIEW_WHY_MAX}
            dir="auto"
            placeholder={t("简短说明原因")}
            onChange={(e) => setWhy(e.target.value)}
          />
        </label>
      ) : null}
    </Sheet>
  );
}

function SpaceEditSheet({
  edit,
  onClose,
  saveSpace,
  removeSpace,
  toast,
  t,
}: {
  readonly edit?: CitySpace;
  readonly onClose: () => void;
  readonly saveSpace: SpacesModel["saveSpace"];
  readonly removeSpace: SpacesModel["removeSpace"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const idPrefix = useId();
  const [name, setName] = useState(edit?.name ?? "");
  const [place, setPlace] = useState(edit?.place ?? "");
  const [kind, setKind] = useState<SpaceKind>(edit?.kind ?? "room");
  const [cap, setCap] = useState(edit && edit.cap > 0 ? String(edit.cap) : "4");
  const [hours, setHours] = useState(edit?.hours || "09:00–22:00");
  const [rule, setRule] = useState<SpaceRule>(edit?.rule ?? "review");
  const [about, setAbout] = useState(edit?.about ?? "");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    if (!name.trim()) {
      setError(t("请填写空间名称"));
      return;
    }
    setBusy(true);
    setError("");
    const parsedCap = Number.parseInt(cap, 10);
    try {
      await saveSpace({
        ...(edit ? { id: edit.id } : {}),
        name,
        place,
        kind,
        ...(Number.isFinite(parsedCap) && parsedCap > 0 ? { cap: parsedCap } : {}),
        hours,
        rule,
        about,
      });
      onClose();
      toast(t("已保存"));
    } catch (err) {
      setError(errMsg(err));
    }
    setBusy(false);
  };

  const doRemove = async (): Promise<void> => {
    if (!edit || busy) return;
    setBusy(true);
    setError("");
    try {
      await removeSpace(edit.id);
      onClose();
      toast(t("已删除空间"));
    } catch (err) {
      setError(errMsg(err));
    }
    setBusy(false);
  };

  return (
    <Sheet
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      title={edit ? t("编辑空间") : t("添加空间")}
      closeLabel={t("关闭")}
      {...(error ? { error } : {})}
      actions={
        confirmRemove ? (
          <>
            <button type="button" className="btn" onClick={() => setConfirmRemove(false)}>
              {t("取消")}
            </button>
            <button type="button" className="btn sp-danger" disabled={busy} onClick={doRemove}>
              {t("确认删除")}
            </button>
          </>
        ) : (
          <>
            {edit ? (
              <button type="button" className="btn ghost sp-left" onClick={() => setConfirmRemove(true)}>
                {t("删除空间")}
              </button>
            ) : null}
            <button type="button" className="btn" onClick={onClose}>
              {t("取消")}
            </button>
            <button type="submit" form={`${idPrefix}-spform`} className="btn accent" disabled={busy}>
              {t("保存")}
            </button>
          </>
        )
      }
    >
      <form id={`${idPrefix}-spform`} className="sp-form" onSubmit={submit}>
        <label className="sp-field" htmlFor={`${idPrefix}-name`}>
          <span>{t("名称")}</span>
          <input
            id={`${idPrefix}-name`}
            type="text"
            value={name}
            maxLength={SPACE_NAME_MAX}
            dir="auto"
            placeholder={t("例如：播客室、公共客厅")}
            onChange={(e) => setName(e.target.value)}
          />
        </label>

        <div className="sp-row2">
          <label className="sp-field" htmlFor={`${idPrefix}-kind`}>
            <span>{t("分类")}</span>
            <select id={`${idPrefix}-kind`} value={kind} onChange={(e) => setKind(e.target.value === "public" ? "public" : "room")}>
              <option value="room">{t("房间")}</option>
              <option value="public">{t("公共空间")}</option>
            </select>
          </label>

          <label className="sp-field" htmlFor={`${idPrefix}-rule`}>
            <span>{t("预订方式")}</span>
            <select
              id={`${idPrefix}-rule`}
              value={rule}
              onChange={(e) => setRule(e.target.value === "direct" ? "direct" : e.target.value === "open" ? "open" : "review")}
            >
              <option value="direct">{t("直接预订")}</option>
              <option value="review">{t("需审核")}</option>
              <option value="open">{t("开放")}</option>
            </select>
          </label>
        </div>

        <div className="sp-row2">
          <label className="sp-field" htmlFor={`${idPrefix}-place`}>
            <span>{t("位置")}</span>
            <input
              id={`${idPrefix}-place`}
              type="text"
              value={place}
              maxLength={SPACE_PLACE_MAX}
              dir="auto"
              placeholder={t("例如：二楼内侧")}
              onChange={(e) => setPlace(e.target.value)}
            />
          </label>

          <label className="sp-field" htmlFor={`${idPrefix}-cap`}>
            <span>{t("人数")}</span>
            <input id={`${idPrefix}-cap`} type="number" min={0} max={9999} value={cap} onChange={(e) => setCap(e.target.value)} />
          </label>
        </div>

        <label className="sp-field" htmlFor={`${idPrefix}-hours`}>
          <span>{t("开放时间")}</span>
          <input
            id={`${idPrefix}-hours`}
            type="text"
            value={hours}
            maxLength={SPACE_HOURS_MAX}
            dir="auto"
            placeholder="09:00–22:00"
            onChange={(e) => setHours(e.target.value)}
          />
        </label>

        <label className="sp-field" htmlFor={`${idPrefix}-about`}>
          <span>{t("说明")}</span>
          <input
            id={`${idPrefix}-about`}
            type="text"
            value={about}
            maxLength={SPACE_ABOUT_MAX}
            dir="auto"
            placeholder={t("设备与使用说明")}
            onChange={(e) => setAbout(e.target.value)}
          />
        </label>
      </form>
    </Sheet>
  );
}
