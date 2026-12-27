import {
  type CohortAtomId,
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
  type SimpleAccessSpec,
  SLOT_TAKEN,
  SPACE_CATEGORIES,
  type SpaceCategory,
  sameData,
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
import type { ActionOutcome, ReviewHoldInput } from "@pol-market/events";
import { type ChangeEvent, type FormEvent, type ReactNode, useEffect, useId, useMemo, useState } from "react";
import type { SpacesCommandOps } from "../commands.ts";
import {
  type CityHold,
  type CitySpace,
  HOLD_NOTE_MAX,
  HOLD_TITLE_MAX,
  REVIEW_WHY_MAX,
  SPACE_ABOUT_MAX,
  SPACE_CREDENTIALS_MAX,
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
} from "../model.ts";
import { SpaceVisual } from "./scenes.tsx";
import type { CategoryFilter, SpacesStoreProps } from "./store.ts";
import { boundsOfYmd, DAY_MS, epochOf, hmOf, ymdOf } from "./time.ts";
import "@pol/ui-kit/kiln.css";
import "@pol/ui-kit/form-renderer.css";
import "./spaces.css";

export interface SpacesDevice {
  readImage?(file: File): Promise<SpacePictureInput>;
  copyText?(text: string): Promise<boolean>;
}

type SaveSpaceFaceInput = Omit<Parameters<SpacesCommandOps["saveSpace"]>[0], "photos" | "screenForm"> & {
  readonly photos?: readonly SpacePhotoDraft[];
  readonly screenForm?: string | undefined;
};

type BookHoldFaceInput = Omit<Parameters<SpacesCommandOps["book"]>[0], "answers"> & {
  readonly answers?: Readonly<Record<string, unknown>> | undefined;
};

export interface SpacesFace extends SpacesDevice {
  readonly hooks: {
    readonly board: Source<SpacesBoard>;
  };
  readonly saveSpace: (input: SaveSpaceFaceInput) => Promise<string>;
  readonly removeSpace: SpacesCommandOps["removeSpace"];
  readonly book: (input: BookHoldFaceInput) => Promise<string>;
  readonly cancelHold: SpacesCommandOps["cancelHold"];
  readonly reviewHold: (input: ReviewHoldInput) => Promise<ActionOutcome>;
  readonly uploadPhoto?: SpacesCommandOps["uploadPhoto"];
  readonly venueQrToken?: SpacesCommandOps["venueQrToken"];
  readonly checkInHold?: SpacesCommandOps["checkInHold"];
  readonly saveBadge?: SpacesCommandOps["saveBadge"];
  readonly grantBadge?: SpacesCommandOps["grantBadge"];
  readonly revokeBadge?: SpacesCommandOps["revokeBadge"];
}

export type SpacesProps = MainProps<SpacesFace, "spaces"> & SpacesStoreProps;
type T = SpacesProps["t"];

type TabKey = "schedule" | "list" | "mine" | "review";

type ModalState =
  | { readonly kind: "book"; readonly spaceId: string; readonly dayYmd: string; readonly preferredHour?: number }
  | { readonly kind: "hold"; readonly holdId: string }
  | { readonly kind: "space"; readonly edit?: CitySpace }
  | { readonly kind: "checkin"; readonly holdId: string }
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

function tabFromSub(sub: string | undefined, canManage: boolean): TabKey {
  const seg = (sub ?? "").split("/")[0] ?? "";
  if (seg === "list") return "list";
  if (seg === "mine") return "mine";
  if (seg === "review" && canManage) return "review";
  return "schedule";
}

function categoryLabel(cat: CategoryFilter, t: T): string {
  if (cat === "studio") return t("Studios");
  if (cat === "venue") return t("Venues & Galleries");
  if (cat === "booth") return t("Phone Booths");
  if (cat === "meeting") return t("Meeting Rooms");
  if (cat === "commons") return t("Open Desks");
  if (cat === "coliving") return t("Co-living");
  return t("All");
}

function sourceLabel(from: string, t: T): string {
  if (from === "podcast") return t("From Podcast");
  if (from === "events") return t("From Events");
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
  if (atom.startsWith("permission:")) return atom.slice(11);
  if (atom.startsWith("badge:")) {
    const slug = atom.slice(6);
    return board.cohorts?.badges.find((b) => b.slug === slug)?.title ?? slug;
  }
  if (atom.startsWith("fact:poap:")) {
    const id = atom.slice(10);
    return board.cohorts?.poaps.find((p) => p.id === id)?.title ?? t("Keepsake");
  }
  if (atom === "city:resident") return t("Residents");
  return t("Role");
}

function humanAccessHint(sp: CitySpace, access: SpacePersonAccess, board: SpacesBoard, t: T): string {
  if (sp.rule === "open") return t("Walk in anytime · request a slot for events");
  if (access.instant) return t("Instant booking");
  if (access.blockedByCooldown) return t("Missed recent check-in · steward confirmation required");
  const firstNeed = access.missingAny[0];
  if (firstNeed) {
    return t("Instant with {badge}, or send a request", { badge: atomTitleOf(firstNeed, board, t) });
  }
  return t("Confirmed by steward");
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
    return { busy: true, label: t("In use · free at {time}", { time: hmOf(current.end, zone) }) };
  }
  if (sp.rule === "open") {
    return { busy: false, label: t("Walk in") };
  }
  const next = todayOk.find((h) => h.start > now);
  if (next) {
    return { busy: false, label: t("Available · until {time}", { time: hmOf(next.start, zone) }) };
  }
  return { busy: false, label: t("Available now") };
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
    readImage,
    copyText,
  } = props;

  const board = useBoard((b) => b);
  const cityReady = useCity((c) => c.loaded);
  const closedAt = useCity((c) => c.closed);
  const closed = closedAt !== undefined;
  const title = useApps((apps) => apps.find((a) => a.name === "spaces")?.title ?? t("Space"));

  const plain = <PageBar title={title} picture={<Picture art="tholos" />} back={{ label: t("Home"), go: () => go("/") }} />;
  const bar = renderFactorySlot("city.bar", { title, picture: { art: "tholos" } }, { fallback: plain });
  const line = renderFactorySlot("city.line", {});

  const dayOffset = useStore((s) => s.dayOffset);
  const filter = useStore((s) => s.filter);
  const [modal, setModal] = useState<ModalState>(null);

  const canCreateSpace = board.canManageCity ?? board.canManage;
  const rawSeg = (sub ?? "").split("/")[0] ?? "";
  const tab = tabFromSub(sub, board.canManage);
  const expectedSub = tab === "schedule" ? "" : tab;
  useEffect(() => {
    if (!cityReady || !board.loaded || !board.city) return;
    if (rawSeg === "roles") {
      go(canCreateSpace ? "/embassy/roles" : "/role", { replace: true });
      return;
    }
    if ((sub || "") !== expectedSub) {
      go(expectedSub ? `/spaces/${expectedSub}` : "/spaces", { replace: true });
    }
  }, [cityReady, board.loaded, board.city, rawSeg, canCreateSpace, sub, expectedSub, go]);

  const loading = !cityReady || !board.loaded;

  if (!loading && !board.city) {
    return (
      <div className="frame sp-frame">
        {bar}
        {line}
        <div className="sp-body">
          <EmptyState title={t("Not in a city yet")} />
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
          <nav className="seg sp-tabs" aria-label={t("View", { $ctx: "view switcher label" })}>
            <button
              type="button"
              className={tab === "schedule" || tab === "list" ? "sp-tab on" : "sp-tab"}
              onClick={() => switchTab("schedule")}
            >
              {t("Space")}
            </button>
            <button type="button" className={tab === "mine" ? "sp-tab on" : "sp-tab"} onClick={() => switchTab("mine")}>
              {myCount > 0 ? `${t("Mine")} (${fmt.number(myCount)})` : t("Mine")}
            </button>
            {!loading && board.canManage ? (
              <button type="button" className={tab === "review" ? "sp-tab on" : "sp-tab"} onClick={() => switchTab("review")}>
                <span>{t("To Confirm")}</span>
                {waitCount > 0 ? <b className="sp-badge">{fmt.number(waitCount)}</b> : null}
              </button>
            ) : null}
          </nav>

          <div className="acts sp-top-acts">
            {!loading && !closed && canCreateSpace ? (
              <button type="button" className="btn" onClick={() => setModal({ kind: "space" })}>
                {t("Add Space")}
              </button>
            ) : null}
            {!loading && !closed && board.spaces.length > 0 ? (
              <button type="button" className="btn sp-cta" onClick={() => openBook()}>
                {t("Book a Slot")}
              </button>
            ) : null}
          </div>
        </div>

        {loading ? (
          <SectionSkeleton variant={tab === "schedule" || tab === "list" ? "cards" : "rows"} rows={4} label={title} />
        ) : board.spaces.length === 0 && tab !== "mine" ? (
          <EmptyState
            title={t("No spaces yet")}
            description={canCreateSpace && !closed ? t("Add a studio, gallery or room to open bookings.") : undefined}
            action={
              canCreateSpace && !closed ? (
                <button type="button" className="btn sp-cta" onClick={() => setModal({ kind: "space" })}>
                  {t("Add Space")}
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
          go={go}
          toast={toast}
          t={t}
        />
      ) : null}

      {modal?.kind === "checkin" && !closed ? (
        <CheckinSheet board={board} holdId={modal.holdId} onClose={() => setModal(null)} checkInHold={checkInHold} toast={toast} t={t} />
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
  const dayTitle =
    dayOffset === 0 ? `${t("Today")} · ${dayDateLabel}` : dayOffset === 1 ? `${t("Tomorrow")} · ${dayDateLabel}` : dayDateLabel;

  const ribbonStartMs = viewFrom + RIBBON_START * 3_600_000;
  const ribbonEndMs = viewFrom + RIBBON_END * 3_600_000;
  const ribbonSpan = ribbonEndMs - ribbonStartMs;

  return (
    <section className="sp-sec" aria-label={t("Spaces", { $ctx: "spaces list section" })}>
      <div className="sp-subbar">
        <div className="sp-daynav">
          <button type="button" className="btn ghost sp-iconbtn" aria-label={t("Previous Day")} onClick={() => shiftDay(-1)}>
            ‹
          </button>
          <span className="sp-daylabel">{dayTitle}</span>
          <button type="button" className="btn ghost sp-iconbtn" aria-label={t("Next Day")} onClick={() => shiftDay(1)}>
            ›
          </button>
          {dayOffset !== 0 ? (
            <button type="button" className="btn ghost sm" onClick={resetDay}>
              {t("Today")}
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
        <p className="empty">{t("No spaces in this category")}</p>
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
            const metaParts = [sp.place, sp.cap > 0 ? t("{n, plural, one {# person} other {# people}}", { n: sp.cap }) : ""]
              .filter(Boolean)
              .join(" · ");

            return (
              <article key={sp.id} className="sp-card">
                <div className="sp-media">
                  {!closed ? (
                    <button
                      type="button"
                      className="sp-media-trigger"
                      aria-label={`${t("View")} ${sp.name}`}
                      onClick={() => onOpenBook(sp.id)}
                    >
                      <SpaceVisual space={sp} useFile={useFile} prevLabel={t("Previous photo")} nextLabel={t("Next photo")} />
                    </button>
                  ) : (
                    <SpaceVisual space={sp} useFile={useFile} prevLabel={t("Previous photo")} nextLabel={t("Next photo")} />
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
                  {sp.exhibition ? <div className="sp-exhibit-pill">{t("On view · {title}", { title: sp.exhibition })}</div> : null}
                </div>

                <div className="sp-card-body">
                  <div className="sp-card-head">
                    <h3 className="sp-card-title" dir="auto">
                      {sp.name}
                      <Unsent pending={sp.pending} />
                    </h3>
                    {!closed && access.canManage ? (
                      <button type="button" className="btn ghost sm sp-card-edit" onClick={() => onEditSpace(sp)}>
                        {t("Edit")}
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
                              aria-label={t("Select {space} at {hour}:00", { space: sp.name, hour: String(hour).padStart(2, "0") })}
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
                        const label = closedFuture ? `${h.title} · ${t("Not held: the city closed")}` : h.title;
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
                          {sp.rule === "open" ? t("Request for Event") : access.instant ? t("Book") : t("Request")}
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
    <section className="sp-list" aria-label={t("Space directory")}>
      {board.spaces.map((sp) => {
        const access = accessOfSpace(board, sp);
        const live = liveSpaceStatus(sp, board.holds, board.now, board.todayFrom, board.todayTo, board.zone, cut, t);
        return (
          <article key={sp.id} className="sp-item">
            <div className="sp-item-main">
              <div className="sp-item-head">
                <h3 dir="auto">{sp.name}</h3>
                <span className={live.busy ? "sp-pill wait" : "sp-pill ok"}>{live.label}</span>
                {sp.exhibition ? <span className="sp-pill podcast">{t("On view · {title}", { title: sp.exhibition })}</span> : null}
                <Unsent pending={sp.pending} />
              </div>
              <p>
                {[sp.place, sp.cap > 0 ? t("{n, plural, one {# person} other {# people}}", { n: sp.cap }) : "", sp.hours, sp.about]
                  .filter(Boolean)
                  .join(" · ")}
              </p>
            </div>
            {closed ? null : (
              <div className="acts">
                <button type="button" className="btn" onClick={() => onBook(sp.id)}>
                  {access.instant ? t("Book") : t("Request")}
                </button>
                {access.canManage ? (
                  <button type="button" className="btn ghost" onClick={() => onEdit(sp)}>
                    {t("Edit")}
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
  readonly cancelHold: SpacesFace["cancelHold"];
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
    return <p className="empty">{t("You have no bookings yet")}</p>;
  }

  const onCancel = async (id: string): Promise<void> => {
    setBusyId(id);
    try {
      await cancelHold(id);
      toast(t("Canceled"));
    } catch (err) {
      toast(errMsg(err), true);
    }
    setBusyId("");
  };

  return (
    <section className="sp-list" aria-label={t("My bookings")}>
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
          ? t("Not held: the city closed")
          : h.standing === "ok"
            ? t("Scheduled")
            : h.standing === "no"
              ? t("Not approved")
              : t("To Confirm");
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
                {h.checkedIn ? <span className="sp-pill ok">{t("Checked in")}</span> : null}
                {fromTag ? <span className={h.from === "podcast" ? "sp-pill podcast" : "sp-pill muted"}>{fromTag}</span> : null}
                <Unsent pending={h.pending} />
              </div>
              <p>
                {[
                  sp?.name ?? "",
                  `${fmt.dateTime(h.start, { month: "short", day: "numeric" })} ${hmOf(h.start, board.zone)}–${hmOf(h.end, board.zone)}`,
                  h.standing === "no" ? (h.lost ? t(SLOT_TAKEN) : h.why) : "",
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
                      {t("Scan to Check In")}
                    </button>
                  ) : null}
                  <button type="button" className="btn" disabled={busyId === h.id} onClick={() => void onCancel(h.id)}>
                    {t("Cancel")}
                  </button>
                </div>
              )
            ) : h.eventHold && h.ref ? (
              <div className="acts">
                <a className="btn" href={`/events/${recordSlug(h.ref, h.title, holdCodes)}`}>
                  {t("View Event")}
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
  const requesterDid = h.requesterDid ?? (!h.eventHold ? h.by : "");
  const resolvedWho = useName(requesterDid);
  const who = requesterDid ? resolvedWho : (h.requesterLabel ?? "");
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
          {notHeld(h, cut) ? <span className="sp-pill muted">{t("Not held: the city closed")}</span> : null}
          <Unsent pending={h.pending} />
        </div>
        <p>
          {[
            space?.name ?? "",
            `${fmt.dateTime(h.start, { month: "short", day: "numeric" })} ${hmOf(h.start, zone)}–${hmOf(h.end, zone)}`,
            who ? `${t("Requested by")} · ${who}` : "",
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
              {screenOpen ? t("Hide Details") : t("View Details")}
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
              aria-label={t("Note for applicant (optional)")}
              placeholder={t("Briefly explain why")}
              onChange={(e) => setRejectWhy(e.target.value)}
            />
            <div className="sp-reject-acts">
              <button type="button" className="btn" disabled={busy} onClick={() => setRejectOpen(false)}>
                {t("Cancel")}
              </button>
              <button type="button" className="btn sp-danger" disabled={busy} onClick={() => onDecision(h.id, false, rejectWhy)}>
                {t("Confirm Decline")}
              </button>
            </div>
          </div>
        ) : null}
      </div>
      {closed ? null : (
        <div className="acts">
          <button type="button" className="btn accent" disabled={busy} onClick={() => onDecision(h.id, true)}>
            {t("Approve")}
          </button>
          <button type="button" className="btn" disabled={busy} onClick={() => setRejectOpen((v) => !v)}>
            {t("Decline")}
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
  readonly reviewHold: SpacesFace["reviewHold"];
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
    return <p className="empty">{t("No requests waiting for confirmation")}</p>;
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
    <section className="sp-list" aria-label={t("To Confirm")}>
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
  readonly book: SpacesFace["book"];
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
      return { ymd, label: idx === 0 ? `${t("Today")} · ${label}` : idx === 1 ? `${t("Tomorrow")} · ${label}` : label };
    });
  }, [todayYmd, board.zone, t]);

  const spanText = `${startHm}–${endHm}`;
  const noFreeToday = firstFree === null;

  const submit = async (e?: FormEvent): Promise<void> => {
    e?.preventDefault();
    if (!picked || busy || noFreeToday) return;
    if (!purpose.trim()) {
      setError(t("Enter a purpose."));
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
      toast(isDirect ? t("Booked") : t("Request submitted"));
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
      title={picked ? picked.name : t("Book a Slot")}
      closeLabel={t("Close")}
      {...(error ? { error } : {})}
      actions={
        <>
          {picked && access.canManage ? (
            <button type="button" className="btn ghost sp-left" onClick={() => onEditSpace(picked)}>
              {t("Edit Space")}
            </button>
          ) : null}
          <button type="button" className="btn" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button type="button" className="btn sp-cta" disabled={busy || noFreeToday || Boolean(conflict)} onClick={() => void submit()}>
            {noFreeToday ? t("Day Full") : isDirect ? t("Book {span}", { span: spanText }) : t("Request {span}", { span: spanText })}
          </button>
        </>
      }
    >
      {picked ? (
        <>
          <div className="sp-sheet-hero">
            <SpaceVisual space={picked} useFile={useFile} interactive prevLabel={t("Previous photo")} nextLabel={t("Next photo")} />
          </div>
          {picked.exhibition ? <div className="sp-exhibit-banner">{t("On view · {title}", { title: picked.exhibition })}</div> : null}
        </>
      ) : null}

      <div className="sp-form">
        <div className="sp-row2">
          <label className="sp-field" htmlFor={`${idPrefix}-space`}>
            <span>{t("Space")}</span>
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
            <span>{t("Date")}</span>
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
          <p className="sp-note-line">{t("All slots on this date are booked. Choose another date.")}</p>
        ) : (
          <>
            <div className="sp-field">
              <span>{t("Start time")}</span>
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
              <span>{t("Duration")}</span>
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
                      {t("{n, plural, one {# hr} other {# hrs}}", { n: dur })}
                    </button>
                  );
                })}
              </div>
            </div>
          </>
        )}

        <SpaceSchedulePanel t={t} space={picked} holds={board.holds} startMs={startMs} endMs={endMs} tz={board.zone} conflict={conflict} />

        <label className="sp-field" htmlFor={`${idPrefix}-purpose`}>
          <span>{t("Topic")}</span>
          <input
            id={`${idPrefix}-purpose`}
            type="text"
            value={purpose}
            maxLength={HOLD_TITLE_MAX}
            dir="auto"
            placeholder={t("Like Episode 4 recording or design sync")}
            onChange={(e) => setPurpose(e.target.value)}
          />
        </label>

        {!isDirect && !screenDef ? (
          <label className="sp-field" htmlFor={`${idPrefix}-note`}>
            <span>{t("Note to steward (optional)")}</span>
            <input
              id={`${idPrefix}-note`}
              type="text"
              value={note}
              maxLength={HOLD_NOTE_MAX}
              dir="auto"
              placeholder={t("Group size, gear needs or context")}
              onChange={(e) => setNote(e.target.value)}
            />
          </label>
        ) : null}

        {screenDef ? (
          <div className="sp-screen-box">
            <h3 className="sp-screen-heading">{t(screenDef.title) || t("Request details")}</h3>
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
  readonly cancelHold: SpacesFace["cancelHold"];
  readonly reviewHold: SpacesFace["reviewHold"];
  readonly checkInHold: SpacesProps["checkInHold"];
  readonly go: SpacesProps["go"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const hold = board.holds.find((h) => h.id === holdId);
  const requesterDid = hold ? (hold.requesterDid ?? (!hold.eventHold ? hold.by : "")) : "";
  const resolvedWho = useName(requesterDid);
  const who = hold ? (requesterDid ? resolvedWho : (hold.requesterLabel ?? "")) : "";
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
      closeLabel={t("Close")}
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
              {t("View Event")}
            </button>
          ) : null}
          {canStewardCheckin && checkInHold ? (
            <button
              type="button"
              className="btn"
              disabled={busy}
              onClick={() => void act(() => checkInHold(hold.id), t("Marked as arrived"))}
            >
              {t("Mark Arrived")}
            </button>
          ) : null}
          {canCancel ? (
            <button type="button" className="btn" disabled={busy} onClick={() => void act(() => cancelHold(hold.id), t("Canceled"))}>
              {t("Cancel Slot")}
            </button>
          ) : null}
          {canReview ? (
            <>
              <button
                type="button"
                className="btn"
                disabled={busy}
                onClick={() =>
                  void act(() => decided(t, reviewHold({ city, holdId: hold.id, decision: "decline", reason: why })), t("Declined"))
                }
              >
                {t("Decline")}
              </button>
              <button
                type="button"
                className="btn sp-cta"
                disabled={busy}
                onClick={() => void act(() => decided(t, reviewHold({ city, holdId: hold.id, decision: "approve" })), t("Approved"))}
              >
                {t("Approve")}
              </button>
            </>
          ) : null}
        </>
      }
    >
      <div className="sp-kv">
        <div>
          <span>{t("Space")}</span>
          <b>{sp?.name ?? ""}</b>
        </div>
        <div>
          <span>{t("Time")}</span>
          <b>
            {`${fmt.dateTime(hold.start, { month: "short", day: "numeric", weekday: "short" })} ${hmOf(
              hold.start,
              board.zone,
            )}–${hmOf(hold.end, board.zone)}`}
          </b>
        </div>
        {who ? (
          <div>
            <span>{t("Requested by")}</span>
            <b>{who}</b>
          </div>
        ) : null}
        <div>
          <span>{t("Status")}</span>
          <b>
            {notHeld(hold, cut)
              ? t("Not held: the city closed")
              : hold.standing === "ok"
                ? hold.checkedIn
                  ? t("Checked in")
                  : t("Scheduled")
                : hold.standing === "no"
                  ? t("Not approved")
                  : t("To Confirm")}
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
          <h3 className="sp-screen-heading">{t("Request Details")}</h3>
          <ScreenDetails entry={screenEntry} space={sp} defs={board.screenDefs} t={t} />
        </div>
      ) : null}

      {closed && (mayCancel || mayReview) ? (
        <p className="muted sp-mt">{t("This city has closed. You can no longer change bookings.")}</p>
      ) : null}

      {canReview ? (
        <label className="sp-field sp-mt">
          <span>{t("Note for applicant (optional)")}</span>
          <input
            type="text"
            value={why}
            maxLength={REVIEW_WHY_MAX}
            dir="auto"
            placeholder={t("Briefly explain why")}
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
  go,
  toast,
  t,
}: {
  readonly board: SpacesBoard;
  readonly edit?: CitySpace;
  readonly useFile: SpacesProps["useFile"];
  readonly onClose: () => void;
  readonly saveSpace: SpacesFace["saveSpace"];
  readonly removeSpace: SpacesFace["removeSpace"];
  readonly uploadPhoto: SpacesProps["uploadPhoto"];
  readonly venueQrToken: SpacesProps["venueQrToken"];
  readonly readImage: SpacesProps["readImage"];
  readonly copyText: SpacesProps["copyText"];
  readonly go: SpacesProps["go"];
  readonly toast: SpacesProps["toast"];
  readonly t: T;
}): ReactNode {
  const idPrefix = useId();
  const existingPolicy = edit ? board.policies?.get(edit.id) : undefined;
  const parsedSpec = useMemo<SimpleAccessSpec>(() => {
    if (existingPolicy?.instant) return inspectSimpleAccessPolicy(existingPolicy.instant);
    if (!edit) return { baseGroup: "resident", needAny: [], pauseCooldown: false };
    return { baseGroup: !existingPolicy && edit.rule === "direct" ? "member" : "none", needAny: [], pauseCooldown: Boolean(edit.graceMin) };
  }, [existingPolicy, edit]);

  const currentStewards = existingPolicy?.stewards;
  const currentSteward = currentStewards?.op === "atom" ? currentStewards.id : "";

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
  const [cohortRef, setCohortRef] = useState(parsedSpec.cohortRef ?? "");
  const [needAny, setNeedAny] = useState<readonly CohortAtomId[]>(parsedSpec.needAny);
  const [requireCheckin, setRequireCheckin] = useState(Boolean(edit?.graceMin && edit.graceMin > 0) || parsedSpec.pauseCooldown);
  const [steward, setSteward] = useState<string>();
  const [qrToken, setQrToken] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  const canManageCity = board.canManageCity ?? board.canManage;

  const screenOptions = useMemo(() => {
    const out: Array<{ readonly id: string; readonly label: string }> = [
      { id: "", label: t("None") },
      { id: "space-screen:podcast", label: t("Podcast Studio Form") },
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

  const { stewardChoices, credentialChoices } = useMemo(() => {
    const badges = board.cohorts?.badges ?? [];
    const stewards: Array<{ readonly id: CohortAtomId; readonly label: string }> = [];
    for (const b of badges) stewards.push({ id: `badge:${b.slug}`, label: b.title });
    for (const name of [...new Set(badges.flatMap((b) => b.permissions ?? []))].sort()) {
      stewards.push({ id: `permission:${name}`, label: `${t("Permission")} · ${name}` });
    }
    const items = [...stewards];
    for (const p of board.cohorts?.poaps ?? []) {
      items.push({ id: `fact:poap:${p.id}`, label: `${t("Keepsake")} · ${p.title}` });
    }
    for (const id of parsedSpec.needAny) {
      if (!items.some((item) => item.id === id)) items.push({ id, label: `${t("Inactive")} · ${atomTitleOf(id, board, t)}` });
    }
    return { stewardChoices: stewards, credentialChoices: items };
  }, [board, parsedSpec, t]);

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
      setError(t("Enter a space name."));
      return;
    }
    setBusy(true);
    setError("");
    const parsedCap = Number.parseInt(cap, 10);
    const cleanScreen = screenForm.trim().slice(0, SPACE_SCREEN_FORM_MAX);
    const kind: SpaceKind = category === "venue" || category === "commons" ? "public" : "room";
    const rule: SpaceRule = isOpenWalkin ? "open" : baseGroup === "member" && needAny.length === 0 && !cleanScreen ? "direct" : "review";
    const access: SimpleAccessSpec = {
      baseGroup: isOpenWalkin ? "none" : baseGroup,
      needAny: isOpenWalkin || baseGroup === "none" || baseGroup === "cohort" ? [] : needAny,
      pauseCooldown: requireCheckin,
      ...(!isOpenWalkin && baseGroup === "cohort" && cohortRef ? { cohortRef } : {}),
    };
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
        ...(!existingPolicy || !sameData(access, parsedSpec) ? { access } : {}),
        ...(canManageCity && steward !== undefined
          ? steward.startsWith("permission:")
            ? { stewardPermission: steward.slice(11) }
            : { stewardBadge: steward.slice(6) }
          : {}),
        screenForm: cleanScreen,
      });
      onClose();
      toast(t("Saved"));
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
      toast(t("Space deleted"));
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
      title={edit ? t("Edit Space") : t("Add Space")}
      closeLabel={t("Close")}
      {...(error ? { error } : {})}
      actions={
        confirmRemove ? (
          <>
            <button type="button" className="btn" onClick={() => setConfirmRemove(false)}>
              {t("Cancel")}
            </button>
            <button type="button" className="btn sp-danger" disabled={busy} onClick={() => void doRemove()}>
              {t("Delete")}
            </button>
          </>
        ) : (
          <>
            {edit && canManageCity ? (
              <button type="button" className="btn ghost sp-left" onClick={() => setConfirmRemove(true)}>
                {t("Delete Space")}
              </button>
            ) : null}
            <button type="button" className="btn" onClick={onClose}>
              {t("Cancel")}
            </button>
            <button type="submit" form={`${idPrefix}-spform`} className="btn sp-cta" disabled={busy}>
              {t("Save")}
            </button>
          </>
        )
      }
    >
      <div className="sp-seg-switch" role="tablist" aria-label={t("Space settings")}>
        <button
          type="button"
          role="tab"
          aria-selected={section === "gallery"}
          className={section === "gallery" ? "sp-seg-btn on" : "sp-seg-btn"}
          onClick={() => setSection("gallery")}
        >
          {t("Photos & Exhibition")}
        </button>
        <button
          type="button"
          role="tab"
          aria-selected={section === "access"}
          className={section === "access" ? "sp-seg-btn on" : "sp-seg-btn"}
          onClick={() => setSection("access")}
        >
          {t("Access")}
        </button>
      </div>

      <form id={`${idPrefix}-spform`} className="sp-form" onSubmit={submit}>
        {section === "gallery" ? (
          <>
            <label className="sp-field" htmlFor={`${idPrefix}-name`}>
              <span>{t("Name")}</span>
              <input
                id={`${idPrefix}-name`}
                type="text"
                value={name}
                maxLength={SPACE_NAME_MAX}
                dir="auto"
                placeholder={t("Like Content Studio or Main Gallery")}
                onChange={(e) => setName(e.target.value)}
              />
            </label>

            {readImage && uploadPhoto ? (
              <div className="sp-field">
                <span>{t("Space & exhibition photos")}</span>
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
                          placeholder={t("Caption (optional)")}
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
                          {t("Remove")}
                        </button>
                      </div>
                    ))}
                  </div>
                ) : null}
                {photos.length < 8 ? (
                  <label className="sp-upload-label">
                    <span>{t("Upload Space or Exhibition Photo")}</span>
                    <input type="file" accept="image/*" disabled={busy} onChange={(e) => void onFilePick(e)} />
                  </label>
                ) : null}
              </div>
            ) : null}

            <label className="sp-field" htmlFor={`${idPrefix}-exhibition`}>
              <span>{t("Current exhibition (optional)")}</span>
              <input
                id={`${idPrefix}-exhibition`}
                type="text"
                value={exhibition}
                maxLength={SPACE_EXHIBITION_MAX}
                dir="auto"
                placeholder={t("Like Soundscapes of Chiang Mai (leave blank if none)")}
                onChange={(e) => setExhibition(e.target.value)}
              />
            </label>

            <div className="sp-row2">
              <label className="sp-field" htmlFor={`${idPrefix}-category`}>
                <span>{t("Type")}</span>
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
                <span>{t("Capacity")}</span>
                <input id={`${idPrefix}-cap`} type="number" min={0} max={9999} value={cap} onChange={(e) => setCap(e.target.value)} />
              </label>
            </div>

            <div className="sp-row2">
              <label className="sp-field" htmlFor={`${idPrefix}-place`}>
                <span>{t("Location")}</span>
                <input
                  id={`${idPrefix}-place`}
                  type="text"
                  value={place}
                  maxLength={SPACE_PLACE_MAX}
                  dir="auto"
                  placeholder={t("Like Main Building, 2F")}
                  onChange={(e) => setPlace(e.target.value)}
                />
              </label>

              <label className="sp-field" htmlFor={`${idPrefix}-hours`}>
                <span>{t("Hours")}</span>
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
              <span>{t("Highlights (optional, comma-separated)")}</span>
              <input
                id={`${idPrefix}-highlights`}
                type="text"
                value={highlightsText}
                maxLength={240}
                dir="auto"
                placeholder={t("Like 4x mics, acoustic isolation, daylight")}
                onChange={(e) => setHighlightsText(e.target.value)}
              />
            </label>

            <label className="sp-field" htmlFor={`${idPrefix}-about`}>
              <span>{t("About")}</span>
              <input
                id={`${idPrefix}-about`}
                type="text"
                value={about}
                maxLength={SPACE_ABOUT_MAX}
                dir="auto"
                placeholder={t("Atmosphere, equipment and house etiquette")}
                onChange={(e) => setAbout(e.target.value)}
              />
            </label>

            <label className="sp-field" htmlFor={`${idPrefix}-screen`}>
              <span>{t("Request form (optional)")}</span>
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
              <span>{t("Open for daily walk-in (request slots only for events)")}</span>
            </label>

            {!isOpenWalkin ? (
              <>
                <label className="sp-field" htmlFor={`${idPrefix}-basegroup`}>
                  <span>{t("Who can book instantly")}</span>
                  <select
                    id={`${idPrefix}-basegroup`}
                    value={baseGroup}
                    onChange={(e) => {
                      const v = e.target.value;
                      if (v === "cohort") {
                        setBaseGroup("cohort");
                        if (!cohortRef && board.cohorts?.cohortList?.[0]) {
                          setCohortRef(board.cohorts.cohortList[0].slug);
                        }
                      } else {
                        setBaseGroup(v === "member" || v === "resident" || v === "officer" ? v : "none");
                      }
                    }}
                  >
                    <option value="member">{t("All members")}</option>
                    <option value="resident">{t("Residents")}</option>
                    <option value="officer">{t("Coordinators & curators")}</option>
                    {(board.cohorts?.cohortList?.length ?? 0) > 0 || baseGroup === "cohort" ? (
                      <option value="cohort">{t("By Embassy cohort")}</option>
                    ) : null}
                    <option value="none">{t("Everyone requests confirmation")}</option>
                  </select>
                </label>

                {baseGroup === "cohort" && (board.cohorts?.cohortList?.length ?? 0) > 0 ? (
                  <label className="sp-field" htmlFor={`${idPrefix}-cohort`}>
                    <span>{t("Choose cohort")}</span>
                    <select id={`${idPrefix}-cohort`} value={cohortRef} onChange={(e) => setCohortRef(e.target.value)}>
                      {(board.cohorts?.cohortList ?? []).map((c) => (
                        <option key={c.slug} value={c.slug}>
                          {c.title}
                        </option>
                      ))}
                    </select>
                  </label>
                ) : null}

                {baseGroup !== "none" && baseGroup !== "cohort" && credentialChoices.length > 0 ? (
                  <div className="sp-field">
                    <span>{t("Also require any of these roles, permissions, or keepsakes (optional)")}</span>
                    <div className="sp-credentials">
                      {credentialChoices.map((c) => {
                        const on = needAny.includes(c.id);
                        return (
                          <button
                            key={c.id}
                            type="button"
                            className={on ? "sp-pill-btn on" : "sp-pill-btn"}
                            aria-pressed={on}
                            disabled={!on && needAny.length >= SPACE_CREDENTIALS_MAX}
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
                  <span>{t("Require QR check-in within 15 min (7-day pause on no-show)")}</span>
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
                                if (ok) toast(t("Check-in code copied"));
                              });
                            }}
                          >
                            {t("Copy Code")}
                          </button>
                        ) : null}
                      </div>
                    ) : (
                      <button type="button" className="btn sm" disabled={busy} onClick={() => void showDoorQr()}>
                        {t("Show Door Check-in QR")}
                      </button>
                    )}
                  </div>
                ) : null}
              </>
            ) : null}

            {canManageCity && (stewardChoices.length > 0 || currentSteward) ? (
              <label className="sp-field" htmlFor={`${idPrefix}-steward`}>
                <span>{t("Steward role or permission (optional)")}</span>
                <select id={`${idPrefix}-steward`} value={steward ?? currentSteward} onChange={(e) => setSteward(e.target.value)}>
                  <option value="">{t("Coordinators & curators only")}</option>
                  {currentSteward && !stewardChoices.some((choice) => choice.id === currentSteward) ? (
                    <option value={currentSteward}>{atomTitleOf(currentSteward, board, t)}</option>
                  ) : null}
                  {stewardChoices.map((choice) => (
                    <option key={choice.id} value={choice.id}>
                      {choice.label}
                    </option>
                  ))}
                </select>
              </label>
            ) : null}

            <div>
              <button
                type="button"
                className="sp-link-btn"
                onClick={() => {
                  onClose();
                  go(canManageCity ? "/embassy/roles" : "/role");
                }}
              >
                {canManageCity ? t("Manage Roles") : t("View Roles")}
              </button>
            </div>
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
      toast(t("Check-in complete"));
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
      title={t("Check In")}
      closeLabel={t("Close")}
      {...(error ? { error } : {})}
      actions={
        <>
          <button type="button" className="btn" onClick={onClose}>
            {t("Cancel")}
          </button>
          <button type="submit" form={`${idPrefix}-chkform`} className="btn sp-cta" disabled={busy}>
            {t("Confirm Check-In")}
          </button>
        </>
      }
    >
      <form id={`${idPrefix}-chkform`} className="sp-form" onSubmit={submit}>
        <label className="sp-field" htmlFor={`${idPrefix}-qr`}>
          <span>{t("Door check-in code")}</span>
          <input
            id={`${idPrefix}-qr`}
            type="text"
            value={token}
            dir="auto"
            placeholder={t("Paste or scan the code at the room entrance")}
            onChange={(e) => setToken(e.target.value)}
          />
        </label>
      </form>
    </Sheet>
  );
}
