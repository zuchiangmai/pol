import { Button } from "@pol/ui-kit/button";
import { useEffect, useState } from "react";
import { type BikeSample, type BikeState, type LiveHandlers, readinessOf } from "./bike-flow.ts";
import { type FigureWords, LiveFigures } from "./bike-self.tsx";

const ENGLISH: FigureWords = {
  power: "Power",
  cadence: "Cadence",
  hr: "Heart rate",
  speed: "Speed",
  rpm: "rpm",
  bpm: "bpm",
  num: (v, digits) => new Intl.NumberFormat("en", { maximumFractionDigits: digits }).format(v),
};

const hint = (ready: string): string => {
  switch (ready) {
    case "ready":
      return "Bike and heart rate strap are ready";
    case "no_hr":
      return "Put on the heart rate strap (wet the electrodes, face it the right way)";
    case "no_bike":
      return "Pedal a few strokes to wake the bike";
    case "down":
      return "The bike is offline, please ask the staff";
    default:
      return "Connecting to the bike…";
  }
};

/** The testing room's screen while the page is still opening or failed to open, in English like the screen itself */
export function BikeRoomGate({ failed, retry }: { failed: boolean; retry: () => void }) {
  return (
    <div className="frame health" lang="en">
      <div className="h-gate">
        <p className="h-note">{failed ? "Couldn't open the page. Check the network and try again." : "Opening…"}</p>
        {failed ? <Button onClick={retry}>Try again</Button> : null}
      </div>
    </div>
  );
}

/** The testing room's screen for one bike (/health/room/<device>): its public stream only, no sign-in, no database, and always in English */
export function BikeRoom({ device, live }: { device: string; live: (device: string, on: LiveHandlers) => () => void }) {
  const [state, setState] = useState<BikeState | null>(null);
  const [sample, setSample] = useState<BikeSample | null>(null);
  const [connected, setConnected] = useState(false);
  useEffect(
    () =>
      live(device, {
        state: (s) => {
          setState(s);
          setConnected(true);
        },
        sample: setSample,
        connected: setConnected,
      }),
    [live, device],
  );
  const ready = connected ? readinessOf(state, sample) : "waiting";
  const open = state?.open ?? 0;
  return (
    <div className="frame health" lang="en">
      <div className="h-page h-bike h-bike-room">
        <header className="h-bike-room-h">
          <h1>Power bike</h1>
          <span className="h-dev">{device}</span>
        </header>
        <LiveFigures sample={connected ? sample : null} words={ENGLISH} />
        <p className="h-bike-room-s" data-ready={ready === "ready"} role="status">
          {hint(ready)}
        </p>
        <p className="h-bike-room-n">
          {open === 0 ? "No test in progress" : open === 1 ? "1 test in progress" : `${open} tests in progress`}
        </p>
      </div>
    </div>
  );
}
