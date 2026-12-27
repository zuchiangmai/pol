import { domain } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { BedDouble, CalendarClock, Clock, DoorOpen, LayoutDashboard, LockKeyhole, Moon, UserRound } from "lucide-react";
import { useEffect, useState } from "react";
import type { Deps } from "../deps.ts";
import { Need } from "../devices/visit/ticket.tsx";
import { Fold } from "../fold.tsx";
import { Banner, RowButton, TopBar } from "../parts.tsx";
import { markArrived } from "./bloom.tsx";
import { open, type RoomView, usePastStays, useRoom } from "./room-data.ts";
import type { RoomPlace, RoomStay } from "./room-flow.ts";
import { senses } from "./room-intro.tsx";
import { failText, gapText } from "./room-parts.tsx";
import { RoomScene } from "./room-scene.tsx";
import { afterStay, StayBody } from "./stay-page.tsx";

const t = domain("health");

const endText = (s: RoomStay, here: boolean, next?: string): string => {
  if (s.voided)
    return s.movedTo
      ? t("Staff moved your stay from {room} to {next}. The readings from {room} were removed from this app.", {
          room: s.name,
          next: s.movedTo,
        })
      : t("Staff moved your stay out of {room}. The readings from {room} were removed from this app.", { room: s.name });
  if (s.movedTo) return t("Staff moved your stay to {next}.", { next: s.movedTo });
  if (s.reason === "expired") return t("Your stay in {room} has ended. Scan the room code again to continue.", { room: s.name });
  if (s.reason === "moved")
    return here || !next ? t("Ended your stay in {room}", { room: s.name }) : t("You moved to {room} on another device", { room: next });
  return t("You left {room} on another device", { room: s.name });
};

export function RoomNotices({ deps, room }: { deps: Deps; room: RoomView }) {
  const ended = [...room.moves, ...room.stays.filter((s) => s.to !== null && !s.endShown)];
  const next = room.stays.find((s) => open(s, Date.now()))?.name;
  const gaps = room.stays.filter((s) => s.gap && !s.gapShown && s.to !== null);
  const dismiss = (s: RoomStay, what: "gap" | "end") => void deps.room.ack(s.stay, what).then(room.reload, () => {});
  return (
    <>
      {ended.map((s) => (
        <Banner
          key={`end ${s.stay}`}
          tone="info"
          action={
            <Button variant="ghost" onClick={() => dismiss(s, "end")}>
              {t("Close")}
            </Button>
          }
        >
          {endText(s, false, next)}
        </Banner>
      ))}
      {gaps.map((s) => (
        <Banner
          key={`gap ${s.stay}`}
          tone="warn"
          action={
            <Button variant="ghost" onClick={() => dismiss(s, "gap")}>
              {t("Close")}
            </Button>
          }
        >
          {gapText(s)}
        </Banner>
      ))}
    </>
  );
}

export function RoomSelf({
  deps,
  device,
  place,
  back,
  changed,
}: {
  deps: Deps;
  device: string;
  place: RoomPlace;
  back: () => void;
  changed: () => void;
}) {
  const ready = deps.db.status().state === "ready";
  const room = useRoom(deps, ready, changed, false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const now = Date.now();
  const cur = room.stays.find((s) => open(s, now));
  const here = cur && cur.room === device ? cur : null;
  const checkIn = async () => {
    setBusy(true);
    setMsg(null);
    try {
      const before = cur;
      const r = await deps.room.checkIn(device, place);
      if (!r.ok) {
        setMsg(
          r.code === "busy"
            ? t("Someone is already checked in to {room}. If this is your room, ask the staff to free it.", { room: place.name })
            : failText(r.code),
        );
        return;
      }
      if (before && before.room !== device) deps.shell.toast(endText({ ...before, reason: "moved" }, true));
      if (!r.again) markArrived(r.stay.stay);
      await deps.room.pull(r.stay.stay).catch(() => null);
      await room.reload();
      changed();
    } catch {
      setMsg(failText("server"));
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="h-page h-self h-room-page h-stay-page">
      <TopBar title={place.name} back="page" onBack={back} />
      {here ? (
        <StayBody deps={deps} room={room} stay={here} left={(kept) => deps.shell.go(afterStay(here.stay, kept))} changed={changed} />
      ) : (
        <>
          <RoomNotices deps={deps} room={room} />
          <div className="h-room-join">
            <RoomScene label={t("Sleep Room")} name={place.name} />
            <section className="h-card">
              <ul className="h-senses">
                {senses().map(([icon, name]) => (
                  <li key={name}>
                    <span className="h-air-i" aria-hidden="true">
                      {icon}
                    </span>
                    {name}
                  </li>
                ))}
              </ul>
              <p className="h-note">{t("Recorded all night. Your report is ready in the morning.")}</p>
            </section>
            <section className="h-card">
              <ul className="h-needs">
                <Need
                  icon={<LockKeyhole />}
                  title={t("The room’s data goes only to you while you’re checked in")}
                  note={t("If you ask the Health Assistant about your stay, it can be sent to the AI service.")}
                />
                <Need
                  icon={<Moon />}
                  title={t("It joins your sleep record")}
                  note={t("Heart rate, HRV, breathing and sleep from the Eight Sleep.")}
                />
                <Need
                  icon={<DoorOpen />}
                  title={t("Tap “Leave Room” when you go")}
                  note={t("Otherwise the next guest’s data is recorded as yours.")}
                />
              </ul>
            </section>
            <Fold title={t("Learn more")}>
              <ul className="h-needs">
                <Need
                  icon={<Clock />}
                  title={t("The sensors record around the clock")}
                  note={t("PhysiMind shows the data from the time you’re checked in.")}
                />
                <Need
                  icon={<BedDouble />}
                  title="Eight Sleep"
                  note={
                    place.sides.length === 2
                      ? t("Heart rate, HRV, breathing and sleep for each side of the bed, once it’s turned on.")
                      : t("Heart rate, HRV, breathing and sleep, once it’s turned on.")
                  }
                />
                <Need
                  icon={<UserRound />}
                  title={t("One person at a time")}
                  note={t("The room’s sensor data goes only to the account that is checked in.")}
                />
                <Need
                  icon={<LayoutDashboard />}
                  title={t("Also on your Dashboard and Sleep page")}
                  note={t("Data from the Eight Sleep is added there while you’re checked in.")}
                />
                <Need
                  icon={<CalendarClock />}
                  title={t("Your stay doesn’t end by itself")}
                  note={t("It goes on until you tap “Leave Room”.")}
                />
              </ul>
            </Fold>
          </div>
          <div className="h-room-go h-room-dock">
            {cur ? (
              <Banner tone="warn">
                {t("You’re checked in to {old}. Checking in to {room} ends that stay.", { old: cur.name, room: place.name })}
              </Banner>
            ) : null}
            {ready ? null : <p className="h-help">{t("Available once the database on this device is open.")}</p>}
            <div role="status">{msg ? <p className="h-warn">{msg}</p> : null}</div>
            <Button variant="primary" disabled={busy || !ready} onClick={() => void checkIn()}>
              {cur ? t("Move to {room}", { room: place.name }) : t("Check In")}
            </Button>
          </div>
        </>
      )}
    </div>
  );
}

export function RoomRow({ deps, ready }: { deps: Deps; ready: boolean }) {
  const [stay, setStay] = useState<RoomStay | null>(null);
  useEffect(() => {
    let live = true;
    void deps.room.stays().then(
      (all) => live && setStay(all.find((s) => open(s, Date.now())) ?? null),
      () => {},
    );
    return () => {
      live = false;
    };
  }, [deps]);
  const past = usePastStays(deps, ready, stay?.stay ?? "");
  const earlier = (past ?? []).filter((s) => s.stay !== stay?.stay);
  if (!stay && !earlier.length) return null;
  return (
    <li>
      <RowButton
        icon={<BedDouble />}
        label={t("Sleep Room")}
        value={stay ? t("Checked in · {room}", { room: stay.name }) : t("Stay History")}
        onClick={() => deps.shell.go(stay ? "health/sleep-room/stay" : "health/sleep-room/history")}
      />
    </li>
  );
}
