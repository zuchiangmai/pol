import "./health.css";
import { type ReactNode, useEffect, useState } from "react";
import { HealthApp } from "./app.tsx";
import { type LiveHandlers, openLive } from "./devices/bike/bike-flow.ts";
import { BikeRoom, RoomGuard } from "./devices/bike/bike-room.tsx";
import { savedSpeed, saveSpeed, speedUnitOf } from "./devices/bike/speed.ts";
import { keepLive, keepScreen, restartSoon } from "./devices/live.ts";
import { DEVICE, roomDeviceOf } from "./devices/self-flow.ts";
import { envHere, osOf } from "./env.ts";
import type { HealthProps, Live } from "./face.ts";
import { InAppGate } from "./gate.tsx";
import { latestApk, webPageOf } from "./get-app.ts";
import { GetApp } from "./get-app-page.tsx";
import { writeClip } from "./lib/clip.ts";
import { net } from "./lib/net.ts";
import { citySwitcher, HealthLoadFailed, HealthOpeningFallback } from "./opening.tsx";
import { LiveCtx } from "./parts.tsx";

const roomLive = (device: string, on: LiveHandlers): (() => void) => keepLive((h) => openLive(net, device, h), on);

export function HealthPage(p: HealthProps): ReactNode {
  const [env] = useState(envHere);
  const sub = p.sub ?? "";
  const from = sub === "app" ? new URLSearchParams(location.search).get("from") : null;
  const backToWeb = from && DEVICE.test(from) ? webPageOf(location.pathname, from) : null;
  useEffect(() => {
    if (backToWeb) location.replace(backToWeb);
  }, [backToWeb]);
  if (backToWeb) return null;
  const room = roomDeviceOf(sub);
  if (room)
    return (
      <div className="ui-root v02">
        <RoomGuard restart={restartSoon}>
          <BikeRoom
            device={room}
            live={roomLive}
            screen={keepScreen}
            speed={speedUnitOf(navigator.languages, savedSpeed())}
            onSpeed={saveSpeed}
          />
        </RoomGuard>
      </div>
    );
  if (sub === "app") {
    return (
      <div className="ui-root v02">
        <GetApp os={osOf(navigator.userAgent)} apk={() => latestApk(fetch)} open={(url) => location.assign(url)} />
      </div>
    );
  }
  if (env.kind !== "ok")
    return (
      <div className="ui-root v02">
        <InAppGate env={env} href={location.href} leave={(url) => location.assign(url)} copy={writeClip} />
      </div>
    );
  return <Wired p={p} />;
}

function Wired({ p }: { p: HealthProps }): ReactNode {
  const wiring = p.useWiring((w) => w);
  const [tried, setTried] = useState(false);
  useEffect(() => {
    if (!new URLSearchParams(location.search).has("via")) return;
    const u = new URL(location.href);
    u.searchParams.delete("via");
    history.replaceState(history.state, "", u.pathname + u.search + u.hash);
  }, []);
  const switcher = citySwitcher(p);
  const live: Live = {
    useDb: p.useDb,
    useInbox: p.useInbox,
    useScan: p.useScan,
    useTake: p.useTake,
    useApple: p.useApple,
    useLan: p.useLan,
    useChat: p.useChat,
    useRooms: p.useRooms,
    useCanteen: p.useCanteen,
    switcher,
  };
  const retry = () => {
    if (tried) location.reload();
    else {
      setTried(true);
      p.rewire();
    }
  };
  if (wiring.k === "ready")
    return (
      <div className="ui-root v02">
        <LiveCtx.Provider value={live}>
          <HealthApp sub={p.sub ?? ""} deps={wiring.deps} live={live} take={p.take} />
        </LiveCtx.Provider>
      </div>
    );
  if (wiring.k === "failed") return <HealthLoadFailed why={wiring.why} onRetry={retry} />;
  return <HealthOpeningFallback switcher={switcher} sub={p.sub ?? ""} />;
}
