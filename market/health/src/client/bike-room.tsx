import { domain } from "@pol/locale/words";
import { useEffect, useState } from "react";
import { type BikeSample, type BikeState, type LiveHandlers, readinessOf } from "./bike-flow.ts";
import { hintText, LiveFigures } from "./bike-self.tsx";

const t = domain("health");

/** The testing room's screen for one bike (/health/room/<device>): its public stream only, no sign-in and no database */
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
    <div className="frame health">
      <div className="h-page h-bike h-bike-room">
        <header className="h-bike-room-h">
          <h1>{t("功率自行车")}</h1>
          <span className="h-dev">{device}</span>
        </header>
        <LiveFigures sample={connected ? sample : null} />
        <p className="h-bike-room-s" data-ready={ready === "ready"} role="status">
          {ready === "ready" ? t("车和心率带都准备好了，可以开始") : hintText(ready)}
        </p>
        <p className="h-bike-room-n">{open > 0 ? t("{n, number} 个测试进行中", { n: open }) : t("没有进行中的测试")}</p>
      </div>
    </div>
  );
}
