import { domain, fmt } from "@pol/locale/words";
import { Button } from "@pol/ui-kit/button";
import { useCallback, useEffect, useRef, useState } from "react";
import type { Deps } from "../../deps.ts";
import { TopBar, Waiting } from "../../parts.tsx";
import { clockOf } from "../bike/clock.ts";
import { holdScreen, keepLive } from "../bike/room-live.ts";
import { DEVICE_MODEL, deviceTitle } from "../device-names.ts";
import { DevicePhoto } from "../device-photo.tsx";
import { Choice, failText, NotSaved, Unreadable, useOnce } from "../station-parts.tsx";
import {
  type DynamoCheck,
  type DynamoSample,
  type DynamoSession,
  type DynamoState,
  gateOf,
  LOW_BATTERY,
  STILL_REMIND_MS,
} from "./dynamo-flow.ts";
import { asymmetry, type DynamoMode, type DynamoSide, dynamoPage, repsOf } from "./dynamo-model.ts";
import { MOVEMENTS, movementName, movementPose } from "./dynamo-movements.ts";

const t = domain("health");

const valueText = (v: number | null): string => (v === null ? "–" : fmt.number(v, { maximumFractionDigits: 0 }));

export const withUnit = (mode: DynamoMode, v: number | null): string =>
  v === null ? "–" : `${valueText(v)}${mode === "force" ? " N" : "°"}`;

const modeText = (mode: DynamoMode): string => (mode === "force" ? t("Strength") : t("Range of motion"));

export const sideText = (side: DynamoSide): string => (side === "left" ? t("Left") : t("Right"));

const hintText = (h: string): string => {
  switch (h) {
    case "busy":
      return t("The device is in use. Try again when the current test ends.");
    case "no_device":
      return t(
        "The device may be off. Press and hold the rightmost of its three orange buttons for about 1 second. When the screen lights up, wait about 15 seconds. If it doesn’t turn on, ask the staff.",
      );
    case "low_battery":
      return t("The device battery is too low to start. Please ask the staff to charge it.");
    case "down":
      return t("The device is offline for now. Please ask the staff.");
    case "not_ready":
      return t("The device isn’t ready yet. Try again in a moment.");
    default:
      return t("Connecting to the device…");
  }
};

const prepText = (p: string): string => {
  switch (p) {
    case "zeroing":
      return t("Don’t touch the device. It’s zeroing…");
    case "still_again":
      return t("Still waiting. Hold your starting position and keep the device still.");
    default:
      return t("Get into your starting position and hold still.");
  }
};

const goText = (movement: string, mode: DynamoMode): string =>
  mode === "rom"
    ? t("Move as far as you can, then come back.")
    : movement === "grip"
      ? t("Squeeze as hard as you can, then let go. Repeat if asked.")
      : t("Push as hard as you can, then relax. Repeat if asked.");

const reasonText = (r: string | null): string => {
  switch (r) {
    case "idle":
      return t("No effort for 60 seconds, so the test ended.");
    case "offline":
      return t("The device lost its connection, so the test ended.");
    case "max":
      return t("The test reached 10 minutes and ended.");
    default:
      return t("The test has ended.");
  }
};

type Bests = Record<string, number>;
const keyOf = (movement: string, mode: DynamoMode, side: DynamoSide) => `${movement}:${mode}:${side}`;

export function DynamoSelf({
  deps,
  device,
  name,
  back,
  changed,
}: {
  deps: Deps;
  device: string;
  name: string;
  back: () => void;
  changed: () => void;
}) {
  const [state, setState] = useState<DynamoState | null>(null);
  const [last, setLast] = useState<DynamoSample | null>(null);
  const [connected, setConnected] = useState(false);
  const [mine, setMine] = useState<DynamoSession | null>(null);
  const [samples, setSamples] = useState<DynamoSample[]>([]);
  const [bests, setBests] = useState<Bests>({});
  const [movement, setMovement] = useState("grip");
  const [side, setSide] = useState<DynamoSide>("left");
  const [refused, setRefused] = useState<"busy" | "not_ready" | null>(null);
  const [unsaved, setUnsaved] = useState(false);
  const [bad, setBad] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const [watch, setWatch] = useState(0);
  const [now, setNow] = useState(() => deps.now());
  const [pending, once] = useOnce();
  const [stale, setStale] = useState<string | null>(null);
  const alive = useRef(true);
  const mineRef = useRef<DynamoSession | null>(null);
  mineRef.current = mine;

  useEffect(
    () =>
      keepLive<DynamoState, DynamoSample>((on) => deps.dynamoLive(device, on), {
        state: (s) => {
          setState(s);
          setConnected(true);
        },
        sample: (s) => {
          setLast(s);
          const m = mineRef.current;
          if (m && m.state === "open" && s.mode === m.mode && s.at >= m.from)
            setSamples((xs) => (xs.some((x) => x.at === s.at) ? xs : [...xs, s]));
        },
        connected: setConnected,
      }),
    [deps, device],
  );

  const onResult = useCallback(
    (r: DynamoCheck) => {
      if (!alive.current) return;
      if (!r.ok) {
        if (r.code === "none") setMine(null);
        return setStale(r.code === "none" ? null : r.code);
      }
      setStale(null);
      if (r.session.state === "open") {
        setMovement(r.session.movement);
        setSide(r.session.side);
      }
      setBad(r.bad > 0);
      setMine((m) => (m && m.id === r.session.id ? { ...r.session, from: Math.min(m.from, r.session.from) } : r.session));
      setUnsaved(r.unsaved);
      if (r.taken > 0) changed();
    },
    [changed],
  );

  useEffect(() => {
    alive.current = true;
    void deps.dynamo.saved(device).then(
      (kept) => alive.current && kept && setWatch((n) => n + 1),
      () => {},
    );
    return () => {
      alive.current = false;
    };
  }, [deps, device]);

  useEffect(() => {
    if (watch === 0) return;
    return deps.dynamo.follow(device, { visible: deps.visible, onVisible: deps.onVisible, onResult });
  }, [watch, deps, device, onResult]);

  const open = mine?.state === "open";
  useEffect(() => {
    if (!open) return;
    const id = setInterval(() => setNow(deps.now()), 1000);
    return () => clearInterval(id);
  }, [open, deps]);
  useEffect(() => (open ? holdScreen() : undefined), [open]);

  const take = mine ? repsOf(mine.mode, samples) : null;
  const best = take?.best ?? null;
  useEffect(() => {
    if (!mine || best === null) return;
    const k = keyOf(mine.movement, mine.mode, mine.side);
    setBests((b) => (b[k] !== undefined && b[k] >= best ? b : { ...b, [k]: best }));
  }, [mine, best]);

  const page = dynamoPage(
    {
      gate: connected ? gateOf(state, open) : "waiting",
      mine,
      firstAt: samples[0]?.at ?? null,
      battery: last?.battery ?? null,
      refused,
      unsaved,
      bad,
      now: open ? now : deps.now(),
    },
    LOW_BATTERY,
    STILL_REMIND_MS,
  );
  const testing = pending || page.phase === "prep" || page.phase === "measuring" || page.phase === "sorting" || page.phase === "unsaved";
  useEffect(() => (testing ? deps.db.pin() : undefined), [testing, deps]);

  const act = (f: () => Promise<void>) =>
    once(async () => {
      setErr(null);
      await f();
    });
  const begin = (pick: { mode: DynamoMode; side: DynamoSide; movement: string }) =>
    act(async () => {
      setRefused(null);
      const r = await deps.dynamo.start(device, pick);
      if (!alive.current) return;
      if (!r.ok) {
        if (r.code === "busy" || r.code === "not_ready") return setRefused(r.code);
        return setErr(r.code);
      }
      const at = deps.now();
      setNow(at);
      setSamples([]);
      setBad(false);
      setMine({ id: r.session, state: "open", from: at, to: null, result: null, reason: null, ...pick });
      setSide(pick.side);
      setMovement(pick.movement);
      setWatch((n) => n + 1);
    });
  const end = () =>
    act(async () => {
      const r = await deps.dynamo.stop(device);
      if (!alive.current) return;
      if (!r.ok) return setErr(r.code);
      setWatch((n) => n + 1);
    });

  const mv = MOVEMENTS.find((m) => m.id === movement);
  const picked: DynamoMode = mv?.mode ?? "force";
  const shownMode = mine && open ? mine.mode : picked;
  const left = bests[keyOf(movement, shownMode, "left")] ?? null;
  const right = bests[keyOf(movement, shownMode, "right")] ?? null;
  const asym = asymmetry(left, right);
  const current = last && open && mine && last.mode === mine.mode && last.at >= mine.from ? (last.v[last.v.length - 1] ?? null) : null;
  const measuring = page.phase === "prep" || page.phase === "measuring";
  const other: DynamoSide = (mine?.side ?? side) === "left" ? "right" : "left";

  return (
    <div className="h-page h-self h-dyn">
      <TopBar title={deviceTitle("dynamo")} sub={DEVICE_MODEL.dynamo} back="page" onBack={back} />
      {name === DEVICE_MODEL.dynamo ? null : <p className="h-dev">{name}</p>}
      {measuring ? null : <DevicePhoto kind="dynamo" mark={page.hint === "no_device" ? "power" : undefined} />}
      {measuring && mine ? (
        <section className="h-card h-dyn-run">
          <p className="h-dyn-what">
            {movementName(mine.movement)} · {modeText(mine.mode)} · {sideText(mine.side)}
          </p>
          <p className="h-dyn-now">
            <b>{valueText(current)}</b>
            {mine.mode === "force" ? " N" : "°"}
          </p>
          <dl className="h-dyn-figs">
            <div>
              <dt>{mine.mode === "force" ? t("Peak force") : t("Max angle")}</dt>
              <dd>{withUnit(mine.mode, best)}</dd>
            </div>
            <div>
              <dt>{t("Reps")}</dt>
              <dd>{fmt.number(take?.reps.length ?? 0)}</dd>
            </div>
            <div>
              <dt>{t("Time")}</dt>
              <dd role="timer">{clockOf(page.elapsed)}</dd>
            </div>
          </dl>
          <p className="h-notice-t" role="status">
            {page.prep ? prepText(page.prep) : goText(mine.movement, mine.mode)}
          </p>
          {movementPose(mine.movement) ? <p className="h-note">{movementPose(mine.movement)}</p> : null}
          {mine.mode === "rom" ? <p className="h-note">{t("The device screen doesn’t show angles. Watch this page.")}</p> : null}
          {take && take.bad > 0 ? (
            <p className="h-notice-t" role="alert">
              {t("Some data was lost this time. Please test this side again.")}
            </p>
          ) : null}
          {!connected ? (
            <p className="h-notice-t" role="alert">
              {t("This phone lost its connection. The device keeps recording your test.")}
            </p>
          ) : null}
          {err ? (
            <p className="h-notice-t" role="alert">
              {failText(err)}
            </p>
          ) : refused ? (
            <p className="h-notice-t" role="alert">
              {hintText(refused)}
            </p>
          ) : null}
          {page.lowBattery ? (
            <p className="h-note">{t("The device battery is low. Please ask the staff to charge it after this test.")}</p>
          ) : null}
          <div className="h-actions">
            <Button
              variant="secondary"
              disabled={pending}
              onClick={() => void begin({ mode: mine.mode, side: other, movement: mine.movement })}
            >
              {other === "left" ? t("Switch to left side") : t("Switch to right side")}
            </Button>
            <Button variant="primary" disabled={pending} onClick={() => void end()}>
              {pending ? t("Ending…") : t("End Test")}
            </Button>
          </div>
        </section>
      ) : (
        <section className="h-card h-dyn-pick">
          <label className="h-field">
            <span>{t("Movement")}</span>
            <select value={movement} disabled={pending} onChange={(e) => setMovement(e.currentTarget.value)}>
              {MOVEMENTS.map((m) => (
                <option key={m.id} value={m.id}>
                  {m.name()}
                </option>
              ))}
            </select>
          </label>
          {mv ? <p className="h-note">{mv.pose()}</p> : null}
          <Choice
            label={t("Side")}
            options={["left", "right"] as const}
            value={side}
            onChange={setSide}
            text={sideText}
            disabled={pending}
          />
          {page.hint ? <p className="h-notice-t">{hintText(page.hint)}</p> : null}
          {err ? <p className="h-notice-t">{failText(err)}</p> : null}
          {page.lowBattery ? (
            <p className="h-note">{t("The device battery is low. Please ask the staff to charge it after this test.")}</p>
          ) : null}
          <Button variant="primary" disabled={pending || !page.canStart} onClick={() => void begin({ mode: picked, side, movement })}>
            {pending ? t("Starting…") : t("Start Test")}
          </Button>
        </section>
      )}
      {left !== null || right !== null ? (
        <section className="h-card h-dyn-sides" aria-label={t("Left and right")}>
          <dl className="h-dyn-figs">
            <div>
              <dt>{t("Left")}</dt>
              <dd>{withUnit(shownMode, left)}</dd>
            </div>
            <div>
              <dt>{t("Right")}</dt>
              <dd>{withUnit(shownMode, right)}</dd>
            </div>
            <div>
              <dt>{t("Difference")}</dt>
              <dd>{asym === null ? "–" : `${fmt.number(asym)}%`}</dd>
            </div>
          </dl>
          {asym === null ? <p className="h-note">{t("Test the other side to see the difference.")}</p> : null}
        </section>
      ) : null}
      {page.phase === "sorting" ? (
        <Waiting title={t("Putting your data together…")} note={stale ? failText(stale) : reasonText(page.reason)} />
      ) : null}
      {page.phase === "unsaved" ? <NotSaved /> : null}
      {page.phase === "unread" ? <Unreadable /> : null}
      {page.phase === "saved" ? (
        <div className="h-notice" role="status">
          <p className="h-notice-t">{t("This test is saved on this device.")}</p>
          {page.reason && page.reason !== "user" && page.reason !== "switch" ? <p className="h-note">{reasonText(page.reason)}</p> : null}
          <Button variant="secondary" onClick={() => deps.shell.go("health/dynamo")}>
            {t("See your results")}
          </Button>
        </div>
      ) : null}
      {page.phase === "empty" ? (
        <div className="h-notice" role="status">
          <p className="h-notice-t">{t("No data was recorded this time.")}</p>
          <p className="h-note">{reasonText(page.reason)}</p>
        </div>
      ) : null}
    </div>
  );
}
