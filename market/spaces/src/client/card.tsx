import type { EntryProps, Source } from "@pol/ui";
import { DeskCard, DeskHead, DeskMore } from "@pol/ui-kit/desk-card";
import { SectionSkeleton } from "@pol/ui-kit/page-state";
import type {} from "@pol/ui-widgets/model";
import { type ReactNode, useMemo, useState } from "react";
import type { CitySpace, SpacesBoard } from "../model.ts";
import { epochOf, ymdOf } from "./time.ts";
import "./card.css";

export interface SpacesCardFace {
  readonly hooks: {
    readonly board: Source<SpacesBoard>;
  };
}

export interface SpacesQuickBookInput {
  readonly space: string;
  readonly start: number;
  readonly end: number;
  readonly title: string;
}

export interface SpacesQuickFace extends SpacesCardFace {
  readonly book: (input: SpacesQuickBookInput) => Promise<string>;
}

type CardProps = EntryProps<"desk.widget", SpacesCardFace, never, "spaces">;
type QuickProps = EntryProps<"desk.quick", SpacesQuickFace, never, "spaces">;
type Say = CardProps["t"];

const TODAY_WINDOWS = [
  ["10:00", "12:00"],
  ["14:00", "16:00"],
  ["16:00", "18:00"],
  ["18:00", "20:00"],
  ["20:00", "22:00"],
] as const;

const QUICK_PURPOSES = ["Working Group", "Quiet Study", "Recording"] as const;

type QuickPurpose = (typeof QUICK_PURPOSES)[number];

interface RoomWindow {
  readonly label: string;
  readonly start: number;
  readonly end: number;
}

interface RoomSlotRow {
  readonly space: CitySpace;
  readonly code: string;
  readonly windows: readonly RoomWindow[];
}

const CJK_CHAR = /[\u3400-\u9fff]/;

export function venueCodeOf(space: Pick<CitySpace, "id" | "name" | "place">): string {
  const combined = `${space.place} ${space.name}`;
  const lower = combined.toLowerCase();
  if (lower.includes("library") || combined.includes("图书")) return "LIB";
  if (lower.includes("commons") || combined.includes("公共")) return "CMN";
  if (lower.includes("longevity") || combined.includes("长寿")) return "LNG";
  const token = /\b([A-Z]{2,4}|\d+F)\b/.exec(combined)?.[1];
  if (token) return token;
  const place = space.place.trim();
  if (place !== "") {
    if (CJK_CHAR.test(place)) return [...place].slice(0, 2).join("");
    const words = place.split(/[\s·/-]+/).filter(Boolean);
    if (words.length >= 2) {
      return words
        .slice(0, 3)
        .map((w) => (w[0] ?? "").toUpperCase())
        .join("");
    }
    return (
      place
        .replace(/[^a-zA-Z0-9]/g, "")
        .slice(0, 3)
        .toUpperCase() || "RM"
    );
  }
  if (CJK_CHAR.test(space.name)) return [...space.name.trim()].slice(0, 2).join("");
  const clean = (space.name || space.id.replace(/^sp-/, "")).replace(/[^a-zA-Z0-9]/g, "");
  return (clean.slice(0, 3) || "RM").toUpperCase();
}

export function openWindowsToday(board: Pick<SpacesBoard, "now" | "zone" | "holds">, spaceId: string): readonly RoomWindow[] {
  const day = ymdOf(board.now, board.zone);
  const out: RoomWindow[] = [];
  for (const [fromHm, toHm] of TODAY_WINDOWS) {
    const start = epochOf(day, fromHm, board.zone);
    const end = epochOf(day, toHm, board.zone);
    if (!Number.isFinite(start) || !Number.isFinite(end) || start < board.now) continue;
    const busy = board.holds.some(
      (h) => h.space === spaceId && (h.standing === "ok" || h.standing === "wait") && h.end > h.start && start < h.end && end > h.start,
    );
    if (!busy) out.push({ label: `${fromHm}–${toHm}`, start, end });
  }
  return out;
}

export function activeRoomRows(board: Pick<SpacesBoard, "now" | "zone" | "spaces" | "holds">, limit = 4): readonly RoomSlotRow[] {
  const ordered = [...board.spaces].sort((a, b) => {
    const aBook = a.rule === "open" ? 1 : 0;
    const bBook = b.rule === "open" ? 1 : 0;
    return aBook - bBook || a.order - b.order || a.id.localeCompare(b.id);
  });
  return ordered.slice(0, Math.max(0, limit)).map((space) => ({
    space,
    code: venueCodeOf(space),
    windows: openWindowsToday(board, space.id),
  }));
}

function roomSpecOf(space: CitySpace, t: Say): string {
  const cap = space.cap > 0 ? t("{n}p", { n: space.cap }) : "";
  const equip =
    space.highlights && space.highlights.length > 0 ? space.highlights.slice(0, 2).join(" · ") : space.about.trim() || space.place.trim();
  return [cap, equip].filter(Boolean).join(" · ");
}

function RoomsBlueprintArt(): ReactNode {
  return (
    <svg className="sp-w-blueprint" viewBox="0 0 320 68" preserveAspectRatio="xMidYMid slice" aria-hidden="true">
      <g fill="none" stroke="currentColor" strokeWidth="1.2" opacity="0.22">
        <rect x="14" y="10" width="84" height="48" rx="4" />
        <line x1="56" y1="10" x2="56" y2="42" />
        <rect x="114" y="10" width="92" height="48" rx="4" />
        <circle cx="160" cy="34" r="13" />
        <rect x="222" y="10" width="84" height="48" rx="4" />
        <path d="M242 42 Q264 20 286 42" />
      </g>
    </svg>
  );
}

function StripCover({
  photo,
  useFile,
  children,
}: {
  readonly photo: { readonly cid: string; readonly mime: string } | undefined;
  readonly useFile: CardProps["useFile"];
  readonly children: ReactNode;
}): ReactNode {
  const src = useFile(photo?.cid ?? "", photo?.mime ?? "image/jpeg");
  const hasPhoto = Boolean(photo?.cid && src);
  return (
    <div className="sp-w-strip" data-photo={hasPhoto ? "" : undefined}>
      {hasPhoto ? <img className="sp-w-photo" src={src} alt="" loading="lazy" /> : <RoomsBlueprintArt />}
      {hasPhoto ? <span className="sp-w-shade" aria-hidden="true" /> : null}
      <div className="sp-w-arch-head">{children}</div>
    </div>
  );
}

export function SpacesCard({ size, mark, name, useBoard, useFile, t }: CardProps): ReactNode {
  const board = useBoard((b) => b);
  const limit = size === "medium" ? 2 : 4;
  const rows = useMemo(() => activeRoomRows(board, limit), [board, limit]);
  const allCodes = useMemo(() => {
    const codes = [...new Set(board.spaces.map(venueCodeOf))].slice(0, 4);
    return codes.join(" · ");
  }, [board.spaces]);
  const openCount = useMemo(() => activeRoomRows(board, board.spaces.length).filter((r) => r.windows.length > 0).length, [board]);

  if ((!board.loaded || board.syncing) && board.spaces.length === 0) {
    return (
      <DeskCard>
        <DeskHead mark={mark} name={name} href="/spaces" />
        <SectionSkeleton variant="rows" />
      </DeskCard>
    );
  }

  if (rows.length === 0) {
    return (
      <DeskCard>
        <DeskHead mark={mark} name={name} href="/spaces" />
        <div className="sp-w-resting">
          <RoomsBlueprintArt />
          <p className="sp-w-none">{t("No spaces yet.")}</p>
        </div>
        <DeskMore href="/spaces">{t("Open Spaces")}</DeskMore>
      </DeskCard>
    );
  }

  const firstPhoto = board.spaces.flatMap((s) => s.photos ?? [])[0];
  const aside = t("{n} open today", { n: openCount });

  return (
    <DeskCard>
      <DeskHead mark={mark} name={name} href="/spaces" aside={aside} />
      <StripCover photo={firstPhoto ? { cid: firstPhoto.cid, mime: firstPhoto.mime } : undefined} useFile={useFile}>
        <span className="sp-w-arch-title">{t("{n, plural, one {# space} other {# spaces}}", { n: board.spaces.length })}</span>
        {allCodes ? <span className="sp-w-arch-codes">{allCodes}</span> : null}
      </StripCover>
      <div className="sp-w-rows">
        {rows.map(({ space, code, windows }) => (
          <a key={space.id} className="sp-w-row" href="/spaces" data-quick-item={space.id}>
            <span className="sp-w-main">
              <span className="sp-w-code">{code}</span>
              <span className="sp-w-info">
                <span className="sp-w-name">{space.name}</span>
                <span className="sp-w-spec">{roomSpecOf(space, t)}</span>
              </span>
            </span>
            <span className="sp-w-slots">
              {windows.length > 0 ? (
                windows.slice(0, 2).map((w) => (
                  <span key={w.label} className="sp-w-slot" data-quick-item={`${space.id}|${w.label}`}>
                    {w.label}
                  </span>
                ))
              ) : (
                <span className="sp-w-full">{t("Full today")}</span>
              )}
            </span>
          </a>
        ))}
      </div>
    </DeskCard>
  );
}

function purposeLabel(purpose: QuickPurpose, t: QuickProps["t"]): string {
  if (purpose === "Working Group") return t("Working Group");
  if (purpose === "Quiet Study") return t("Quiet Study");
  return t("Recording");
}

function requiresSpacesForm(board: SpacesBoard, space: CitySpace): boolean {
  if (space.screenForm?.trim()) return true;
  const access = board.accessBySpace?.get(space.id);
  if (!access) return false;
  return access.blockedByCooldown || (!access.instant && access.missingAny.length > 0 && space.rule === "direct");
}

export function SpacesQuick({ item, go, useBoard, useCity, toast, book, t }: QuickProps): ReactNode {
  const board = useBoard((b) => b);
  const closed = useCity((c) => c.closed !== undefined);
  const rows = useMemo(() => activeRoomRows(board, 6), [board]);
  const defaultSpaceId = rows.find((r) => r.windows.length > 0)?.space.id ?? rows[0]?.space.id ?? "";
  const [initSpace = "", initSlot = ""] = (item ?? "").split("|");
  const [spaceId, setSpaceId] = useState<string>(initSpace);
  const [slotLabel, setSlotLabel] = useState<string>(initSlot);
  const [purpose, setPurpose] = useState<QuickPurpose>("Working Group");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [bookedKeys, setBookedKeys] = useState<ReadonlySet<string>>(() => new Set());

  const activeRow = rows.find((r) => r.space.id === (spaceId || defaultSpaceId)) ?? rows[0];
  const selectedSlot = activeRow?.windows.find((w) => w.label === slotLabel) ?? activeRow?.windows[0];

  if (!activeRow) {
    return (
      <div className="sp-q">
        <p className="sp-w-none">{t("No spaces yet.")}</p>
      </div>
    );
  }

  const picked = activeRow.space;
  const signedIn = board.me !== "";
  const needsFullPage = requiresSpacesForm(board, picked);
  const slotKey = selectedSlot ? `${picked.id}:${selectedSlot.label}` : "";
  const isBooked = slotKey !== "" && bookedKeys.has(slotKey);
  const access = board.accessBySpace?.get(picked.id);
  const instant = access ? access.instant : board.canManage || picked.rule === "direct";

  const handleBook = async (): Promise<void> => {
    if (closed) return;
    if (!signedIn || needsFullPage) {
      go("/spaces");
      return;
    }
    if (!selectedSlot || busy || isBooked) return;
    setBusy(true);
    setError("");
    try {
      await book({
        space: picked.id,
        start: selectedSlot.start,
        end: selectedSlot.end,
        title: purposeLabel(purpose, t),
      });
      setBookedKeys((prev) => new Set([...prev, slotKey]));
      toast(instant ? t("Booked") : t("Request submitted"));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="sp-q">
      <fieldset className="sp-q-rooms" aria-label={t("Select a room")}>
        {rows.map((row) => {
          const on = row.space.id === picked.id;
          return (
            <button
              key={row.space.id}
              type="button"
              className="sp-q-chip"
              aria-pressed={on}
              onClick={() => {
                setSpaceId(row.space.id);
                setSlotLabel(row.windows[0]?.label ?? "");
                setError("");
              }}
            >
              {`${row.code} · ${row.space.name}`}
            </button>
          );
        })}
      </fieldset>

      <div className="sp-q-hero">
        <div className="sp-q-hero-top">
          <span className="sp-q-title">{picked.name}</span>
          <span className="sp-w-code">{activeRow.code}</span>
        </div>
        <span className="sp-q-meta">{roomSpecOf(picked, t)}</span>
      </div>

      <div className="sp-q-sec">
        <span className="sp-q-label">{t("Available 2-hour slots today")}</span>
        {activeRow.windows.length > 0 ? (
          <fieldset className="sp-q-rooms" aria-label={t("Available 2-hour slots today")}>
            {activeRow.windows.map((w) => (
              <button
                key={w.label}
                type="button"
                className="sp-q-chip"
                data-mono=""
                aria-pressed={selectedSlot?.label === w.label}
                onClick={() => {
                  setSlotLabel(w.label);
                  setError("");
                }}
              >
                {w.label}
              </button>
            ))}
          </fieldset>
        ) : (
          <span className="sp-q-meta">{t("No open 2-hour slots left today.")}</span>
        )}
      </div>

      <div className="sp-q-sec">
        <span className="sp-q-label">{t("Purpose")}</span>
        <fieldset className="sp-q-rooms" aria-label={t("Purpose")}>
          {QUICK_PURPOSES.map((item) => (
            <button key={item} type="button" className="sp-q-chip" aria-pressed={purpose === item} onClick={() => setPurpose(item)}>
              {purposeLabel(item, t)}
            </button>
          ))}
        </fieldset>
      </div>

      {error ? (
        <p className="sp-q-err" role="alert">
          {error}
        </p>
      ) : null}

      <div className="sp-q-foot">
        <span className="sp-q-meta">{selectedSlot ? `${activeRow.code} · ${selectedSlot.label}` : activeRow.code}</span>
        {closed ? (
          <span className="sp-q-meta">{t("This city has closed.")}</span>
        ) : !signedIn ? (
          <button type="button" className="sp-q-btn" onClick={() => go("/spaces")}>
            {t("Sign In")}
          </button>
        ) : needsFullPage ? (
          <button type="button" className="sp-q-btn" onClick={() => go("/spaces")}>
            {t("Complete Form")}
          </button>
        ) : (
          <button
            type="button"
            className="sp-q-btn"
            data-ok={isBooked ? "" : undefined}
            disabled={busy || !selectedSlot || isBooked}
            onClick={() => void handleBook()}
          >
            {isBooked ? t("Booked") : t("Book Slot")}
          </button>
        )}
      </div>
    </div>
  );
}
