import {
  type CohortAtomId,
  canIssueBadge,
  type FoldedBadge,
  type FoldedFormEntry,
  findSpaceConflict,
  firstFreeSlotStart,
  formatFormAnswer,
  inspectSimpleAccessPolicy,
  isHttpUrl,
  maxFreeHoursFrom,
  recordCodeMap,
  recordSlug,
  resolveSpaceScreenDef,
  type SimpleAccessGroup,
  SPACE_CATEGORIES,
  type SpaceCategory,
  spaceCategoryOf,
  spaceConflict,
  validateFormAnswers,
} from "@pol/app-kit";
import type { MainProps, Source } from "@pol/ui";
import { fmt } from "@pol/ui/helpers";
import { Qr } from "@pol/ui-kit/figures";
import { FormRenderer } from "@pol/ui-kit/form-renderer";
import { PageBar, Picture } from "@pol/ui-kit/page-bar";
import { EmptyState, SectionSkeleton } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { SpaceSchedulePanel } from "@pol/ui-kit/space-schedule";
import { Unsent } from "@pol/ui-kit/unsent";
import type { ActionOutcome } from "@pol-market/events";
import { type ChangeEvent, type FormEvent, type ReactNode, useEffect, useId, useMemo, useState } from "react";
import {
  BADGE_ABOUT_MAX,
  BADGE_NOTE_MAX,
  BADGE_TITLE_MAX,
  type CityHold,
  type CitySpace,
  HOLD_NOTE_MAX,
  HOLD_TITLE_MAX,
  REVIEW_WHY_MAX,
  SPACE_ABOUT_MAX,
  SPACE_EXHIBITION_MAX,
  SPACE_HOURS_MAX,
  SPACE_NAME_MAX,
  SPACE_PLACE_MAX,
  SPACE_SCREEN_FORM_MAX,
  type SpaceKind,
  type SpacePersonAccess,
  type SpacePhotoDraft,
  type SpacePictureInput,
  type SpaceRule,
  type SpacesBoard,
  type SpacesModel,
} from "../model.ts";
import { SpaceVisual } from "./scenes.tsx";
import type { CategoryFilter, SpacesStoreProps } from "./store.ts";
import { boundsOfYmd, DAY_MS, epochOf, hmOf, ymdOf } from "./time.ts";
import "@pol/ui-kit/kiln.css";
import "@pol/ui-kit/form-renderer.css";
import "./spaces.css";

/** Optional browser helpers injected by `src/client/index.ts`. */
export interface SpacesDevice {
  readImage?(file: File): Promise<SpacePictureInput>;
  copyText?(text: string): Promise<boolean>;
}

export interface SpacesFace extends SpacesDevice {
  readonly hooks: {
    readonly board: Source<SpacesBoard>;
  };
  readonly saveSpace: SpacesModel["saveSpace"];
  readonly removeSpace: SpacesModel["removeSpace"];
  readonly book: SpacesModel["book"];
  readonly cancelHold: SpacesModel["cancelHold"];
  readonly reviewHold: SpacesModel["reviewHold"];
  readonly uploadPhoto?: NonNullable<SpacesModel["uploadPhoto"]>;
  readonly venueQrToken?: NonNullable<SpacesModel["venueQrToken"]>;
  readonly checkInHold?: NonNullable<SpacesModel["checkInHold"]>;
  readonly saveBadge?: NonNullable<SpacesModel["saveBadge"]>;
  readonly grantBadge?: NonNullable<SpacesModel["grantBadge"]>;
  readonly revokeBadge?: NonNullable<SpacesModel["revokeBadge"]>;
}

export type SpacesProps = MainProps<SpacesFace, "spaces"> & SpacesStoreProps;
type T = SpacesProps["t"];

type TabKey = "schedule" | "list" | "mine" | "review" | "roles";

type ModalState =
  | { readonly kind: "book"; readonly spaceId: string; readonly dayYmd: string; readonly preferredHour?: number }
  | { readonly kind: "hold"; readonly holdId: string }
  | { readonly kind: "space"; readonly edit?: CitySpace }
  | { readonly kind: "checkin"; readonly holdId: string }
  | { readonly kind: "badge" }
  | null;

const RIBBON_START = 8;
const RIBBON_END = 22;
const RIBBON_HOURS: readonly number[] = Array.from({ length: RIBBON_END - RIBBON_START }, (_, i) => RIBBON_START + i);
const DURATION_CHOICES: readonly number[] = [1, 2, 3, 4];

const errMsg = (err: unknown): string => (err instanceof Error ? err.message : String(err));

async function decided(t: T, out: Promise<ActionOutcome>): Promise<void> {
  const said = await out;
  if (!said.ok) throw new Error(t(said.error.messageKey));
}

function tabFromSub(sub: string | undefined, canManage: boolean, hasBadges: boolean): TabKey {
  const seg = (sub ?? "").split("/")[0] ?? "";
  if (seg === "list") return "list";
  if (seg === "mine") return "mine";
  if (seg === "review" && canManage) return "review";
  if (seg === "roles" && (canManage || hasBadges)) return "roles";
  return "schedule";
}

function categoryLabel(cat: CategoryFilter, t: T): string {
  if (cat === "studio") return t("录音与创作");
  if (cat === "venue") return t("展厅与活动");
  if (cat === "booth") return t("电话亭");
  if (cat === "meeting") return t("研讨室");
  if (cat === "commons") return t("开放工位");
  if (cat === "coliving") return t("长住院落");
  return t("全部");
}

function sourceLabel(from: string, t: T): string {
  if (from === "podcast") return t("来自播客");
  if (from === "events") return t("来自活动");
  return "";
}

function cutOf(closed: number | undefined, zone: number): number {
  return closed === undefined ? Number.POSITIVE_INFINITY : boundsOfYmd(ymdOf(closed, zone), zone)[1];
}

const notHeld = (h: CityHold, cut: number): boolean => h.standing !== "no" && h.start >= cut;

function fallbackAccessOf(sp: CitySpace, canManage: boolean): SpacePersonAccess {
  if (sp.rule === "open") {
    return { canManage, instant: canManage, open: true, maxHours: 4, blockedByCooldown: false, missingAny: [] };
  }
  const mandatoryScreen = Boolean(sp.screenForm?.trim());
  const instant = !mandatoryScreen && (canManage || sp.rule === "direct");
  return { canManage, instant, open: false, maxHours: 4, blockedByCooldown: false, missingAny: [] };
}

function accessOfSpace(board: SpacesBoard, sp: CitySpace): SpacePersonAccess {
  return board.accessBySpace?.get(sp.id) ?? fallbackAccessOf(sp, board.canManage);
}

function atomTitleOf(atom: CohortAtomId, board: SpacesBoard, t: T): string {
  if (atom.startsWith("badge:")) {
    const slug = atom.slice(6);
    return board.cohorts?.badges.find((b) => b.slug === slug)?.title ?? slug;
  }
  if (atom.startsWith("fact:poap:")) {
    const id = atom.slice(10);
    return board.cohorts?.poaps.find((p) => p.id === id)?.title ?? t("纪念章");
  }
  if (atom === "city:resident") return t("常驻居民");
  return t("身份凭证");
}

function humanAccessHint(sp: CitySpace, access: SpacePersonAccess, board: SpacesBoard, t: T): string {
  if (sp.rule === "open") return t("日常随时入座 · 办活动可申请时段");
  if (access.instant) return t("可直接预订");
  if (access.blockedByCooldown) return t("近期未按时签到，本次由主理人确认");
  const firstNeed = access.missingAny[0];
  if (firstNeed) {
    return t("持有「{badge}」可直接预订，也可申请", { badge: atomTitleOf(firstNeed, board, t) });
  }
  return t("主理人确认后生效");
}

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
    return { busy: false, label: t("随时入座") };
  }
  const next = todayOk.find((h) => h.start > now);
  if (next) {
    return { busy: false, label: t("空闲 · 至 {time}", { time: hmOf(next.start, zone) }) };
  }
  return { busy: false, label: t("现在空闲") };
}

export function SpacesPage(props: SpacesProps): ReactNode {
  const {
    useBoard,
    useCity,
    useApps,
    useName,
    useFile,
    useStore,
    actions,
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
    uploadPhoto,
    venueQrToken,
    checkInHold,
    saveBadge,
    grantBadge,
    revokeBadge,
    readImage,
    copyText,
  } = props;

  const board = useBoard((b) => b);
  const cityReady = useCity((c) => c.loaded);
  const closedAt = useCity((c) => c.closed);
  const closed = closedAt !== undefined;
  const title = useApps((apps) => apps.find((a) => a.name === "spaces")?.title ?? t("空间"));

  const plain = <PageBar title={title} picture={<Picture art="tholos" />} back={{ label: t("返回桌面"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { art: "tholos" } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});

  const dayOffset = useStore((s) => s.dayOffset);
  const filter = useStore((s) => s.filter);
  const [modal, setModal] = useState<ModalState>(null);

  const canCreateSpace = board.canManageCity ?? board.canManage;
  const hasBadges = (board.cohorts?.badges.length ?? 0) > 0;
  const showRolesTab = board.canManage || hasBadges;
  const tab = tabFromSub(sub, board.canManage, hasBadges);
  const expectedSub = tab === "schedule" ? "" : tab;
  useEffect(() => {
    if (cityReady && board.loaded && board.city && (sub || "") !== expectedSub) {
      go(expectedSub ? `/spaces/${expectedSub}` : "/spaces", { replace: true });
    }
  }, [cityReady, board.loaded, board.city, sub, expectedSub, go]);

  const loading = !cityReady || !board.loaded;

  if (!loading && !board.city) {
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

  const cut = cutOf(closedAt, board.zone);
  const baseFrom = board.todayFrom || board.now;
  const viewFrom = baseFrom + dayOffset * DAY_MS;
  const viewTo = viewFrom + DAY_MS;
  const viewYmd = ymdOf(viewFrom, board.zone);

  const myCount = board.me ? board.holds.filter((h) => h.by === board.me).length : 0;
  const waitCount = board.holds.filter((h) => {
    if (h.standing !== "wait") return false;
    return board.accessBySpace ? board.accessBySpace.get(h.space)?.canManage === true : board.canManage;
  }).length;

  const openBook = (spaceId?: string, preferredHour?: number): void => {
    const first = spaceId ?? board.spaces[0]?.id ?? "";
    if (!first) return;
    setModal({
      kind: "book",
      spaceId: first,
      dayYmd: viewYmd,
      ...(preferredHour !== undefined ? { preferredHour } : {}),
    });
  };

  const switchTab = (next: TabKey): void => {
    go(next === "schedule" ? "/spaces" : `/spaces/${next}`, { replace: true });
  };

  return (
    <div className="frame sp-frame">
      {bar}
      {line}
      <main className="sp-body">
        <div className="sp-top">
          <nav className="seg sp-tabs" aria-label={t("视图")}>
            <button
              type="button"
              className={tab === "schedule" || tab === "list" ? "sp-tab on" : "sp-tab"}
              onClick={() => switchTab("schedule")}
            >
              {t("空间")}
            </button>
            <button type="button" className={tab === "mine" ? "sp-tab on" : "sp-tab"} onClick={() => switchTab("mine")}>
              {myCount > 0 ? `${t("我的")} (${fmt.number(myCount)})` : t("我的")}
            </button>
            {!loading && board.canManage ? (
              <button type="button" className={tab === "review" ? "sp-tab on" : "sp-tab"} onClick={() => switchTab("review")}>
                <span>{t("待确认")}</span>
                {waitCount > 0 ? <b className="sp-badge">{fmt.number(waitCount)}</b> : null}
              </button>
            ) : null}
            {!loading && showRolesTab ? (
              <button type="button" className={tab === "roles" ? "sp-tab on" : "sp-tab"} onClick={() => switchTab("roles")}>
                {t("身份")}
              </button>
            ) : null}
          </nav>

          <div className="acts sp-top-acts">
            {!loading && !closed && canCreateSpace ? (
              <button type="button" className="btn" onClick={() => setModal({ kind: "space" })}>
                {t("添加空间")}
              </button>
            ) : null}
            {!loading && !closed && board.spaces.length > 0 ? (
              <button type="button" className="btn sp-cta" onClick={() => openBook()}>
                {t("预订时段")}
              </button>
            ) : null}
          </div>
        </div>

        {loading ? (
          <SectionSkeleton variant={tab === "schedule" || tab === "list" ? "cards" : "rows"} rows={4} label={title} />
        ) : board.spaces.length === 0 && tab !== "mine" && tab !== "roles" ? (
          <EmptyState
            title={t("暂无空间")}
            description={canCreateSpace && !closed ? t("添加录音室、展厅或房间后即可开放预订") : undefined}
            action={
              canCreateSpace && !closed ? (
                <button type="button" className="btn sp-cta" onClick={() => setModal({ kind: "space" })}>
                  {t("添加空间")}
                </button>
              ) : undefined
            }
          />
        ) : tab === "schedule" ? (
          <GallerySection
            board={board}
            dayOffset={dayOffset}
            shiftDay={actions.shiftDay}
            resetDay={actions.resetDay}
            viewFrom={viewFrom}
            viewTo={viewTo}
            filter={filter}
            setFilter={actions.setFilter}
            closed={closed}
            cut={cut}
            useFile={useFile}
            onPickSlot={(spaceId, hour) => openBook(spaceId, hour)}
            onOpenBook={(spaceId) => openBook(spaceId)}
            onOpenHold={(holdId) => setModal({ kind: "hold", holdId })}
            onEditSpace={(sp) => setModal({ kind: "space", edit: sp })}
            t={t}
          />
        ) : tab === "list" ? (
          <SpacesListSection
            board={board}
            closed={closed}
            cut={cut}
            onBook={(spaceId) => openBook(spaceId)}
            onEdit={(sp) => setModal({ kind: "space", edit: sp })}
            t={t}
          />
        ) : tab === "mine" ? (
          <MineSection
            board={board}
            closed={closed}
            cut={cut}
            cancelHold={cancelHold}
            onOpenCheckin={(holdId) => setModal({ kind: "checkin", holdId })}
            toast={toast}
            t={t}
          />
        ) : tab === "roles" ? (
          <RolesSection
            board={board}
            closed={closed}
            canCreateBadge={canCreateSpace}
            useName={useName}
            onOpenNewBadge={() => setModal({ kind: "badge" })}
            grantBadge={grantBadge}
            revokeBadge={revokeBadge}
            toast={toast}
            t={t}
          />
        ) : (
          <ReviewSection board={board} closed={closed} cut={cut} useName={useName} reviewHold={reviewHold} toast={toast} t={t} />
        )}
      </main>

      {modal?.kind === "book" && !closed ? (
        <BookSheet
          board={board}
          initial={modal}
          useFile={useFile}
          onClose={() => setModal(null)}
          onEditSpace={(sp) => setModal({ kind: "space", edit: sp })}
          book={book}
          toast={toast}
          t={t}
        />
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
          checkInHold={checkInHold}
          go={go}
          toast={toast}
          t={t}
        />
      ) : null}

      {modal?.kind === "space" && !closed ? (
        <SpaceEditSheet
          board={board}
          {...(modal.edit ? { edit: modal.edit } : {})}
          useFile={useFile}
          onClose={() => setModal(null)}
          saveSpace={saveSpace}
          removeSpace={removeSpace}
          uploadPhoto={uploadPhoto}
          venueQrToken={venueQrToken}
          readImage={readImage}
          copyText={copyText}
          toast={toast}
          t={t}
        />
      ) : null}

      {modal?.kind === "checkin" && !closed ? (
        <CheckinSheet board={board} holdId={modal.holdId} onClose={() => setModal(null)} checkInHold={checkInHold} toast={toast} t={t} />
      ) : null}

      {modal?.kind === "badge" && !closed && saveBadge ? (
        <BadgeCreateSheet board={board} onClose={() => setModal(null)} saveBadge={saveBadge} toast={toast} t={t} />
      ) : null}
    </div>
  );
}

function GallerySection({
  board,
  dayOffset,
  shiftDay,
  resetDay,
  viewFrom,
  viewTo,
  filter,
  setFilter,
  closed,
  cut,
  useFile,
  onPickSlot,
  onOpenBook,
  onOpenHold,
  onEditSpace,
  t,
}: {
  readonly board: SpacesBoard;
  readonly dayOffset: number;
  readonly shiftDay: (delta: number) => void;
  readonly resetDay: () => void;
  readonly viewFrom: number;
  readonly viewTo: number;
  readonly filter: CategoryFilter;
  readonly setFilter: (f: CategoryFilter) => void;
  readonly closed: boolean;
  readonly cut: number;
  readonly useFile: SpacesProps["useFile"];
  readonly onPickSlot: (spaceId: string, hour: number) => void;
  readonly onOpenBook: (spaceId: string) => void;
  readonly onOpenHold: (holdId: string) => void;
  readonly onEditSpace: (sp: CitySpace) => void;
  readonly t: T;
}): ReactNode {
  const presentCategories = useMemo(() => {
    const set = new Set<SpaceCategory>();
    for (const sp of board.spaces) set.add(spaceCategoryOf(sp));
    return SPACE_CATEGORIES.filter((c) => set.has(c));
  }, [board.spaces]);

  const categories: readonly CategoryFilter[] = useMemo(() => ["all", ...presentCategories], [presentCategories]);
  const activeFilter: CategoryFilter = filter === "all" || presentCategories.includes(filter) ? filter : "all";
  const visible = useMemo(
    () => (activeFilter === "all" ? board.spaces : board.spaces.filter((sp) => spaceCategoryOf(sp) === activeFilter)),
    [board.spaces, activeFilter],
  );

  const dayDateLabel = fmt.dateTime(viewFrom + 12 * 3_600_000, { month: "short", day: "numeric", weekday: "short" });
  const dayTitle = dayOffset === 0 ? `${t("今天")} · ${dayDateLabel}` : dayOffset === 1 ? `${t("明天")} · ${dayDateLabel}` : dayDateLabel;

  const ribbonStartMs = viewFrom + RIBBON_START * 3_600_000;
  const ribbonEndMs = viewFrom + RIBBON_END * 3_600_000;
  const ribbonSpan = ribbonEndMs - ribbonStartMs;

  return (
    <section className="sp-sec" aria-label={t("空间列表")}>
      <div className="sp-subbar">
        <div className="sp-daynav">
          <button type="button" className="btn ghost sp-iconbtn" aria-label={t("前一天")} onClick={() => shiftDay(-1)}>
            ‹
          </button>
          <span className="sp-daylabel">{dayTitle}</span>
          <button type="button" className="btn ghost sp-iconbtn" aria-label={t("后一天")} onClick={() => shiftDay(1)}>
            ›
          </button>
          {dayOffset !== 0 ? (
            <button type="button" className="btn ghost sm" onClick={resetDay}>
              {t("今天")}
            </button>
          ) : null}
        </div>

        <div className="sp-chips">
          {categories.map((cat) => (
            <button key={cat} type="button" className={filter === cat ? "chip on" : "chip"} onClick={() => setFilter(cat)}>
              {categoryLabel(cat, t)}
            </button>
          ))}
        </div>
      </div>

      {visible.length === 0 ? (
        <p className="empty">{t("该分类下暂无空间")}</p>
      ) : (
        <div className="sp-gallery">
          {visible.map((sp) => {
            const access = accessOfSpace(board, sp);
            const live = liveSpaceStatus(sp, board.holds, board.now, board.todayFrom, board.todayTo, board.zone, cut, t);
            const dayHolds = board.holds.filter(
              (h) =>
                h.space === sp.id &&
                h.standing !== "no" &&
                h.end > Math.max(viewFrom, ribbonStartMs) &&
                h.start < Math.min(viewTo, ribbonEndMs),
            );
            const metaParts = [sp.place, sp.cap > 0 ? t("{n} 人", { n: sp.cap }) : ""].filter(Boolean).join(" · ");

            return (
              <article key={sp.id} className="sp-card">
                <div className="sp-media">
                  {!closed ? (
                    <button
                      type="button"
                      className="sp-media-trigger"
                      aria-label={`${t("查看")} ${sp.name}`}
                      onClick={() => onOpenBook(sp.id)}
                    >
                      <SpaceVisual space={sp} useFile={useFile} prevLabel={t("上一张")} nextLabel={t("下一张")} />
                    </button>
                  ) : (
                    <SpaceVisual space={sp} useFile={useFile} prevLabel={t("上一张")} nextLabel={t("下一张")} />
                  )}
                  <div className="sp-media-top">
                    <div className="sp-media-badges">
                      <span className="sp-float-pill">
                        <span className={live.busy ? "sp-dot busy" : "sp-dot"} />
                        <span>{live.label}</span>
                      </span>
                    </div>
                    {metaParts ? <span className="sp-float-pill sp-float-meta">{metaParts}</span> : null}
                  </div>
                  {sp.exhibition ? <div className="sp-exhibit-pill">{t("展出中 · {title}", { title: sp.exhibition })}</div> : null}
                </div>

                <div className="sp-card-body">
                  <div className="sp-card-head">
                    <h3 className="sp-card-title" dir="auto">
                      {sp.name}
                      <Unsent pending={sp.pending} />
                    </h3>
                    {!closed && access.canManage ? (
                      <button type="button" className="btn ghost sm sp-card-edit" onClick={() => onEditSpace(sp)}>
                        {t("编辑")}
                      </button>
                    ) : null}
                  </div>

                  {sp.about ? (
                    <p className="sp-about" dir="auto">
                      {sp.about}
                    </p>
                  ) : null}

                  {sp.highlights && sp.highlights.length > 0 ? (
                    <div className="sp-highlights">
                      {sp.highlights.map((tag) => (
                        <span key={tag} className="sp-tag">
                          {tag}
                        </span>
                      ))}
                    </div>
                  ) : null}

                  <div className="sp-ribbon-wrap">
                    <div className="sp-ribbon-scale">
                      <span>08:00</span>
                      <span>15:00</span>
                      <span>22:00</span>
                    </div>
                    <div className="sp-ribbon">
                      {!closed
                        ? RIBBON_HOURS.map((hour) => (
                            <button
                              key={hour}
                              type="button"
                              className="sp-cell"
                              aria-label={t("选择 {space} {hour}:00", { space: sp.name, hour: String(hour).padStart(2, "0") })}
                              onClick={() => onPickSlot(sp.id, hour)}
                            />
                          ))
                        : null}
                      {dayOffset === 0 && board.now >= ribbonStartMs && board.now <= ribbonEndMs ? (
                        <span
                          className="sp-now-line"
                          aria-hidden="true"
                          style={{ left: `${((board.now - ribbonStartMs) / ribbonSpan) * 100}%` }}
                        />
                      ) : null}
                      {dayHolds.map((h) => {
                        const clampedStart = Math.max(h.start, ribbonStartMs);
                        const clampedEnd = Math.min(h.end, ribbonEndMs);
                        const left = ((clampedStart - ribbonStartMs) / ribbonSpan) * 100;
                        const width = Math.max(6, ((clampedEnd - clampedStart) / ribbonSpan) * 100);
                        const closedFuture = notHeld(h, cut);
                        const cls = closedFuture ? "sp-hold muted" : h.standing === "wait" ? "sp-hold wait" : "sp-hold";
                        const label = closedFuture ? `${h.title} · ${t("城已关闭，未举行")}` : h.title;
                        const spanHint = `${hmOf(h.start, board.zone)}–${hmOf(h.end, board.zone)}`;
                        return (
                          <button
                            key={h.id}
                            type="button"
                            className={cls}
                            style={{ left: `${left}%`, width: `${width}%` }}
                            title={`${label} · ${spanHint}`}
                            aria-label={`${label} ${spanHint}`}
                            onClick={() => onOpenHold(h.id)}
                          >
                            <span>{label}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="sp-card-foot">
                    <span className="sp-access-hint">{humanAccessHint(sp, access, board, t)}</span>
                    {!closed ? (
                      <div className="acts">
                        <button type="button" className="btn sm sp-card-cta" onClick={() => onOpenBook(sp.id)}>
                          {sp.rule === "open" ? t("办活动申请") : access.instant ? t("预订") : t("申请")}
                        </button>
                      </div>
                    ) : null}
                  </div>
                </div>
              </article>
            );
          })}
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
    <section className="sp-list" aria-label={t("空间目录")}>
      {board.spaces.map((sp) => {
        const access = accessOfSpace(board, sp);
        const live = liveSpaceStatus(sp, board.holds, board.now, board.todayFrom, board.todayTo, board.zone, cut, t);
        return (
          <article key={sp.id} className="sp-item">
            <div className="sp-item-main">
              <div className="sp-item-head">
                <h3 dir="auto">{sp.name}</h3>
                <span className={live.busy ? "sp-pill wait" : "sp-pill ok"}>{live.label}</span>
                {sp.exhibition ? <span className="sp-pill podcast">{t("展出中 · {title}", { title: sp.exhibition })}</span> : null}
                <Unsent pending={sp.pending} />
              </div>
              <p>{[sp.place, sp.cap > 0 ? t("{n} 人", { n: sp.cap }) : "", sp.hours, sp.about].filter(Boolean).join(" · ")}</p>
            </div>
            {closed ? null : (
              <div className="acts">
                <button type="button" className="btn" onClick={() => onBook(sp.id)}>
                  {access.instant ? t("预订") : t("申请")}
                </button>
                {access.canManage ? (
                  <button type="button" className="btn ghost" onClick={() => onEdit(sp)}>
                    {t("编辑")}
                  </button>
                ) : null}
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
  onOpenCheckin,
  toast,
  t,
}: {
  readonly board: SpacesBoard;
  readonly closed: boolean;
  readonly cut: number;
  readonly cancelHold: SpacesModel["cancelHold"];
  readonly onOpenCheckin: (holdId: string) => void;
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const [busyId, setBusyId] = useState("");
  const mine = useMemo(
    () =>
      (board.me ? board.holds.filter((h) => h.by === board.me) : []).sort(
        (a, b) => b.start - a.start || b.at - a.at || (a.id < b.id ? -1 : 1),
      ),
    [board.holds, board.me],
  );
  const spaceMap = useMemo(() => new Map(board.spaces.map((s) => [s.id, s])), [board.spaces]);
  const holdCodes = useMemo(() => recordCodeMap(board.holds.flatMap((x) => (x.eventHold && x.ref ? [x.ref] : []))), [board.holds]);

  if (mine.length === 0) {
    return <p className="empty">{t("还没有你的预订记录")}</p>;
  }

  const onCancel = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      await cancelHold(id);
      toast(t("已取消"));
    } catch (err) {
      toast(errMsg(err), true);
    }
    setBusyId("");
  };

  return (
    <section className="sp-list" aria-label={t("我的预订")}>
      {mine.map((h) => {
        const sp = spaceMap.get(h.space);
        const closedFuture = notHeld(h, cut);
        const pillClass = closedFuture
          ? "sp-pill muted"
          : h.standing === "ok"
            ? "sp-pill ok"
            : h.standing === "no"
              ? "sp-pill no"
              : "sp-pill wait";
        const pillText = closedFuture
          ? t("城已关闭，未举行")
          : h.standing === "ok"
            ? t("已排期")
            : h.standing === "no"
              ? t("未通过")
              : t("待确认");
        const fromTag = sourceLabel(h.from, t);
        const canCheckin =
          !closed &&
          !closedFuture &&
          h.standing === "ok" &&
          !h.eventHold &&
          !h.checkedIn &&
          Boolean(sp?.graceMin && sp.graceMin > 0) &&
          board.now >= h.start - 15 * 60_000 &&
          board.now < h.end;

        return (
          <article key={h.id} className="sp-item">
            <div className="sp-item-main">
              <div className="sp-item-head">
                <h3 dir="auto">{h.title}</h3>
                <span className={pillClass}>{pillText}</span>
                {h.checkedIn ? <span className="sp-pill ok">{t("已签到")}</span> : null}
                {fromTag ? <span className={h.from === "podcast" ? "sp-pill podcast" : "sp-pill muted"}>{fromTag}</span> : null}
                <Unsent pending={h.pending} />
              </div>
              <p>
                {[
                  sp?.name ?? "",
                  `${fmt.dateTime(h.start, { month: "short", day: "numeric" })} ${hmOf(h.start, board.zone)}–${hmOf(h.end, board.zone)}`,
                  h.standing === "no" && h.why ? h.why : "",
                ]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            {h.standing !== "no" && !h.eventHold ? (
              closed ? null : (
                <div className="acts">
                  {canCheckin ? (
                    <button type="button" className="btn sp-cta" onClick={() => onOpenCheckin(h.id)}>
                      {t("扫码签到")}
                    </button>
                  ) : null}
                  <button type="button" className="btn" disabled={busyId === h.id} onClick={() => void onCancel(h.id)}>
                    {t("取消")}
                  </button>
                </div>
              )
            ) : h.eventHold && h.ref ? (
              <div className="acts">
                <a className="btn" href={`/events/${recordSlug(h.ref, h.title, holdCodes)}`}>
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

function ScreenDetails({
  entry,
  space,
  defs,
  t,
}: {
  readonly entry: FoldedFormEntry;
  readonly space?: CitySpace | undefined;
  readonly defs?: SpacesBoard["screenDefs"] | undefined;
  readonly t: T;
}): ReactNode {
  const def = resolveSpaceScreenDef(space ?? { id: "", screenForm: entry.form }, defs);
  const rows = def.fields.map((f) => ({ field: f, text: formatFormAnswer(entry.answers[f.id]) })).filter((r) => r.text !== "");
  if (rows.length === 0) return null;
  return (
    <dl className="sp-screen-dl">
      {rows.map(({ field, text }) => (
        <div key={field.id} className="sp-screen-row">
          <dt>{t(field.label)}</dt>
          <dd>
            {field.kind === "url" && isHttpUrl(text) ? (
              <a className="sp-link" href={text} target="_blank" rel="noreferrer noopener">
                {text}
              </a>
            ) : (
              text
            )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function HolderRow({
  h,
  space,
  screenEntry,
  screenDefs,
  zone,
  closed,
  cut,
  useName,
  busyId,
  onDecision,
  t,
}: {
  readonly h: CityHold;
  readonly space?: CitySpace | undefined;
  readonly screenEntry?: FoldedFormEntry | undefined;
  readonly screenDefs?: SpacesBoard["screenDefs"] | undefined;
  readonly zone: number;
  readonly closed: boolean;
  readonly cut: number;
  readonly useName: SpacesProps["useName"];
  readonly busyId: string;
  readonly onDecision: (id: string, ok: boolean, why?: string) => void;
  readonly t: T;
}): ReactNode {
  const who = useName(h.by);
  const fromTag = sourceLabel(h.from, t);
  const [screenOpen, setScreenOpen] = useState(h.from === "podcast");
  const [rejectOpen, setRejectOpen] = useState(false);
  const [rejectWhy, setRejectWhy] = useState("");
  const busy = busyId === h.id;
  return (
    <article className="sp-item">
      <div className="sp-item-main">
        <div className="sp-item-head">
          <h3 dir="auto">{h.title}</h3>
          {fromTag ? <span className={h.from === "podcast" ? "sp-pill podcast" : "sp-pill muted"}>{fromTag}</span> : null}
          {notHeld(h, cut) ? <span className="sp-pill muted">{t("城已关闭，未举行")}</span> : null}
          <Unsent pending={h.pending} />
        </div>
        <p>
          {[
            space?.name ?? "",
            `${fmt.dateTime(h.start, { month: "short", day: "numeric" })} ${hmOf(h.start, zone)}–${hmOf(h.end, zone)}`,
            `${t("申请人")} · ${who}`,
          ]
            .filter(Boolean)
            .join(" · ")}
        </p>
        {h.note ? (
          <div className="sp-note-line" dir="auto">
            {h.note}
          </div>
        ) : null}
        {screenEntry ? (
          <div className="sp-screen-box">
            <button type="button" className="sp-link-btn" aria-expanded={screenOpen} onClick={() => setScreenOpen((v) => !v)}>
              {screenOpen ? t("收起申请详情") : t("查看申请详情")}
            </button>
            {screenOpen ? <ScreenDetails entry={screenEntry} space={space} defs={screenDefs} t={t} /> : null}
          </div>
        ) : null}
        {!closed && rejectOpen ? (
          <div className="sp-reject-box">
            <input
              type="text"
              value={rejectWhy}
              maxLength={REVIEW_WHY_MAX}
              dir="auto"
              aria-label={t("婉拒说明（选填）")}
              placeholder={t("简短说明原因")}
              onChange={(e) => setRejectWhy(e.target.value)}
            />
            <div className="sp-reject-acts">
              <button type="button" className="btn" disabled={busy} onClick={() => setRejectOpen(false)}>
                {t("取消")}
              </button>
              <button type="button" className="btn sp-danger" disabled={busy} onClick={() => onDecision(h.id, false, rejectWhy)}>
                {t("确认婉拒")}
              </button>
            </div>
          </div>
        ) : null}
      </div>
      {closed ? null : (
        <div className="acts">
          <button type="button" className="btn accent" disabled={busy} onClick={() => onDecision(h.id, true)}>
            {t("同意")}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => setRejectOpen((v) => !v)}>
            {t("婉拒")}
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
  const spaceMap = new Map(board.spaces.map((s) => [s.id, s]));
  const waiting = board.holds.filter((h) => {
    if (h.standing !== "wait") return false;
    return board.accessBySpace ? board.accessBySpace.get(h.space)?.canManage === true : board.canManage;
  });

  if (waiting.length === 0) {
    return <p className="empty">{t("暂无待确认申请")}</p>;
  }

  const onDecision = async (id: string, ok: boolean, why?: string): Promise<void> => {
    setBusyId(id);
    const city = board.city?.id ?? "";
    try {
      await decided(
        t,
        reviewHold(ok ? { city, holdId: id, decision: "approve" } : { city, holdId: id, decision: "decline", reason: (why ?? "").trim() }),
      );
    } catch (err) {
      toast(errMsg(err), true);
    }
    setBusyId("");
  };

  return (
    <section className="sp-list" aria-label={t("待确认")}>
      {waiting.map((h) => (
        <HolderRow
          key={h.id}
          h={h}
          space={spaceMap.get(h.space)}
          screenEntry={board.screenEntries?.get(h.id)}
          screenDefs={board.screenDefs}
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

function HolderChip({
  did,
  useName,
  canRevoke,
  onRevoke,
  removeLabel,
}: {
  readonly did: string;
  readonly useName: SpacesProps["useName"];
  readonly canRevoke: boolean;
  readonly onRevoke: () => void;
  readonly removeLabel: string;
}): ReactNode {
  const name = useName(did);
  return (
    <span className="sp-holder-chip">
      <span>{name}</span>
      {canRevoke ? (
        <button type="button" className="sp-holder-del" aria-label={removeLabel} onClick={onRevoke}>
          ×
        </button>
      ) : null}
    </span>
  );
}

function ResidentOption({ did, useName }: { readonly did: string; readonly useName: SpacesProps["useName"] }): ReactNode {
  const name = useName(did);
  return <option value={did}>{name}</option>;
}

function BadgeCard({
  badge,
  board,
  closed,
  useName,
  grantBadge,
  revokeBadge,
  toast,
  t,
}: {
  readonly badge: FoldedBadge;
  readonly board: SpacesBoard;
  readonly closed: boolean;
  readonly useName: SpacesProps["useName"];
  readonly grantBadge: SpacesProps["grantBadge"];
  readonly revokeBadge: SpacesProps["revokeBadge"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const mayIssue = Boolean(!closed && board.cohorts && canIssueBadge(badge, board.cohorts, board.me) && grantBadge);
  const heldSet = new Set(badge.holders.map((h) => h.subject));
  const candidates = (board.residents ?? []).filter((did) => !heldSet.has(did));
  const [selectedDid, setSelectedDid] = useState("");
  const [note, setNote] = useState("");
  const [busy, setBusy] = useState(false);
  const effectiveDid = selectedDid && candidates.includes(selectedDid) ? selectedDid : (candidates[0] ?? "");

  const doGrant = async (): Promise<void> => {
    if (!grantBadge || !effectiveDid || busy) return;
    setBusy(true);
    try {
      await grantBadge({ badge: badge.slug, subject: effectiveDid, ...(note.trim() ? { note: note.trim() } : {}) });
      setNote("");
      toast(t("已发放"));
    } catch (err) {
      toast(errMsg(err), true);
    }
    setBusy(false);
  };

  const doRevoke = async (subject: string): Promise<void> => {
    if (!revokeBadge || busy) return;
    setBusy(true);
    try {
      await revokeBadge(badge.slug, subject);
      toast(t("已移除"));
    } catch (err) {
      toast(errMsg(err), true);
    }
    setBusy(false);
  };

  return (
    <article className="sp-item">
      <div className="sp-item-main">
        <div className="sp-item-head">
          <h3 dir="auto">{badge.title}</h3>
          <span className="sp-pill ok">{t("{n} 人持有", { n: badge.holders.length })}</span>
          <Unsent pending={badge.pending} />
        </div>
        {badge.about ? <p dir="auto">{badge.about}</p> : null}

        {badge.holders.length > 0 ? (
          <div className="sp-holders">
            {badge.holders.map((h) => (
              <HolderChip
                key={h.subject}
                did={h.subject}
                useName={useName}
                canRevoke={Boolean(mayIssue && revokeBadge)}
                onRevoke={() => void doRevoke(h.subject)}
                removeLabel={t("移除")}
              />
            ))}
          </div>
        ) : (
          <p>{t("暂未发放给任何成员")}</p>
        )}

        {mayIssue && candidates.length > 0 ? (
          <div className="sp-grant-bar">
            <select aria-label={t("选择居民")} value={effectiveDid} onChange={(e) => setSelectedDid(e.target.value)}>
              {candidates.map((did) => (
                <ResidentOption key={did} did={did} useName={useName} />
              ))}
            </select>
            <input
              type="text"
              value={note}
              maxLength={BADGE_NOTE_MAX}
              dir="auto"
              placeholder={t("备注（选填）")}
              onChange={(e) => setNote(e.target.value)}
            />
            <button type="button" className="btn sm sp-cta" disabled={busy || !effectiveDid} onClick={() => void doGrant()}>
              {t("发放给居民")}
            </button>
          </div>
        ) : null}
      </div>
    </article>
  );
}

function RolesSection({
  board,
  closed,
  canCreateBadge,
  useName,
  onOpenNewBadge,
  grantBadge,
  revokeBadge,
  toast,
  t,
}: {
  readonly board: SpacesBoard;
  readonly closed: boolean;
  readonly canCreateBadge: boolean;
  readonly useName: SpacesProps["useName"];
  readonly onOpenNewBadge: () => void;
  readonly grantBadge: SpacesProps["grantBadge"];
  readonly revokeBadge: SpacesProps["revokeBadge"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const badges = board.cohorts?.badges ?? [];
  return (
    <section className="sp-sec" aria-label={t("身份管理")}>
      <div className="sp-subbar">
        <span className="sp-access-hint">{t("用于录音室、工坊等空间的直接预订凭证与空间主理分工")}</span>
        {!closed && canCreateBadge ? (
          <button type="button" className="btn" onClick={onOpenNewBadge}>
            {t("新建身份")}
          </button>
        ) : null}
      </div>

      {badges.length === 0 ? (
        <EmptyState
          title={t("暂无身份凭证")}
          description={canCreateBadge && !closed ? t("例如创建「音频证」或「播客主理」，发放给完成培训的成员") : undefined}
          action={
            canCreateBadge && !closed ? (
              <button type="button" className="btn sp-cta" onClick={onOpenNewBadge}>
                {t("新建身份")}
              </button>
            ) : undefined
          }
        />
      ) : (
        <div className="sp-list">
          {badges.map((b) => (
            <BadgeCard
              key={b.slug}
              badge={b}
              board={board}
              closed={closed}
              useName={useName}
              grantBadge={grantBadge}
              revokeBadge={revokeBadge}
              toast={toast}
              t={t}
            />
          ))}
        </div>
      )}
    </section>
  );
}

function BookSheet({
  board,
  initial,
  useFile,
  onClose,
  onEditSpace,
  book,
  toast,
  t,
}: {
  readonly board: SpacesBoard;
  readonly initial: Extract<ModalState, { readonly kind: "book" }>;
  readonly useFile: SpacesProps["useFile"];
  readonly onClose: () => void;
  readonly onEditSpace: (sp: CitySpace) => void;
  readonly book: SpacesModel["book"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const idPrefix = useId();
  const [spaceId, setSpaceId] = useState(initial.spaceId);
  const [dayYmd, setDayYmd] = useState(initial.dayYmd);
  const picked = board.spaces.find((s) => s.id === spaceId) ?? board.spaces[0];
  const access = picked ? accessOfSpace(board, picked) : fallbackAccessOf(board.spaces[0] as CitySpace, false);

  const todayYmd = ymdOf(board.todayFrom || board.now, board.zone);
  const minStartMs = dayYmd === todayYmd ? board.now : 0;

  const firstFree = useMemo(
    () =>
      picked
        ? firstFreeSlotStart(
            board.holds,
            picked.id,
            dayYmd,
            board.zone,
            minStartMs,
            initial.spaceId === picked.id && initial.dayYmd === dayYmd ? initial.preferredHour : undefined,
            RIBBON_START,
            RIBBON_END,
          )
        : null,
    [picked, board.holds, dayYmd, board.zone, minStartMs, initial.spaceId, initial.dayYmd, initial.preferredHour],
  );

  const [pickedHour, setPickedHour] = useState<number | null>(initial.preferredHour ?? null);
  const [durationHours, setDurationHours] = useState<number>(1);
  const [purpose, setPurpose] = useState("");
  const [note, setNote] = useState("");
  const [answers, setAnswers] = useState<Readonly<Record<string, unknown>>>({});
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const selectedHour = useMemo(() => {
    if (pickedHour !== null && picked) {
      const candHm = `${String(pickedHour).padStart(2, "0")}:00`;
      const candMs = epochOf(dayYmd, candHm, board.zone);
      const past = minStartMs > 0 && candMs < minStartMs;
      if (!past && !spaceConflict(board.holds, picked.id, candMs, candMs + 3_600_000)) {
        return pickedHour;
      }
    }
    return firstFree?.hour ?? initial.preferredHour ?? 14;
  }, [pickedHour, picked, dayYmd, board.zone, board.holds, minStartMs, firstFree, initial.preferredHour]);

  const startHm = `${String(selectedHour).padStart(2, "0")}:00`;
  const startMs = epochOf(dayYmd, startHm, board.zone);
  const maxDur = useMemo(
    () => (picked && firstFree ? maxFreeHoursFrom(board.holds, picked.id, dayYmd, startMs, board.zone, access.maxHours, RIBBON_END) : 0),
    [picked, firstFree, board.holds, dayYmd, startMs, board.zone, access.maxHours],
  );
  const effectiveDur = maxDur > 0 ? Math.min(durationHours, maxDur) : 1;
  const endHour = Math.min(RIBBON_END, selectedHour + effectiveDur);
  const endHm = `${String(endHour).padStart(2, "0")}:00`;
  const endMs = startMs + effectiveDur * 3_600_000;

  const needsScreen = Boolean(picked?.screenForm);
  const screenDef = useMemo(
    () => (picked && needsScreen ? resolveSpaceScreenDef(picked, board.screenDefs) : undefined),
    [picked, needsScreen, board.screenDefs],
  );
  const isDirect = Boolean(picked && access.instant && !needsScreen);

  const conflict = useMemo(
    () =>
      picked && Number.isFinite(startMs)
        ? findSpaceConflict(t, board.holds, picked, [{ day: dayYmd, start: startMs, end: endMs }], board.zone)
        : undefined,
    [t, board.holds, picked, dayYmd, startMs, endMs, board.zone],
  );

  const dayOptions = useMemo(() => {
    const baseDay = boundsOfYmd(todayYmd, board.zone)[0];
    return Array.from({ length: 14 }, (_, idx) => {
      const ms = baseDay + idx * DAY_MS;
      const ymd = ymdOf(ms, board.zone);
      const label = fmt.dateTime(ms + 12 * 3_600_000, { month: "short", day: "numeric", weekday: "short" });
      return { ymd, label: idx === 0 ? `${t("今天")} · ${label}` : idx === 1 ? `${t("明天")} · ${label}` : label };
    });
  }, [todayYmd, board.zone, t]);

  const spanText = `${startHm}–${endHm}`;
  const noFreeToday = firstFree === null;

  const submit = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault();
    if (!picked || busy || noFreeToday) return;
    if (!purpose.trim()) {
      setError(t("请填写用途"));
      return;
    }
    if (conflict) {
      setError(conflict.message);
      return;
    }
    if (screenDef) {
      const found = validateFormAnswers(screenDef.fields, answers);
      if (Object.keys(found).length > 0) {
        setFieldErrors(found);
        const firstErr = Object.values(found)[0];
        setError(firstErr ? t(firstErr) : "");
        return;
      }
    }
    setBusy(true);
    setFieldErrors({});
    setError("");
    try {
      await book({
        space: picked.id,
        start: startMs,
        end: endMs,
        title: purpose,
        ...(note.trim() ? { note: note.trim() } : {}),
        ...(screenDef ? { answers } : {}),
      });
      onClose();
      toast(isDirect ? t("已预订") : t("已提交申请"));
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
      title={picked ? picked.name : t("预订时段")}
      closeLabel={t("关闭")}
      {...(error ? { error } : {})}
      actions={
        <>
          {picked && access.canManage ? (
            <button type="button" className="btn ghost sp-left" onClick={() => onEditSpace(picked)}>
              {t("编辑空间")}
            </button>
          ) : null}
          <button type="button" className="btn" onClick={onClose}>
            {t("取消")}
          </button>
          <button type="button" className="btn sp-cta" disabled={busy || noFreeToday || Boolean(conflict)} onClick={() => void submit()}>
            {noFreeToday ? t("当天已满") : isDirect ? t("预订 {span}", { span: spanText }) : t("申请 {span}", { span: spanText })}
          </button>
        </>
      }
    >
      {picked ? (
        <>
          <div className="sp-sheet-hero">
            <SpaceVisual space={picked} useFile={useFile} interactive prevLabel={t("上一张")} nextLabel={t("下一张")} />
          </div>
          {picked.exhibition ? <div className="sp-exhibit-banner">{t("展出中 · {title}", { title: picked.exhibition })}</div> : null}
        </>
      ) : null}

      <div className="sp-form">
        <div className="sp-row2">
          <label className="sp-field" htmlFor={`${idPrefix}-space`}>
            <span>{t("空间")}</span>
            <select
              id={`${idPrefix}-space`}
              value={spaceId}
              onChange={(e) => {
                setSpaceId(e.target.value);
                setPickedHour(null);
                setDurationHours(1);
              }}
            >
              {board.spaces.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </label>

          <label className="sp-field" htmlFor={`${idPrefix}-day`}>
            <span>{t("日期")}</span>
            <select
              id={`${idPrefix}-day`}
              value={dayYmd}
              onChange={(e) => {
                setDayYmd(e.target.value);
                setPickedHour(null);
                setDurationHours(1);
              }}
            >
              {dayOptions.map((d) => (
                <option key={d.ymd} value={d.ymd}>
                  {d.label}
                </option>
              ))}
            </select>
          </label>
        </div>

        {noFreeToday ? (
          <p className="sp-note-line">{t("当天时段已排满，请切换其他日期")}</p>
        ) : (
          <>
            <div className="sp-field">
              <span>{t("开始时间")}</span>
              <div className="sp-slot-pills">
                {RIBBON_HOURS.map((hour) => {
                  const hm = `${String(hour).padStart(2, "0")}:00`;
                  const candMs = epochOf(dayYmd, hm, board.zone);
                  const past = minStartMs > 0 && candMs < minStartMs;
                  const taken = picked ? Boolean(spaceConflict(board.holds, picked.id, candMs, candMs + 3_600_000)) : false;
                  const disabled = past || taken;
                  return (
                    <button
                      key={hour}
                      type="button"
                      className={selectedHour === hour && !disabled ? "sp-pill-btn on" : "sp-pill-btn"}
                      disabled={disabled}
                      onClick={() => setPickedHour(hour)}
                    >
                      {hm}
                    </button>
                  );
                })}
              </div>
            </div>

            <div className="sp-field">
              <span>{t("时长")}</span>
              <div className="sp-dur-pills">
                {DURATION_CHOICES.filter((h) => h <= Math.max(1, access.maxHours)).map((dur) => {
                  const fits = dur <= maxDur;
                  return (
                    <button
                      key={dur}
                      type="button"
                      className={effectiveDur === dur && fits ? "sp-pill-btn on" : "sp-pill-btn"}
                      disabled={!fits}
                      onClick={() => setDurationHours(dur)}
                    >
                      {t("{n} 小时", { n: dur })}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}

        <SpaceSchedulePanel t={t} space={picked} holds={board.holds} startMs={startMs} endMs={endMs} tz={board.zone} conflict={conflict} />

        <label className="sp-field" htmlFor={`${idPrefix}-purpose`}>
          <span>{t("主题备注")}</span>
          <input
            id={`${idPrefix}-purpose`}
            type="text"
            value={purpose}
            maxLength={HOLD_TITLE_MAX}
            dir="auto"
            placeholder={t("例如：播客对谈录制、项目研讨")}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </label>

        {!isDirect && !screenDef ? (
          <label className="sp-field" htmlFor={`${idPrefix}-note`}>
            <span>{t("给主理人留言（选填）")}</span>
            <input
              id={`${idPrefix}-note`}
              type="text"
              value={note}
              maxLength={HOLD_NOTE_MAX}
              dir="auto"
              placeholder={t("人数、设备需求或补充说明")}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        ) : null}

        {screenDef ? (
          <div className="sp-screen-box">
            <h3 className="sp-screen-heading">{t(screenDef.title) || t("申请资料")}</h3>
            <FormRenderer
              def={screenDef}
              hideHeader
              hideSubmit
              disabled={busy}
              values={answers}
              errors={fieldErrors}
              t={t}
              onValuesChange={(next) => {
                setAnswers(next);
                setFieldErrors({});
                if (error) setError("");
              }}
              onSubmit={() => void submit()}
            />
          </div>
        ) : null}
      </div>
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
  checkInHold,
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
  readonly checkInHold: SpacesProps["checkInHold"];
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
  const canManageThis = sp ? accessOfSpace(board, sp).canManage : board.canManage;
  const screenEntry = board.screenEntries?.get(hold.id);
  const isMine = board.me !== "" && hold.by === board.me;
  const mayCancel = (isMine && !hold.eventHold) || canManageThis;
  const mayReview = hold.standing === "wait" && canManageThis;
  const canCancel = mayCancel && !closed;
  const canReview = mayReview && !closed;
  const canStewardCheckin = Boolean(
    !closed && canManageThis && hold.standing === "ok" && !hold.eventHold && !hold.checkedIn && checkInHold,
  );
  const fromTag = sourceLabel(hold.from, t);
  const city = board.city?.id ?? "";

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
                const holdCodes = recordCodeMap(board.holds.flatMap((x) => (x.eventHold && x.ref ? [x.ref] : [])));
                onClose();
                go(`/events/${recordSlug(hold.ref ?? "", hold.title, holdCodes)}`);
              }}
            >
              {t("查看活动")}
            </button>
          ) : null}
          {canStewardCheckin && checkInHold ? (
            <button type="button" className="btn" disabled={busy} onClick={() => void act(() => checkInHold(hold.id), t("已登记到场"))}>
              {t("标记已到场")}
            </button>
          ) : null}
          {canCancel ? (
            <button type="button" className="btn" disabled={busy} onClick={() => void act(() => cancelHold(hold.id), t("已取消"))}>
              {t("取消该时段")}
            </button>
          ) : null}
          {canReview ? (
            <>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() =>
                  void act(() => decided(t, reviewHold({ city, holdId: hold.id, decision: "decline", reason: why })), t("已婉拒"))
                }
              >
                {t("婉拒")}
              </button>
              <button
                type="button"
                className="btn sp-cta"
                disabled={busy}
                onClick={() => void act(() => decided(t, reviewHold({ city, holdId: hold.id, decision: "approve" })), t("已同意"))}
              >
                {t("同意")}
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
            {notHeld(hold, cut)
              ? t("城已关闭，未举行")
              : hold.standing === "ok"
                ? hold.checkedIn
                  ? t("已签到")
                  : t("已排期")
                : hold.standing === "no"
                  ? t("未通过")
                  : t("待确认")}
            {fromTag ? ` · ${fromTag}` : ""}
          </b>
        </div>
      </div>

      {hold.note ? (
        <div className="sp-note-line sp-mt" dir="auto">
          {hold.note}
        </div>
      ) : null}

      {screenEntry ? (
        <div className="sp-screen-box sp-mt">
          <h3 className="sp-screen-heading">{t("申请详情")}</h3>
          <ScreenDetails entry={screenEntry} space={sp} defs={board.screenDefs} t={t} />
        </div>
      ) : null}

      {closed && (mayCancel || mayReview) ? <p className="muted sp-mt">{t("这座城已关闭，不能再更改预订。")}</p> : null}

      {canReview ? (
        <label className="sp-field sp-mt">
          <span>{t("婉拒说明（选填）")}</span>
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

function PhotoDraftThumb({ photo, useFile }: { readonly photo: SpacePhotoDraft; readonly useFile: SpacesProps["useFile"] }): ReactNode {
  const src = useFile(photo.cid, photo.mime);
  return <div className="sp-photo-thumb">{src ? <img src={src} alt="" /> : null}</div>;
}

function SpaceEditSheet({
  board,
  edit,
  useFile,
  onClose,
  saveSpace,
  removeSpace,
  uploadPhoto,
  venueQrToken,
  readImage,
  copyText,
  toast,
  t,
}: {
  readonly board: SpacesBoard;
  readonly edit?: CitySpace;
  readonly useFile: SpacesProps["useFile"];
  readonly onClose: () => void;
  readonly saveSpace: SpacesModel["saveSpace"];
  readonly removeSpace: SpacesModel["removeSpace"];
  readonly uploadPhoto: SpacesProps["uploadPhoto"];
  readonly venueQrToken: SpacesProps["venueQrToken"];
  readonly readImage: SpacesProps["readImage"];
  readonly copyText: SpacesProps["copyText"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const idPrefix = useId();
  const existingPolicy = edit ? board.policies?.get(edit.id) : undefined;
  const parsedSpec = useMemo(() => {
    if (existingPolicy?.instant) return inspectSimpleAccessPolicy(existingPolicy.instant);
    if (!edit) return { baseGroup: "resident" as SimpleAccessGroup, needAny: [] as CohortAtomId[], pauseCooldown: false };
    if (edit.rule === "direct")
      return { baseGroup: "member" as SimpleAccessGroup, needAny: [] as CohortAtomId[], pauseCooldown: Boolean(edit.graceMin) };
    return { baseGroup: "none" as SimpleAccessGroup, needAny: [] as CohortAtomId[], pauseCooldown: Boolean(edit.graceMin) };
  }, [existingPolicy, edit]);

  const initialStewardBadge = useMemo(() => {
    const st = existingPolicy?.stewards;
    if (st?.op === "atom" && st.id.startsWith("badge:")) return st.id.slice(6);
    return "";
  }, [existingPolicy]);

  const [section, setSection] = useState<"gallery" | "access">("gallery");
  const [name, setName] = useState(edit?.name ?? "");
  const [place, setPlace] = useState(edit?.place ?? "");
  const [category, setCategory] = useState<SpaceCategory>(edit ? spaceCategoryOf(edit) : "meeting");
  const [isOpenWalkin, setIsOpenWalkin] = useState(edit?.rule === "open");
  const [cap, setCap] = useState(edit && edit.cap > 0 ? String(edit.cap) : "4");
  const [hours, setHours] = useState(edit?.hours || "08:00–22:00");
  const [about, setAbout] = useState(edit?.about ?? "");
  const [exhibition, setExhibition] = useState(edit?.exhibition ?? "");
  const [highlightsText, setHighlightsText] = useState((edit?.highlights ?? []).join("，"));
  const [photos, setPhotos] = useState<readonly SpacePhotoDraft[]>(() =>
    (edit?.photos ?? []).map((p) => ({
      cid: p.cid,
      mime: p.mime,
      size: p.size,
      caption: p.caption,
      ref: p.ref,
    })),
  );
  const [screenForm, setScreenForm] = useState(edit?.screenForm ?? "");

  const [baseGroup, setBaseGroup] = useState<SimpleAccessGroup>(parsedSpec.baseGroup);
  const [needAny, setNeedAny] = useState<readonly CohortAtomId[]>(parsedSpec.needAny);
  const [requireCheckin, setRequireCheckin] = useState(Boolean(edit?.graceMin && edit.graceMin > 0) || parsedSpec.pauseCooldown);
  const [stewardBadge, setStewardBadge] = useState(initialStewardBadge);
  const [qrToken, setQrToken] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const canManageCity = board.canManageCity ?? board.canManage;

  const screenOptions = useMemo(() => {
    const out: Array<{ readonly id: string; readonly label: string }> = [
      { id: "", label: t("不启用") },
      { id: "space-screen:podcast", label: t("播客室申请表") },
    ];
    const seen = new Set(out.map((o) => o.id));
    if (board.screenDefs) {
      for (const def of board.screenDefs.values()) {
        if (def.scope === "space-screen" && !seen.has(def.id)) {
          seen.add(def.id);
          out.push({ id: def.id, label: t(def.title) || def.id });
        }
      }
    }
    if (screenForm && !seen.has(screenForm)) {
      out.push({ id: screenForm, label: screenForm });
    }
    return out;
  }, [board.screenDefs, screenForm, t]);

  const credentialChoices = useMemo(() => {
    const items: Array<{ readonly id: CohortAtomId; readonly label: string }> = [];
    for (const b of board.cohorts?.badges ?? []) {
      items.push({ id: `badge:${b.slug}`, label: b.title });
    }
    for (const p of board.cohorts?.poaps ?? []) {
      items.push({ id: `fact:poap:${p.id}`, label: `${t("纪念章")} · ${p.title}` });
    }
    return items;
  }, [board.cohorts, t]);

  const toggleNeedAtom = (id: CohortAtomId): void => {
    setNeedAny((prev) => (prev.includes(id) ? prev.filter((x) => x !== id) : [...prev, id]));
  };

  const onFilePick = async (e: ChangeEvent<HTMLInputElement>): Promise<void> => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file || !readImage || !uploadPhoto) return;
    setBusy(true);
    setError("");
    try {
      const pic = await readImage(file);
      const uploaded = await uploadPhoto(pic);
      setPhotos((prev) => [...prev, uploaded].slice(0, 8));
    } catch (err) {
      setError(errMsg(err));
    }
    setBusy(false);
  };

  const showDoorQr = async (): Promise<void> => {
    if (!edit || !venueQrToken) return;
    setBusy(true);
    setError("");
    try {
      const tok = await venueQrToken(edit.id);
      setQrToken(tok);
    } catch (err) {
      setError(errMsg(err));
    }
    setBusy(false);
  };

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
    const cleanScreen = screenForm.trim().slice(0, SPACE_SCREEN_FORM_MAX);
    const kind: SpaceKind = category === "venue" || category === "commons" ? "public" : "room";
    const rule: SpaceRule = isOpenWalkin ? "open" : baseGroup === "member" && needAny.length === 0 && !cleanScreen ? "direct" : "review";
    const highlights = highlightsText
      .split(/[,，、\n]+/)
      .map((s) => s.trim())
      .filter((s) => s !== "");

    try {
      await saveSpace({
        ...(edit ? { id: edit.id } : {}),
        name,
        place,
        kind,
        category,
        ...(Number.isFinite(parsedCap) && parsedCap > 0 ? { cap: parsedCap } : {}),
        hours,
        rule,
        about,
        exhibition,
        highlights,
        photos,
        graceMin: requireCheckin ? 15 : 0,
        cooldownDays: 7,
        access: {
          baseGroup: isOpenWalkin ? "none" : baseGroup,
          needAny,
          pauseCooldown: requireCheckin,
        },
        ...(canManageCity ? { stewardBadge } : {}),
        screenForm: cleanScreen,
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
            <button type="button" className="btn sp-danger" disabled={busy} onClick={() => void doRemove()}>
              {t("确认删除")}
            </button>
          </>
        ) : (
          <>
            {edit && canManageCity ? (
              <button type="button" className="btn ghost sp-left" onClick={() => setConfirmRemove(true)}>
                {t("删除空间")}
              </button>
            ) : null}
            <button type="button" className="btn" onClick={onClose}>
              {t("取消")}
            </button>
            <button type="submit" form={`${idPrefix}-spform`} className="btn sp-cta" disabled={busy}>
              {t("保存")}
            </button>
          </>
        )
      }
    >
      <div className="sp-seg-switch" role="tablist" aria-label={t("空间配置")}>
        <button
          type="button"
          role="tab"
          aria-selected={section === "gallery"}
          className={section === "gallery" ? "sp-seg-btn on" : "sp-seg-btn"}
          onClick={() => setSection("gallery")}
        >
          {t("实景与展览")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === "access"}
          className={section === "access" ? "sp-seg-btn on" : "sp-seg-btn"}
          onClick={() => setSection("access")}
        >
          {t("预订权限")}
        </button>
      </div>

      <form id={`${idPrefix}-spform`} className="sp-form" onSubmit={submit}>
        {section === "gallery" ? (
          <>
            <label className="sp-field" htmlFor={`${idPrefix}-name`}>
              <span>{t("名称")}</span>
              <input
                id={`${idPrefix}-name`}
                type="text"
                value={name}
                maxLength={SPACE_NAME_MAX}
                dir="auto"
                placeholder={t("例如：光影播客室、一楼展厅")}
                onChange={(e) => setName(e.target.value)}
              />
            </label>

            {readImage && uploadPhoto ? (
              <div className="sp-field">
                <span>{t("空间与展览图片")}</span>
                {photos.length > 0 ? (
                  <div className="sp-photo-list">
                    {photos.map((p, idx) => (
                      <div key={p.cid + String(idx)} className="sp-photo-row">
                        <PhotoDraftThumb photo={p} useFile={useFile} />
                        <input
                          type="text"
                          value={p.caption ?? ""}
                          maxLength={120}
                          dir="auto"
                          placeholder={t("图片说明（选填）")}
                          onChange={(e) => {
                            const val = e.target.value;
                            setPhotos((prev) => prev.map((item, i) => (i === idx ? { ...item, caption: val } : item)));
                          }}
                        />
                        <button
                          type="button"
                          className="btn ghost sm"
                          onClick={() => setPhotos((prev) => prev.filter((_, i) => i !== idx))}
                        >
                          {t("移除")}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
                {photos.length < 8 ? (
                  <label className="sp-upload-label">
                    <span>{t("上传实景或展览照片")}</span>
                    <input type="file" accept="image/*" disabled={busy} onChange={(e) => void onFilePick(e)} />
                  </label>
                ) : null}
              </div>
            ) : null}

            <label className="sp-field" htmlFor={`${idPrefix}-exhibition`}>
              <span>{t("当期展览（选填）")}</span>
              <input
                id={`${idPrefix}-exhibition`}
                type="text"
                value={exhibition}
                maxLength={SPACE_EXHIBITION_MAX}
                dir="auto"
                placeholder={t("例如：清迈声音地景文献展（留空则不显示）")}
                onChange={(e) => setExhibition(e.target.value)}
              />
            </label>

            <div className="sp-row2">
              <label className="sp-field" htmlFor={`${idPrefix}-category`}>
                <span>{t("类型")}</span>
                <select
                  id={`${idPrefix}-category`}
                  value={category}
                  onChange={(e) => {
                    const next = SPACE_CATEGORIES.find((c) => c === e.target.value) ?? "meeting";
                    setCategory(next);
                  }}
                >
                  {SPACE_CATEGORIES.map((c) => (
                    <option key={c} value={c}>
                      {categoryLabel(c, t)}
                    </option>
                  ))}
                </select>
              </label>

              <label className="sp-field" htmlFor={`${idPrefix}-cap`}>
                <span>{t("容纳人数")}</span>
                <input id={`${idPrefix}-cap`} type="number" min={0} max={9999} value={cap} onChange={(e) => setCap(e.target.value)} />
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
                  placeholder={t("例如：主楼二层内侧")}
                  onChange={(e) => setPlace(e.target.value)}
                />
              </label>

              <label className="sp-field" htmlFor={`${idPrefix}-hours`}>
                <span>{t("开放时间")}</span>
                <input
                  id={`${idPrefix}-hours`}
                  type="text"
                  value={hours}
                  maxLength={SPACE_HOURS_MAX}
                  dir="auto"
                  placeholder="08:00–22:00"
                  onChange={(e) => setHours(e.target.value)}
                />
              </label>
            </div>

            <label className="sp-field" htmlFor={`${idPrefix}-highlights`}>
              <span>{t("空间亮点（选填，用逗号分隔）")}</span>
              <input
                id={`${idPrefix}-highlights`}
                type="text"
                value={highlightsText}
                maxLength={240}
                dir="auto"
                placeholder={t("例如：四路话筒，声学隔音，自然采光")}
                onChange={(e) => setHighlightsText(e.target.value)}
              />
            </label>

            <label className="sp-field" htmlFor={`${idPrefix}-about`}>
              <span>{t("空间介绍")}</span>
              <input
                id={`${idPrefix}-about`}
                type="text"
                value={about}
                maxLength={SPACE_ABOUT_MAX}
                dir="auto"
                placeholder={t("环境氛围、设备与使用礼仪")}
                onChange={(e) => setAbout(e.target.value)}
              />
            </label>

            <label className="sp-field" htmlFor={`${idPrefix}-screen`}>
              <span>{t("申请表单（选填）")}</span>
              <select id={`${idPrefix}-screen`} value={screenForm} onChange={(e) => setScreenForm(e.target.value)}>
                {screenOptions.map((opt) => (
                  <option key={opt.id || "_none"} value={opt.id}>
                    {opt.label}
                  </option>
                ))}
              </select>
            </label>
          </>
        ) : (
          <>
            <label className="sp-check-row">
              <input type="checkbox" checked={isOpenWalkin} onChange={(e) => setIsOpenWalkin(e.target.checked)} />
              <span>{t("日常随时入座（仅办活动时申请时段）")}</span>
            </label>

            {!isOpenWalkin ? (
              <>
                <label className="sp-field" htmlFor={`${idPrefix}-basegroup`}>
                  <span>{t("谁可以直接预订")}</span>
                  <select
                    id={`${idPrefix}-basegroup`}
                    value={baseGroup}
                    onChange={(e) => {
                      const v = e.target.value;
                      setBaseGroup(v === "member" || v === "resident" || v === "officer" ? v : "none");
                    }}
                  >
                    <option value="member">{t("所有成员")}</option>
                    <option value="resident">{t("常驻居民")}</option>
                    <option value="officer">{t("协调与策展人")}</option>
                    <option value="none">{t("均需主理人确认")}</option>
                  </select>
                </label>

                {baseGroup !== "none" && credentialChoices.length > 0 ? (
                  <div className="sp-field">
                    <span>{t("还需持有任一身份或纪念章（不选则不限）")}</span>
                    <div className="sp-slot-pills">
                      {credentialChoices.map((c) => {
                        const on = needAny.includes(c.id);
                        return (
                          <button
                            key={c.id}
                            type="button"
                            className={on ? "sp-pill-btn on" : "sp-pill-btn"}
                            onClick={() => toggleNeedAtom(c.id)}
                          >
                            {c.label}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ) : null}

                <label className="sp-check-row">
                  <input type="checkbox" checked={requireCheckin} onChange={(e) => setRequireCheckin(e.target.checked)} />
                  <span>{t("开场 15 分钟内扫码签到，未到场暂停 7 天直接预订")}</span>
                </label>

                {edit?.graceMin && venueQrToken ? (
                  <div>
                    {qrToken ? (
                      <div className="sp-qr-card">
                        <Qr value={qrToken} className="sp-qr" />
                        <span className="sp-code">{qrToken}</span>
                        {copyText ? (
                          <button
                            type="button"
                            className="btn sm"
                            onClick={() => {
                              void copyText(qrToken).then((ok) => {
                                if (ok) toast(t("已复制签到码"));
                              });
                            }}
                          >
                            {t("复制签到码")}
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <button type="button" className="btn sm" disabled={busy} onClick={() => void showDoorQr()}>
                        {t("查看门口签到码")}
                      </button>
                    )}
                  </div>
                ) : null}
              </>
            ) : null}

            {canManageCity && (board.cohorts?.badges.length ?? 0) > 0 ? (
              <label className="sp-field" htmlFor={`${idPrefix}-steward`}>
                <span>{t("委托空间主理身份（选填）")}</span>
                <select id={`${idPrefix}-steward`} value={stewardBadge} onChange={(e) => setStewardBadge(e.target.value)}>
                  <option value="">{t("仅协调与策展人管理")}</option>
                  {(board.cohorts?.badges ?? []).map((b) => (
                    <option key={b.slug} value={b.slug}>
                      {b.title}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}
          </>
        )}
      </form>
    </Sheet>
  );
}

function CheckinSheet({
  board,
  holdId,
  onClose,
  checkInHold,
  toast,
  t,
}: {
  readonly board: SpacesBoard;
  readonly holdId: string;
  readonly onClose: () => void;
  readonly checkInHold: SpacesProps["checkInHold"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const idPrefix = useId();
  const [token, setToken] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const hold = board.holds.find((h) => h.id === holdId);
  if (!hold || !checkInHold) return null;

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    setError("");
    try {
      await checkInHold(hold.id, token.trim());
      onClose();
      toast(t("签到成功"));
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
      title={t("到场签到")}
      closeLabel={t("关闭")}
      {...(error ? { error } : {})}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t("取消")}
          </button>
          <button type="submit" form={`${idPrefix}-chkform`} className="btn sp-cta" disabled={busy}>
            {t("确认签到")}
          </button>
        </>
      }
    >
      <form id={`${idPrefix}-chkform`} className="sp-form" onSubmit={submit}>
        <label className="sp-field" htmlFor={`${idPrefix}-qr`}>
          <span>{t("门口签到码")}</span>
          <input
            id={`${idPrefix}-qr`}
            type="text"
            value={token}
            dir="auto"
            placeholder={t("粘贴或扫描房间门口的签到码")}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
      </form>
    </Sheet>
  );
}

function BadgeCreateSheet({
  board,
  onClose,
  saveBadge,
  toast,
  t,
}: {
  readonly board: SpacesBoard;
  readonly onClose: () => void;
  readonly saveBadge: NonNullable<SpacesModel["saveBadge"]>;
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const idPrefix = useId();
  const [title, setTitle] = useState("");
  const [slug, setSlug] = useState("");
  const [about, setAbout] = useState("");
  const [issuerBadge, setIssuerBadge] = useState("");
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const submit = async (e: FormEvent): Promise<void> => {
    e.preventDefault();
    if (busy) return;
    if (!title.trim()) {
      setError(t("请填写身份名称"));
      return;
    }
    setBusy(true);
    setError("");
    try {
      await saveBadge({
        ...(slug.trim() ? { slug: slug.trim() } : {}),
        title,
        about,
        ...(issuerBadge ? { issuerBadge } : {}),
      });
      onClose();
      toast(t("已创建身份"));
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
      title={t("新建身份")}
      closeLabel={t("关闭")}
      {...(error ? { error } : {})}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t("取消")}
          </button>
          <button type="submit" form={`${idPrefix}-bdgform`} className="btn sp-cta" disabled={busy}>
            {t("创建")}
          </button>
        </>
      }
    >
      <form id={`${idPrefix}-bdgform`} className="sp-form" onSubmit={submit}>
        <label className="sp-field" htmlFor={`${idPrefix}-btitle`}>
          <span>{t("身份名称")}</span>
          <input
            id={`${idPrefix}-btitle`}
            type="text"
            value={title}
            maxLength={BADGE_TITLE_MAX}
            dir="auto"
            placeholder={t("例如：音频证、播客主理")}
            onChange={(e) => setTitle(e.target.value)}
          />
        </label>

        <label className="sp-field" htmlFor={`${idPrefix}-bslug`}>
          <span>{t("英文标识（选填）")}</span>
          <input
            id={`${idPrefix}-bslug`}
            type="text"
            value={slug}
            maxLength={40}
            placeholder="audio-cert"
            onChange={(e) => setSlug(e.target.value)}
          />
        </label>

        <label className="sp-field" htmlFor={`${idPrefix}-babout`}>
          <span>{t("用途说明（选填）")}</span>
          <input
            id={`${idPrefix}-babout`}
            type="text"
            value={about}
            maxLength={BADGE_ABOUT_MAX}
            dir="auto"
            placeholder={t("例如：完成调音台与话筒培训后可直接预订录音室")}
            onChange={(e) => setAbout(e.target.value)}
          />
        </label>

        {(board.cohorts?.badges.length ?? 0) > 0 ? (
          <label className="sp-field" htmlFor={`${idPrefix}-bissuer`}>
            <span>{t("谁可以发放")}</span>
            <select id={`${idPrefix}-bissuer`} value={issuerBadge} onChange={(e) => setIssuerBadge(e.target.value)}>
              <option value="">{t("协调与策展人")}</option>
              {(board.cohorts?.badges ?? []).map((b) => (
                <option key={b.slug} value={b.slug}>
                  {t("协调与策展人，以及「{role}」持有者", { role: b.title })}
                </option>
              ))}
            </select>
          </label>
        ) : null}
      </form>
    </Sheet>
  );
}
