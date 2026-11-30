import { ArrowLeftRight } from "lucide-react";
import { Component, type ReactNode, useEffect, useRef, useState } from "react";
import { type BikeSample, type BikeState, type LiveHandlers, readinessOf } from "./bike-flow.ts";
import { otherSpeed, type SpeedUnit, speedIn, speedLabel } from "./speed.ts";

const STALE_MS = 5_000;

const number = (v: number | null, digits = 0): string =>
  v === null ? "–" : new Intl.NumberFormat("en", { maximumFractionDigits: digits, minimumFractionDigits: digits }).format(v);
const clock = new Intl.DateTimeFormat("en-GB", { hour: "2-digit", minute: "2-digit" });
const day = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long" });

type Tone = "ready" | "wait" | "warn" | "down";

const status = (ready: string): { text: string; tone: Tone } => {
  switch (ready) {
    case "ready":
      return { text: "Bike and heart rate strap are ready", tone: "ready" };
    case "no_hr":
      return { text: "Put on the heart rate strap (wet the electrodes, face it the right way)", tone: "warn" };
    case "no_bike":
      return { text: "Pedal a few strokes to wake the bike", tone: "warn" };
    case "down":
      return { text: "The bike is offline, please ask the staff", tone: "down" };
    default:
      return { text: "Connecting to the bike…", tone: "wait" };
  }
};

function Backdrop() {
  return (
    <div className="h-room-bg" aria-hidden="true">
      <span className="h-room-sun" />
      <span className="h-room-leaf h-room-leaf-a" />
      <span className="h-room-leaf h-room-leaf-b" />
      <span className="h-room-meadow" />
      <span className="h-room-mote h-room-mote-a" />
      <span className="h-room-mote h-room-mote-b" />
      <span className="h-room-mote h-room-mote-c" />
      <span className="h-room-veil" />
    </div>
  );
}

function Figure({
  label,
  value,
  unit,
  onPress,
  pressLabel,
}: {
  label: string;
  value: string;
  unit: string;
  onPress?: () => void;
  pressLabel?: string;
}) {
  return (
    <div className="h-room-fig">
      <dt>{label}</dt>
      <dd>
        <b>{value}</b>
        <span>
          {unit}
          {onPress ? <ArrowLeftRight aria-hidden="true" className="h-room-swap" /> : null}
        </span>
      </dd>
      {onPress ? <button type="button" className="h-room-press" aria-label={pressLabel} onClick={onPress} /> : null}
    </div>
  );
}

/** The testing room's screen for one bike (/health/room/<device>), left on all day: the public stream only, no sign-in, no database, always in English */
export function BikeRoom({
  device,
  live,
  speed: initialSpeed,
  onSpeed,
  screen,
}: {
  device: string;
  live: (device: string, on: LiveHandlers) => () => void;
  speed: SpeedUnit;
  onSpeed: (unit: SpeedUnit) => void;
  screen: (open: () => number) => () => void;
}) {
  const [speed, setSpeed] = useState(initialSpeed);
  const switchSpeed = (): void => {
    const next = otherSpeed(speed);
    setSpeed(next);
    onSpeed(next);
  };
  const [state, setState] = useState<BikeState | null>(null);
  const [sample, setSample] = useState<{ s: BikeSample; got: number } | null>(null);
  const [connected, setConnected] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const open = state?.open ?? 0;
  const openRef = useRef(open);
  openRef.current = open;
  useEffect(() => screen(() => openRef.current), [screen]);
  useEffect(
    () =>
      live(device, {
        state: (s) => {
          setState(s);
          setConnected(true);
        },
        sample: (s) => setSample({ s, got: Date.now() }),
        connected: setConnected,
      }),
    [live, device],
  );
  useEffect(() => {
    const tick = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(tick);
  }, []);
  const fresh = sample && now - sample.got < STALE_MS ? sample.s : null;
  const shown = connected ? fresh : null;
  const s = status(connected ? readinessOf(state, fresh) : "waiting");
  return (
    <div className="frame health">
      <div className="h-room" lang="en">
        <Backdrop />
        <header className="h-room-top">
          <div>
            <p className="h-room-kicker">PhysiMind · {device}</p>
            <h1>Power bike</h1>
          </div>
          <div className="h-room-time">
            <time dateTime={new Date(now).toISOString()}>{clock.format(now)}</time>
            <span>{day.format(now)}</span>
          </div>
        </header>
        <dl className="h-room-figs">
          <Figure label="Power" value={number(shown?.power ?? null)} unit="W" />
          <Figure label="Heart rate" value={number(shown?.hr ?? null)} unit="bpm" />
          <Figure label="Cadence" value={number(shown?.cadence ?? null)} unit="rpm" />
          <Figure
            label="Speed"
            value={number(shown?.speed === null || shown?.speed === undefined ? null : speedIn(shown.speed, speed), 1)}
            unit={speedLabel(speed)}
            onPress={switchSpeed}
            pressLabel={`Show speed in ${speedLabel(otherSpeed(speed))}`}
          />
        </dl>
        <footer className="h-room-foot">
          <p className="h-room-status" data-tone={s.tone} role="status">
            <span className="h-room-dot" aria-hidden="true" />
            {s.text}
          </p>
          <p className="h-room-meta">
            <span>{open === 0 ? "No test in progress" : open === 1 ? "1 test in progress" : `${open} tests in progress`}</span>
            <span className="h-room-link" data-on={connected}>
              {connected ? "Live" : "Reconnecting…"}
            </span>
          </p>
        </footer>
      </div>
    </div>
  );
}

/** Catches a crash on the room's screen, shows a calm notice, and reloads once the server answers */
export class RoomGuard extends Component<{ children: ReactNode; restart: () => () => void }, { broken: boolean }> {
  override state = { broken: false };
  private stop: (() => void) | undefined;

  static getDerivedStateFromError(): { broken: boolean } {
    return { broken: true };
  }

  override componentDidCatch(): void {
    this.stop?.();
    this.stop = this.props.restart();
  }

  override componentWillUnmount(): void {
    this.stop?.();
  }

  override render(): ReactNode {
    if (!this.state.broken) return this.props.children;
    return (
      <div className="frame health">
        <div className="h-room" lang="en">
          <Backdrop />
          <p className="h-room-broken">Restarting the screen…</p>
        </div>
      </div>
    );
  }
}
