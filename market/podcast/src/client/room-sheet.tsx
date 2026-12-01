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
  if (space.cap > 0) parts.push(t("约 {n} 人", { n: space.cap }));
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
      return { ymd, label: idx === 0 ? `${t("今天")} · ${label}` : idx === 1 ? `${t("明天")} · ${label}` : label };
    });
  }, [slotDefaults.dayYmd, zone, t]);

  const timeOptions = useMemo(() => halfHourOptions(8, 22), []);

  const submit = async (): Promise<void> => {
    if (!pickedSpace || !screenDef || !bookRoom || busy || closed) return;
    const cleanTitle = title.trim();
    if (cleanTitle === "") {
      setError(t("请填写用途"));
      return;
    }
    if (!Number.isFinite(startMs) || !Number.isFinite(endMs) || !(endMs > startMs)) {
      setError(t("结束时间须晚于开始时间"));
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
      toast(t("预约申请已提交，等待空间管理员审核"));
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
      toast(t("已取消预约"));
    } catch (err) {
      toast(err instanceof Error ? err.message : String(err), true);
    } finally {
      setBusy(false);
    }
  };

  const mineLabel = room.mine.length > 0 ? `${t("我的预约")} · ${room.mine.length}` : t("我的预约");
  const canBook = !closed && room.spaces.length > 0 && Boolean(bookRoom);

  const actions =
    tab === "book" && canBook ? (
      <>
        <Button onClick={() => onOpenChange(false)}>{t("取消")}</Button>
        <Button variant="primary" disabled={busy || !pickedSpace || Boolean(conflict) || !screenDef?.open} onClick={() => void submit()}>
          {busy ? t("正在提交…") : t("提交预约")}
        </Button>
      </>
    ) : (
      <>
        <Button onClick={() => onOpenChange(false)}>{t("关闭")}</Button>
        {canBook ? (
          <Button variant="primary" onClick={() => setTab("book")}>
            {t("新建预约")}
          </Button>
        ) : null}
      </>
    );

  return (
    <Sheet
      open={open}
      onOpenChange={onOpenChange}
      title={t("预约播客室")}
      closeLabel={t("关闭")}
      {...(error ? { error } : {})}
      actions={actions}
    >
      <div className="pc-room-tabs">
        <Seg
          label={t("预约播客室")}
          value={tab}
          options={[
            ["book", t("新建预约")],
            ["mine", mineLabel],
          ]}
          onChange={(next) => {
            setTab(next);
            setError("");
          }}
        />
      </div>

      {closed ? <p className="pc-muted pc-small">{t("这座城已关闭，不能再提交或取消预约。")}</p> : null}

      {tab === "book" ? (
        room.spaces.length === 0 ? (
          <EmptyState title={t("本城尚未配置可预约的播客室")} description={t("请联系城邦管理员在「空间」中添加播客室或启用合规筛查表。")} />
        ) : (
          <div className="pc-room-form">
            <label className="pc-field" htmlFor={`${idPrefix}-space`}>
              <span>{t("播客室")}</span>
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
                <span className="pc-muted pc-small">{spaceMeta(pickedSpace, t) || t("提交预约需经空间管理员审核后正式生效")}</span>
              ) : null}
            </label>

            <label className="pc-field" htmlFor={`${idPrefix}-day`}>
              <span>{t("日期")}</span>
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
                <span>{t("开始时间")}</span>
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
                <span>{t("结束时间")}</span>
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
              label={t("录制主题")}
              value={title}
              disabled={closed || busy}
              placeholder={t("例如：第 13 期嘉宾现场录音")}
              onChange={(e) => {
                setTitle(e.target.value);
                if (error) setError("");
              }}
            />

            {screenDef ? (
              <div className="pc-room-screen">
                <div className="pc-room-screen-head">
                  <h3>{t(screenDef.title) || t("合规筛查表")}</h3>
                  <span className="pc-muted pc-small">{t("提交预约需经空间管理员审核后正式生效")}</span>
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
        <EmptyState title={t("还没有播客室预约")} description={t("在「新建预约」中选择播客室与时段并填写合规筛查表。")} />
      ) : (
        <ul className="pc-room-mine">
          {room.mine.map(({ hold, space, entry }) => {
            const expanded = expandedHoldId === hold.id;
            const statusText = hold.standing === "ok" ? t("已通过") : hold.standing === "no" ? t("未通过") : t("待审核");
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
                {hold.standing === "no" && hold.why ? (
                  <p className="pc-room-why">
                    {t("驳回原因：")}
                    {hold.why}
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
                      {expanded ? t("收起筛查表") : t("查看筛查表")}
                    </button>
                  ) : null}
                  {!closed && cancelRoomBooking && hold.standing !== "no" ? (
                    <button type="button" className="pc-text pc-danger" disabled={busy} onClick={() => void cancelBooking(hold.id)}>
                      {t("取消预约")}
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
