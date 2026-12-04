import "@pol/ui-kit/form-renderer.css";
import {
  type CitySpace,
  DAY_MS,
  epochOf,
  type FoldedFormEntry,
  findSpaceConflict,
  formatFormAnswer,
  halfHourOptions,
  hmOf,
  isHttpUrl,
  resolveSpaceScreenDef,
  SLOT_TAKEN,
  span,
  validateFormAnswers,
  ymdOf,
} from "@pol/app-kit";
import { fmt } from "@pol/ui/helpers";
import { Button } from "@pol/ui-kit/button";
import { FormRenderer } from "@pol/ui-kit/form-renderer";
import { Input } from "@pol/ui-kit/input";
import { EmptyState } from "@pol/ui-kit/page-state";
import { Sheet } from "@pol/ui-kit/sheet";
import { SpaceSchedulePanel } from "@pol/ui-kit/space-schedule";
import { type ReactNode, useEffect, useId, useMemo, useState } from "react";
import type { PodcastRoomSnapshot, PodcastSnapshot } from "../model.ts";
import type { PodcastProps, T } from "./face.ts";
import { Seg } from "./sheets.tsx";

const EMPTY_ROOM: PodcastRoomSnapshot = {
  spaces: [],
  holds: [],
  defs: new Map(),
  mine: [],
};

function defaultSlotFor(now: number, zone: number): { readonly dayYmd: string; readonly startHm: string; readonly endHm: string } {
  const [hStr = "9"] = hmOf(now, zone).split(":");
  const h = Number(hStr);
  const startHour = Number.isFinite(h) ? h + 1 : 10;
  if (startHour >= 21) {
    return { dayYmd: ymdOf(now + DAY_MS, zone), startHm: "09:00", endHm: "10:00" };
  }
  const sH = Math.max(9, startHour);
  return {
    dayYmd: ymdOf(now, zone),
    startHm: `${String(sH).padStart(2, "0")}:00`,
    endHm: `${String(sH + 1).padStart(2, "0")}:00`,
  };
}

function spaceMeta(space: CitySpace, t: T): string {
  const parts: string[] = [];
  if (space.place) parts.push(space.place);
  if (space.cap > 0) parts.push(t("{n, plural, one {~# person} other {~# people}}", { n: space.cap }));
  if (space.hours) parts.push(space.hours);
  return parts.join(" · ");
}

function BookingEntryDetails({
  entry,
  space,
  defs,
  t,
}: {
  readonly entry: FoldedFormEntry;
  readonly space?: CitySpace | undefined;
  readonly defs: PodcastRoomSnapshot["defs"];
  readonly t: T;
}): ReactNode {
  const def = resolveSpaceScreenDef(space ?? { id: "", screenForm: entry.form }, defs);
  const rows = def.fields.map((f) => ({ field: f, text: formatFormAnswer(entry.answers[f.id]) })).filter((row) => row.text !== "");
  if (rows.length === 0) return null;
  return (
    <dl className="pc-room-dl">
      {rows.map(({ field, text }) => (
        <div key={field.id} className="pc-room-dl-row">
          <dt>{t(field.label)}</dt>
          <dd>
            {field.kind === "url" && isHttpUrl(text) ? (
              <a className="pc-link" href={text} target="_blank" rel="noreferrer noopener">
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

/** Modal sheet for creators on podcast Home to reserve a podcast room and inspect their bookings. */
export function RoomBookingSheet(
  props: PodcastProps & { readonly snap: PodcastSnapshot; readonly open: boolean; readonly onOpenChange: (open: boolean) => void },
): ReactNode {
  const { snap, open, onOpenChange, t, toast, bookRoom, cancelRoomBooking, useCity } = props;
  const closed = useCity((c) => c.closed !== undefined);
  const room = snap.room ?? EMPTY_ROOM;
  const zone = snap.zone ?? 0;
  const idPrefix = useId();
  const slotDefaults = useMemo(() => defaultSlotFor(snap.now, zone), [snap.now, zone]);

  const [tab, setTab] = useState<"book" | "mine">("book");
  const [spaceId, setSpaceId] = useState("");
  const [dayYmd, setDayYmd] = useState(slotDefaults.dayYmd);
  const [startHm, setStartHm] = useState(slotDefaults.startHm);
  const [endHm, setEndHm] = useState(slotDefaults.endHm);
  const [title, setTitle] = useState("");
  const [answers, setAnswers] = useState<Readonly<Record<string, unknown>>>({});
  const [fieldErrors, setFieldErrors] = useState<Readonly<Record<string, string>>>({});
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);
  const [expandedHoldId, setExpandedHoldId] = useState<string | null>(null);

  useEffect(() => {
    if (!open) return;
    setTab(closed || room.spaces.length === 0 ? "mine" : "book");
    setSpaceId((prev) => (room.spaces.some((s) => s.id === prev) ? prev : (room.spaces[0]?.id ?? "")));
    setDayYmd(slotDefaults.dayYmd);
    setStartHm(slotDefaults.startHm);
    setEndHm(slotDefaults.endHm);
    setFieldErrors({});
    setError("");
  }, [open, closed, room.spaces, slotDefaults]);

  const pickedSpace = room.spaces.find((s) => s.id === spaceId) ?? room.spaces[0];
  const screenDef = useMemo(() => (pickedSpace ? resolveSpaceScreenDef(pickedSpace, room.defs) : undefined), [pickedSpace, room.defs]);

  const startMs = epochOf(dayYmd, startHm, zone);
  const endMs = epochOf(dayYmd, endHm, zone);
  const conflict = useMemo(
    () =>
      pickedSpace && Number.isFinite(startMs)
        ? findSpaceConflict(t, room.holds, pickedSpace, [{ day: dayYmd, start: startMs, end: endMs }], zone)
        : undefined,
    [t, room.holds, pickedSpace, dayYmd, startMs, endMs, zone],
  );

  const dayOptions = useMemo(() => {
    const baseMs = epochOf(slotDefaults.dayYmd, "12:00", zone);
    return Array.from({ length: 14 }, (_, idx) => {
      const ms = baseMs + idx * DAY_MS;
      const ymd = ymdOf(ms, zone);
      const label = fmt.dateTime(ms, { month: "short", day: "numeric", weekday: "short" });
      return { ymd, label: idx === 0 ? `${t("Today")} · ${label}` : idx === 1 ? `${t("Tomorrow")} · ${label}` : label };
    });
  }, [slotDefaults.dayYmd, zone, t]);

  const timeOptions = useMemo(() => halfHourOptions(8, 22), []);

  const submit = async (): Promise<void> => {
    if (!pickedSpace || !screenDef || !bookRoom || busy || closed) return;
    const cleanTitle = title.trim();
    if (cleanTitle === "") {
      setError(t("Enter a purpose."));
      return;
    }
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !(endMs > startMs)) {
      setError(t("Choose an end time after the start time."));
      return;
    }
    if (conflict) {
      setError(conflict.message);
      return;
    }
    const foundErrors = validateFormAnswers(screenDef.fields, answers);
    if (Object.keys(foundErrors).length > 0) {
      setFieldErrors(foundErrors);
      const firstErr = Object.values(foundErrors)[0];
      setError(firstErr ? t(firstErr) : "");
      return;
    }
    setBusy(true);
    setFieldErrors({});
    setError("");
    try {
      await bookRoom({
        spaceId: pickedSpace.id,
        start: startMs,
        end: endMs,
        title: cleanTitle,
        answers,
      });
      setTitle("");
      setAnswers({});
      setTab("mine");
      toast(t("Reservation submitted for coordinator review."));
    } catch (err) {
      setError(err instanceof Error ? err.message : String(err));
    } finally {
      setBusy(false);
    }
  };

  const cancelBooking = async (holdId: string): Promise<void> => {
    if (!cancelRoomBooking || closed || busy) return;
    setBusy(true);
    setError("");
    try {
      await cancelRoomBooking(holdId);
      toast(t("Reservation cancelled."));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  };

  const mineLabel = room.mine.length > 0 ? `${t("My Bookings")} · ${room.mine.length}` : t("My Bookings");
  const canBook = !closed && room.spaces.length > 0 && Boolean(bookRoom);

  const actions =
    tab === "book" && canBook ? (
      <>
        <Button onClick={() => onOpenChange(false)}>{t("Cancel")}</Button>
        <Button variant="primary" disabled={busy || !pickedSpace || Boolean(conflict) || !screenDef?.open} onClick={() => void submit()}>
          {busy ? t("Submitting…") : t("Submit Reservation")}
        </Button>
      </>
    ) : (
      <>
        <Button onClick={() => onOpenChange(false)}>{t("Close")}</Button>
        {canBook ? (
          <Button variant="primary" onClick={() => setTab("book")}>
            {t("New Booking")}
          </Button>
        ) : null}
      </>
    );

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("Book Podcast Room")}
      closeLabel={t("Close")}
      {...(error ? { error } : {})}
      actions={actions}
    >
      <div className="pc-room-tabs">
        <Seg
          label={t("Book Podcast Room")}
          value={tab}
          options={[
            ["book", t("New Booking")],
            ["mine", mineLabel],
          ]}
          onChange={(next) => {
            setTab(next);
            setError("");
          }}
        />
      </div>

      {closed ? <p className="pc-muted pc-small">{t("This city has closed. You can no longer submit or cancel bookings.")}</p> : null}

      {tab === "book" ? (
        room.spaces.length === 0 ? (
          <EmptyState
            title={t("No bookable podcast rooms yet")}
            description={t("Ask a coordinator to add a podcast room or enable compliance screening in Spaces.")}
          />
        ) : (
          <div className="pc-room-form">
            <label className="pc-field" htmlFor={`${idPrefix}-space`}>
              <span>{t("Podcast Room")}</span>
              <select
                id={`${idPrefix}-space`}
                className="pc-input"
                value={pickedSpace?.id ?? ""}
                disabled={closed || busy}
                onChange={(e) => {
                  setSpaceId(e.target.value);
                  setError("");
                }}
              >
                {room.spaces.map((sp) => (
                  <option key={sp.id} value={sp.id}>
                    {sp.name}
                  </option>
                ))}
              </select>
              {pickedSpace ? (
                <span className="pc-muted pc-small">
                  {spaceMeta(pickedSpace, t) || t("Bookings take effect once approved by a space coordinator.")}
                </span>
              ) : null}
            </label>

            <label className="pc-field" htmlFor={`${idPrefix}-day`}>
              <span>{t("Date")}</span>
              <select
                id={`${idPrefix}-day`}
                className="pc-input"
                value={dayYmd}
                disabled={closed || busy}
                onChange={(e) => {
                  setDayYmd(e.target.value);
                  setError("");
                }}
              >
                {dayOptions.map((d) => (
                  <option key={d.ymd} value={d.ymd}>
                    {d.label}
                  </option>
                ))}
              </select>
            </label>

            <div className="pc-room-row2">
              <label className="pc-field" htmlFor={`${idPrefix}-start`}>
                <span>{t("Start time")}</span>
                <select
                  id={`${idPrefix}-start`}
                  className="pc-input"
                  value={startHm}
                  disabled={closed || busy}
                  onChange={(e) => {
                    setStartHm(e.target.value);
                    setError("");
                  }}
                >
                  {timeOptions.slice(0, -1).map((hm) => (
                    <option key={hm} value={hm}>
                      {hm}
                    </option>
                  ))}
                </select>
              </label>

              <label className="pc-field" htmlFor={`${idPrefix}-end`}>
                <span>{t("End time")}</span>
                <select
                  id={`${idPrefix}-end`}
                  className="pc-input"
                  value={endHm}
                  disabled={closed || busy}
                  onChange={(e) => {
                    setEndHm(e.target.value);
                    setError("");
                  }}
                >
                  {timeOptions.slice(1).map((hm) => (
                    <option key={hm} value={hm}>
                      {hm}
                    </option>
                  ))}
                </select>
              </label>
            </div>

            <SpaceSchedulePanel
              t={t}
              space={pickedSpace}
              holds={room.holds}
              startMs={startMs}
              endMs={endMs}
              tz={zone}
              conflict={conflict}
            />

            {conflict ? (
              <p className="pc-room-conflict" role="alert">
                {conflict.message}
              </p>
            ) : null}

            <Input
              label={t("Recording topic")}
              value={title}
              disabled={closed || busy}
              placeholder={t("e.g. Ep. 13 live guest session")}
              onChange={(e) => {
                setTitle(e.target.value);
                if (error) setError("");
              }}
            />

            {screenDef ? (
              <div className="pc-room-screen">
                <div className="pc-room-screen-head">
                  <h3>{t(screenDef.title) || t("Compliance screening")}</h3>
                  <span className="pc-muted pc-small">{t("Bookings take effect once approved by a space coordinator.")}</span>
                </div>
                <FormRenderer
                  def={screenDef}
                  hideHeader
                  hideSubmit
                  disabled={closed || busy}
                  values={answers}
                  errors={fieldErrors}
                  t={t}
                  onValuesChange={(next) => {
                    setAnswers(next);
                    setFieldErrors({});
                    if (error) setError("");
                  }}
                  onSubmit={() => submit()}
                />
              </div>
            ) : null}
          </div>
        )
      ) : room.mine.length === 0 ? (
        <EmptyState
          title={t("No room bookings yet")}
          description={t("Choose a podcast room and time slot under New Booking and fill in the screening form.")}
        />
      ) : (
        <ul className="pc-room-mine">
          {room.mine.map(({ hold, space, entry }) => {
            const expanded = expandedHoldId === hold.id;
            const statusText = hold.standing === "ok" ? t("Approved") : hold.standing === "no" ? t("Declined") : t("Pending review");
            const statusTone = hold.standing === "ok" ? "ok" : hold.standing === "no" ? "bad" : "wait";
            return (
              <li key={hold.id} className="pc-room-item">
                <div className="pc-room-item-head">
                  <div className="pc-room-item-info">
                    <span className="pc-room-item-title">{hold.title}</span>
                    <span className="pc-muted pc-small">
                      {space?.name ?? hold.space} · {span(hold.start, hold.end, zone)}
                    </span>
                  </div>
                  <span className={`pc-room-status ${statusTone}`}>{statusText}</span>
                </div>
                {hold.standing === "no" && (hold.lost || hold.why) ? (
                  <p className="pc-room-why">
                    {t("Rejection reason: ")}
                    {hold.lost ? t(SLOT_TAKEN) : hold.why}
                  </p>
                ) : null}
                <div className="pc-room-item-acts">
                  {entry ? (
                    <button
                      type="button"
                      className="pc-text"
                      aria-expanded={expanded}
                      onClick={() => setExpandedHoldId(expanded ? null : hold.id)}
                    >
                      {expanded ? t("Hide screening form") : t("View screening form")}
                    </button>
                  ) : null}
                  {!closed && cancelRoomBooking && hold.standing !== "no" ? (
                    <button type="button" className="pc-text pc-danger" disabled={busy} onClick={() => void cancelBooking(hold.id)}>
                      {t("Cancel booking")}
                    </button>
                  ) : null}
                </div>
                {expanded && entry ? <BookingEntryDetails entry={entry} space={space} defs={room.defs} t={t} /> : null}
              </li>
            );
          })}
        </ul>
      )}
    </Sheet>
  );
}
