import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { Sheet } from "@pol/ui-kit/sheet";
import { BedDouble } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "./deps.ts";
import type { RoomReading } from "./lib/health/db/room.ts";
import { digits, unitLabel } from "./model.ts";
import { metricName } from "./names.ts";
import { Banner, Confirm, RowButton, TopBar, useLive, useSheetHost } from "./parts.tsx";
import type { RoomPlace, RoomStay } from "./room-flow.ts";

type Side = "left" | "right";

const t = domain("health");

const ROOM_PULL_MS = 15 * 60_000;
const STALE_MS = 2 * 3_600_000;
const QUIET_MS = 20 * 86_400_000;
const DAY_MS = 86_400_000;
const CARD_CODES = ["x:room_temperature", "x:room_humidity", "x:room_co2"];
const UNITS: Record<string, string> = {
  "x:room_temperature": "Cel",
  "x:bed_temperature": "Cel",
  "x:room_humidity": "%",
  "x:room_co2": "[ppm]",
  "x:room_pm25": "ug/m3",
};
const ORDER = ["x:room_temperature", "x:room_humidity", "x:room_co2", "x:room_pm25", "x:bed_temperature"];

const open = (s: RoomStay, now: number): boolean => s.to === null && s.until > now;

const failText = (code: string): string => {
  switch (code) {
    case "network":
      return t("Can’t reach the server. Check your connection.");
    case "slow":
      return t("Too many requests. Try again later.");
    case "clock":
      return t("This device’s clock is off. Correct it and try again.");
    case "gone":
      return t("Can’t find this room.");
    case "denied":
      return t("Checking in needs a ZU account.");
    default:
      return t("Something went wrong. Try again.");
  }
};

const valueText = (r: RoomReading): string => {
  if (r.value === null) return t("No reading from the sensor");
  const u = UNITS[r.code];
  const n = fmt.number(r.value, digits(r.value));
  if (!u) return n;
  return u === "%" ? `${n}%` : `${n} ${unitLabel(u)}`;
};

const byCode = (a: RoomReading, b: RoomReading): number => {
  const i = ORDER.indexOf(a.code);
  const j = ORDER.indexOf(b.code);
  return (i < 0 ? 99 : i) - (j < 0 ? 99 : j) || a.code.localeCompare(b.code);
};

interface RoomView {
  stays: RoomStay[];
  readings: RoomReading[];
  first: Side[];
  setFirst(room: string, side: Side, first: boolean): Promise<void>;
  syncing: boolean;
  sync(): Promise<void>;
  reload(): Promise<void>;
}

export function useRoom(deps: Deps, ready: boolean, changed: () => void, auto = true): RoomView {
  const [stays, setStays] = useState<RoomStay[]>([]);
  const [readings, setReadings] = useState<RoomReading[]>([]);
  const [first, setFirstSides] = useState<Side[]>([]);
  const [syncing, setSyncing] = useState(false);
  const live = useRef(true);
  useEffect(() => {
    live.current = true;
    return () => {
      live.current = false;
    };
  }, []);
  const reload = useCallback(async () => {
    const all = await deps.room.stays().catch((): RoomStay[] => []);
    const cur = all.find((s) => open(s, Date.now()));
    const rs = cur && ready ? await deps.db.rpc.roomLatest({ room: cur.room }).catch((): RoomReading[] => []) : [];
    const fs = cur && ready ? await deps.db.rpc.roomFirst({ room: cur.room }).catch((): Side[] => []) : [];
    if (!live.current) return;
    setStays(all);
    setReadings(rs);
    setFirstSides(fs);
  }, [deps, ready]);
  const sync = useCallback(async () => {
    if (!ready) return;
    setSyncing(true);
    try {
      const r = await deps.room.sync().catch(() => null);
      if (r?.ok && r.written) changed();
    } finally {
      if (live.current) setSyncing(false);
      await reload();
    }
  }, [deps, ready, changed, reload]);
  const tick = useLive().useRooms((n) => n);
  const seen = useRef(tick);
  const latest = useRef(reload);
  latest.current = reload;
  useEffect(() => {
    void reload();
  }, [reload]);
  useEffect(() => {
    if (tick === seen.current) return;
    seen.current = tick;
    const timer = setTimeout(() => void latest.current(), 300);
    return () => clearTimeout(timer);
  }, [tick]);
  useEffect(() => {
    if (!ready || !auto) return;
    void sync();
    const timer = setInterval(() => {
      if (deps.visible()) void sync();
    }, ROOM_PULL_MS);
    const off = deps.onVisible(() => void sync());
    return () => {
      clearInterval(timer);
      off();
    };
  }, [ready, auto, deps, sync]);
  const setFirst = useCallback(
    async (room: string, side: Side, on: boolean) => {
      const stamp = await deps.sync.stamp();
      await deps.db.rpc.setRoomFirst({ room, side, first: on, ...stamp });
      changed();
      await reload();
    },
    [deps, changed, reload],
  );
  return { stays, readings, first, setFirst, syncing, sync, reload };
}

function Readings({
  readings,
  sides,
  first,
  setFirst,
}: {
  readings: RoomReading[];
  sides: RoomStay["sides"];
  first: Side[];
  setFirst: (side: Side, on: boolean) => void;
}) {
  const shared = readings.filter((r) => r.side === null).sort(byCode);
  const split = sides.length === 2;
  const list = (rows: RoomReading[]) => (
    <dl className="h-stay-list">
      {rows.map((r) => (
        <div key={`${r.side} ${r.code}`}>
          <dt>{metricName(r.code, r.code)}</dt>
          <dd>
            <b>{valueText(r)}</b> <span>{fmt.ago(r.at)}</span>
          </dd>
        </div>
      ))}
    </dl>
  );
  return (
    <>
      {shared.length ? list(shared) : null}
      {split ? (
        <div className="h-stay-sides">
          {(["left", "right"] as const).map((side) => {
            const rows = readings.filter((r) => r.side === side).sort(byCode);
            return rows.length ? (
              <section key={side} aria-label={side === "left" ? t("Left side") : t("Right side")}>
                <h3>{side === "left" ? t("Left side") : t("Right side")}</h3>
                <Button variant="ghost" onClick={() => setFirst(side, !first.includes(side))}>
                  {first.includes(side) ? t("Priority · Undo") : t("Set as Priority")}
                </Button>
                {first.includes(side) ? <p className="h-note">{t("This side’s data comes before your watch and other devices.")}</p> : null}
                {list(rows)}
              </section>
            ) : null;
          })}
        </div>
      ) : (
        list(readings.filter((r) => r.side !== null).sort(byCode))
      )}
    </>
  );
}

const staleText = (s: RoomStay, now: number): string | null =>
  s.winTo !== null && now - s.winTo > STALE_MS ? t("Room sensors haven’t uploaded since {time}", { time: fmt.stamp(s.winTo) }) : null;

const gapText = (s: RoomStay): string | null =>
  s.gap
    ? t("Readings from {from} to {to} were past the 30-day limit and couldn’t be saved.", {
        from: fmt.stamp(s.gap[0]),
        to: fmt.stamp(s.gap[1]),
      })
    : null;

const spanText = (s: RoomStay): string => t("Since {from}", { from: fmt.stamp(s.from) });

function StayBody({ deps, room, stay, left }: { deps: Deps; room: RoomView; stay: RoomStay; left: () => void }) {
  const [msg, setMsg] = useState<{ bad: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const now = Date.now();
  const stale = staleText(stay, now);
  const gap = gapText(stay);
  const update = async () => {
    setMsg(null);
    const r = await deps.room.pull(stay.stay).catch(() => ({ ok: false as const, code: "server" as const }));
    await room.reload();
    if (!r.ok) setMsg({ bad: true, text: r.code === "gone" ? t("Can’t find this stay") : failText(r.code) });
    else setMsg({ bad: false, text: t("Up to date") });
  };
  const leave = async () => {
    setBusy(true);
    setMsg(null);
    try {
      await deps.room.pull(stay.stay).catch(() => null);
      const r = await deps.room.leave(stay.stay);
      if (!r.ok) {
        setMsg({ bad: true, text: t("Couldn’t check out. Connect to the internet and try again.") });
        return;
      }
      await deps.room.pull(stay.stay).catch(() => null);
      deps.shell.toast(t("Left {room}", { room: stay.name }));
      await room.reload();
      left();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="h-stay">
      <p className="h-help">{spanText(stay)}</p>
      <Readings
        readings={room.readings}
        sides={stay.sides}
        first={room.first}
        setFirst={(side, on) => void room.setFirst(stay.room, side, on).catch(() => setMsg({ bad: true, text: failText("server") }))}
      />
      <div className="h-stay-up">
        <Button disabled={room.syncing} onClick={() => void update()}>
          {t("Update Now")}
        </Button>
        {stay.winTo !== null ? <span className="h-help">{t("Readings to {time}", { time: fmt.stamp(stay.winTo) })}</span> : null}
      </div>
      {stale ? <p className="h-warn">{stale}</p> : null}
      {gap ? <p className="h-warn">{gap}</p> : null}
      {msg && (msg.bad || !stale) ? (
        <p className={msg.bad ? "h-warn" : "h-ok"} role="status">
          {msg.text}
        </p>
      ) : null}
      <p className="h-note">
        {t("Readings stay on the server for only 30 days. Open this app at least once a month to save them to this device.")}
      </p>
      <Confirm
        trigger={
          <Button variant="ghost" disabled={busy}>
            {t("I’ve Left")}
          </Button>
        }
        title={t("Leave {room}?", { room: stay.name })}
        description={t("You’ll stop getting this room’s data. Data already on this device stays.")}
        cancelLabel={t("Cancel")}
        actionLabel={t("Leave Room")}
        onAction={() => void leave()}
      />
    </div>
  );
}

export function RoomCard({ deps, room }: { deps: Deps; room: RoomView }) {
  const [shown, setShown] = useState(false);
  const host = useSheetHost();
  const now = Date.now();
  const stay = room.stays.find((s) => open(s, now));
  if (!stay) return null;
  const quiet = now - (stay.pulled ?? stay.from) > QUIET_MS;
  const stale = staleText(stay, now);
  const top = room.readings
    .filter((r) => r.side === null && r.value !== null && CARD_CODES.includes(r.code))
    .sort(byCode)
    .slice(0, 2);
  const line = quiet
    ? t("Not updated for {n, number} days. Older readings will expire soon.", {
        n: Math.floor((now - (stay.pulled ?? stay.from)) / DAY_MS),
      })
    : stale
      ? stale
      : top.length && stay.winTo !== null
        ? [...top.map(valueText), fmt.ago(stay.winTo)].join(" · ")
        : null;
  return (
    <>
      <button type="button" className="h-stay-card" onClick={() => setShown(true)}>
        <span className="h-ico" aria-hidden="true">
          <BedDouble />
        </span>
        <span className="h-stay-card-b">
          <b>{t("Checked in · {room}", { room: stay.name })}</b>
          <span>{spanText(stay)}</span>
          {line ? <span data-warn={quiet || stale ? "" : undefined}>{line}</span> : null}
          {stay.gap && !stay.gapShown ? (
            <span data-warn="">{t("Some readings were past the 30-day limit and couldn’t be saved.")}</span>
          ) : null}
        </span>
      </button>
      <Sheet open={shown} onOpenChange={setShown} title={stay.name} closeLabel={t("Close")} container={host}>
        <StayBody deps={deps} room={room} stay={stay} left={() => setShown(false)} />
      </Sheet>
    </>
  );
}

const endText = (s: RoomStay, here: boolean, next?: string): string => {
  if (s.reason === "expired") return t("Your stay in {room} has ended. Scan the room code again to continue.", { room: s.name });
  if (s.reason === "moved")
    return here || !next ? t("Ended your stay in {room}", { room: s.name }) : t("You moved to {room} on another device", { room: next });
  return t("You left {room} on another device", { room: s.name });
};

export function RoomNotices({ deps, room }: { deps: Deps; room: RoomView }) {
  const ended = room.stays.filter((s) => s.to !== null && !s.endShown);
  const next = room.stays.find((s) => open(s, Date.now()))?.name;
  const gaps = room.stays.filter((s) => s.gap && !s.gapShown && s.to !== null);
  const dismiss = (s: RoomStay, what: "gap" | "end") => void deps.room.ack(s.stay, what).then(room.reload);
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
        setMsg(failText(r.code));
        return;
      }
      if (before && before.room !== device) deps.shell.toast(endText({ ...before, reason: "moved" }, true));
      await deps.room.pull(r.stay.stay).catch(() => null);
      await room.reload();
      changed();
    } finally {
      setBusy(false);
    }
  };
  return (
    <div className="h-page h-self">
      <TopBar title={place.name} back="page" onBack={back} />
      {here ? (
        <StayBody deps={deps} room={room} stay={here} left={back} />
      ) : (
        <div className="h-stay">
          <p className="h-help">
            {t("This room’s sensors record around the clock. While you’re checked in, PhysiMind shows the readings from your stay.")}
          </p>
          <p className="h-help">{t("Sensor data from rooms isn’t encrypted for now and is kept on PhysiMind’s servers for 30 days.")}</p>
          {cur ? (
            <p className="h-warn">
              {t("You’re checked in to {old}. Checking in to {room} ends that stay.", { old: cur.name, room: place.name })}
            </p>
          ) : null}
          {ready ? null : <p className="h-m">{t("Available once the database on this device is open.")}</p>}
          {msg ? (
            <p className="h-warn" role="status">
              {msg}
            </p>
          ) : null}
          <Button variant="primary" disabled={busy || !ready} onClick={() => void checkIn()}>
            {cur ? t("Move to {room}", { room: place.name }) : t("Check In")}
          </Button>
        </div>
      )}
    </div>
  );
}

export function RoomRow({ deps }: { deps: Deps }) {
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
  if (!stay) return null;
  return (
    <li>
      <RowButton
        icon={<BedDouble />}
        label={t("Checked in · {room}", { room: stay.name })}
        onClick={() => deps.shell.go(`health/s/${stay.room}`)}
      />
    </li>
  );
}
