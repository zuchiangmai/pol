import { type ReactNode, useEffect, useMemo, useState } from "react";
import { HealthApp } from "./app.tsx";
import { type LiveHandlers, openLive } from "./devices/bike/bike-flow.ts";
import { BikeRoom, RoomGuard } from "./devices/bike/bike-room.tsx";
import { envOf, isFramed, osOf } from "./env.ts";
import type { HealthProps, Live } from "./face.ts";
import { InAppGate } from "./gate.tsx";
import { appPageOf, latestApk, sentToApp, stayOnWeb, staysOnWeb, webPageOf } from "./get-app.ts";
import { GetApp } from "./get-app-page.tsx";
import "./health.css";
import { keepLive, keepScreen, restartSoon } from "./devices/bike/room-live.ts";
import { savedSpeed, saveSpeed, speedUnitOf } from "./devices/bike/speed.ts";
import { DEVICE, roomDeviceOf } from "./devices/self-flow.ts";
import { writeClip } from "./lib/clip.ts";
import { net } from "./lib/net.ts";
import { HealthLoadFailed, HealthOpeningFallback } from "./opening.tsx";
import { LiveCtx } from "./parts.tsx";

const roomLive = (device: string, on: LiveHandlers): (() => void) => keepLive((h) => openLive(net, device, h), on);

const standalone = (): boolean =>
  (typeof matchMedia === "function" && matchMedia("(display-mode: standalone)").matches) ||
  (navigator as { standalone?: boolean }).standalone === true;

export function HealthPage(p: HealthProps): ReactNode {
  const env = useMemo(() => envOf(navigator.userAgent, { standalone: standalone(), search: location.search, framed: isFramed() }), []);
  const sub = p.sub ?? "";
  const toApp = sentToApp(sub, location.search, navigator.userAgent, staysOnWeb());
  useEffect(() => {
    if (toApp) location.replace(appPageOf(location.pathname, toApp));
  }, [toApp]);
  const from = sub === "app" ? new URLSearchParams(location.search).get("from") : null;
  const backToWeb = from && DEVICE.test(from) && !toApp ? webPageOf(location.pathname, from) : null;
  useEffect(() => {
    if (backToWeb) location.replace(backToWeb);
  }, [backToWeb]);
  if (toApp || backToWeb) return null;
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
        <GetApp
          os={osOf(navigator.userAgent)}
          web={null}
          apk={() => latestApk(fetch)}
          open={(url) => location.assign(url)}
          stay={stayOnWeb}
        />
      </div>
    );
  }
  if (env.kind === "inapp" || env.kind === "framed")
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
  const showSwitcher = !p.standalone && !standalone();
  const switcher = showSwitcher
    ? p.renderFactorySlot("city.switcher", {
        title: p.t("PhysiMind"),
        picture: { app: { icon: "p-health", color: "rose" } },
        named: false,
      })
    : undefined;
  const live: Live = useMemo(
    () => ({
      useDb: p.useDb,
      useInbox: p.useInbox,
      useScan: p.useScan,
      useTake: p.useTake,
      useApple: p.useApple,
      useLan: p.useLan,
      useChat: p.useChat,
      useRooms: p.useRooms,
      switcher,
    }),
    [p.useDb, p.useInbox, p.useScan, p.useTake, p.useApple, p.useLan, p.useChat, p.useRooms, switcher],
  );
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
  if (wiring.k === "failed") return <HealthLoadFailed onRetry={retry} />;
  return <HealthOpeningFallback switcher={switcher} sub={p.sub ?? ""} />;
}
